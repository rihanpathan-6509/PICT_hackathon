import importlib.util
import random
import shutil
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from pydantic import ValidationError

from ml.common.artifacts import ArtifactStore
from ml.common.core import DataError, Unavailable, seed_everything
from ml.common.inputs import FEATURE_ORDER, AllocateRequest, Features, InferenceRequest, Snapshot
from ml.common.outputs import Allocation, EngineStatus, ForecastPoint, Forecasts, ResourcePoint
from ml.inference.registry import DEPENDENCIES, Outcome, Registry
from ml_service.sample import MANIFEST, sample
from pipelines.feature_engineering.district_day import build_request, latest_accepted
from pipelines.feature_engineering.sources import Adapter, load_sources, load_table


def context(**updates):
    data = sample().model_dump(include=set(Snapshot.model_fields))
    return Snapshot(**(data | updates))


class DistrictDayTests(unittest.TestCase):
    def setUp(self):
        self.request = sample()
        self.rows = self.request.observations

    def test_exact_pool_and_round_trip(self):
        self.assertEqual(len(FEATURE_ORDER), 24)
        self.assertEqual(tuple(self.rows[0].features.model_dump()), FEATURE_ORDER)
        self.assertEqual(InferenceRequest.model_validate_json(self.request.model_dump_json()), self.request)
        self.assertIn("INSUFFICIENT_HISTORY", self.request.flags())
        self.assertIn("ILLUSTRATIVE_MOCK_DATA", self.request.flags())

    def test_missing_and_nil(self):
        first, _, third, last = self.rows
        self.assertEqual(first.features.case_count_input, 0)
        self.assertEqual(first.features.cases_missing, 0)
        self.assertIsNone(first.features.positivity_input)
        self.assertIsNone(third.features.case_count_input)
        self.assertEqual(third.features.cases_missing, 1)
        self.assertIsNone(last.features.cases_lag_1)
        self.assertIsNone(self.request.resources[-1].stock_units)

    def test_accepted_due_reports(self):
        snap = context()
        events = load_sources(MANIFEST, snap)["revisions"]
        visible = latest_accepted(events, snap.as_of_timestamp)
        self.assertTrue(visible["R0"].is_nil)
        self.assertNotIn("R3", visible)
        self.assertEqual(visible["R1"].revision, 1)
        with self.assertRaises(DataError):
            latest_accepted(events + events, snap.as_of_timestamp)
        report = self.request.reporting[-1]
        self.assertEqual((report.expected_reports, report.received_reports, report.on_time_reports), (2, 1, 0))
        self.assertEqual(report.affected_facility_ids, ("F03",))
        self.assertEqual(self.rows[-1].features.reporting_completeness, 0.5)

    def test_cutoff_and_revision_replay(self):
        self.assertEqual(self.rows[1].features.case_count_input, 40)
        self.assertIsNone(self.rows[3].features.rainfall_mm)
        later = context(inference_run_id="later", as_of_timestamp="2023-09-18T10:00:00Z")
        result = build_request(MANIFEST, later, "later")
        self.assertEqual(result.observations[1].features.case_count_input, 52)
        self.assertEqual(result.observations[2].features.cases_lag_1, 52)
        self.assertIsNone(result.observations[2].features.rainfall_mm)
        self.assertEqual(result.reporting[1].received_reports, 1)
        self.assertEqual(sample(), self.request)

    def test_ist_rollover_and_utc_only(self):
        self.assertEqual(self.request.origin, date(2023, 9, 17))
        self.assertEqual(context(as_of_timestamp="2023-09-17T18:30:00Z").origin, date(2023, 9, 18))
        for invalid in ("2023-09-17T17:00:00", "2023-09-17T17:00:00+05:30", 123):
            with self.assertRaises(ValidationError):
                context(as_of_timestamp=invalid)

    def test_spatial_and_lab_inputs(self):
        row = self.rows[1].features
        self.assertAlmostEqual(row.positivity_input, 2/3)
        self.assertEqual(row.neighbor_mean_cases_per_100k, 3)
        self.assertEqual(self.rows[-1].features.neighbor_mean_cases_per_100k, 40)
        self.assertIsNone(row.cases_mean_7)

    def test_wrong_run_or_mode(self):
        for change in ({"simulation_run_id": "other"}, {"data_mode": "simulation"}):
            with self.assertRaises(DataError):
                build_request(MANIFEST, context(**change), "v1")

    def test_bad_features_and_truth_rejected(self):
        data = self.rows[1].features.model_dump()
        for change in ({"population": 0}, {"positivity_input": 2}, {"cases_missing": True},
                       {"fever_input": -1}, {"case_count_input": "3"}, {"case_count_input": None},
                       {"simulated_outbreak": 1}, {"season_sin": float("nan")}, {"rainfall_mm": float("inf")}):
            with self.subTest(change=change), self.assertRaises(ValidationError):
                Features.model_validate(data | change)
        self.assertNotIn("outbreak", self.request.model_dump_json())
        with self.assertRaises(DataError):
            list(load_table(MANIFEST.parent, "lab", Adapter(file="../evaluation_only/mock_labels.csv")))

    def test_future_duplicates_mixed_rows_and_bad_dates(self):
        for table in ("observations", "reporting", "resources"):
            for change in ({"date": "2023-09-18"}, {"date": "2015-09-17"},
                           {"simulation_run_id": "bad"}, {"date": "20230917"}):
                data = self.request.model_dump(mode="json")
                data[table][0].update(change)
                with self.assertRaises(ValidationError):
                    InferenceRequest.model_validate(data)
            data = self.request.model_dump(mode="json")
            data[table].append(data[table][0])
            with self.assertRaises(ValidationError):
                InferenceRequest.model_validate(data)

    def test_max_districts(self):
        data = self.request.model_dump(mode="json")
        for n in range(34):
            data["observations"].append(data["observations"][0] | {"district_id": f"X{n}"})
        InferenceRequest.model_validate(data)
        data["observations"].append(data["observations"][0] | {"district_id": "extra"})
        with self.assertRaises(ValidationError):
            InferenceRequest.model_validate(data)

    def test_rolling_prior_only_with_calendar_gap(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "copy"
            shutil.copytree(MANIFEST.parent, root)
            file = root / "surveillance.csv"
            lines = file.read_text().splitlines()
            history = []
            for lag in range(2, 29):
                day = self.request.origin - timedelta(days=lag)
                history.append(f"run_demo,mock,DEMO-D01,{day},{day}T12:00:00Z,0,0")
            file.write_text("\n".join(lines + history))
            def features():
                result = build_request(root / MANIFEST.name, context(), "v1")
                return next(r.features for r in result.observations if r.key == self.rows[1].key)
            row = features()
            self.assertEqual((row.cases_mean_28, row.cases_std_28, row.cases_mean_7), (0, 0, 0))
            self.assertIsNone(row.seasonal_deviation_z)
            file.write_text("\n".join(lines + history[1:]))
            self.assertIsNone(features().cases_mean_7)
            file.write_text("\n".join(lines + [history[0].replace("run_demo", "other")]))
            with self.assertRaises(DataError):
                features()

    def test_schema_rejects_extra_columns(self):
        with tempfile.TemporaryDirectory() as temp:
            Path(temp, "data.csv").write_text("district_id,name,population,label\nD,A,100,1")
            with self.assertRaises(DataError):
                list(load_table(Path(temp), "districts", Adapter(file="data.csv")))

    @unittest.skipUnless(importlib.util.find_spec("pyarrow"), "PyArrow not installed")
    def test_parquet_roundtrip(self):
        import pyarrow as pa
        import pyarrow.parquet as pq
        with tempfile.TemporaryDirectory() as temp:
            table = pa.table({"district_id": ["D"], "name": ["Test"], "population": [100]})
            pq.write_table(table, Path(temp, "source.parquet"))
            row, = load_table(Path(temp), "districts", Adapter(file="source.parquet"))
            self.assertEqual(row.population, 100)


class OutputTests(unittest.TestCase):
    def test_bounds(self):
        with self.assertRaises(ValidationError):
            ForecastPoint(target_date="2023-09-18", predicted_cases=3, lower=4, upper=5)
        with self.assertRaises(ValidationError):
            ResourcePoint(target_date="2023-09-18", resource_type="staff", projected_demand=10,
                          available_capacity=8, gap=1, unit="people")
        with self.assertRaises(ValidationError):
            Allocation(district_id="D", requested_units=10, allocated_units=5, unmet_units=4)
        with self.assertRaises(ValidationError):
            AllocateRequest(simulation_run_id="r", inference_run_id="i", resource_type="stock",
                            available_units=10, minimum_reserve=11)

    def test_forecast_window(self):
        req = sample()
        result = Registry().infer(req).model_dump()
        result["engine_statuses"]["horizon"] = {"status": "ok"}
        result["model_versions"]["horizon"] = "mock"
        from ml.common.outputs import InferenceResult
        for offset in (0, 1, 7, 8, 15):
            point = ForecastPoint(target_date=req.origin + timedelta(days=offset),
                                  predicted_cases=None, lower=None, upper=None)
            result["horizon"]["case_forecasts"] = [dict(
                district_id="DEMO-D01", target_definition="mock", model_version="mock", points=[point])]
            if offset in (1, 7):
                InferenceResult(**result).validate_horizon(7)
            else:
                with self.assertRaises(ValueError):
                    InferenceResult(**result).validate_horizon(7)


class RuntimeTests(unittest.TestCase):
    def test_seed(self):
        def draw():
            rng = seed_everything(37)
            return random.random(), np.random.random(), rng.random()
        self.assertEqual(draw(), draw())

    def test_artifact_integrity(self):
        with tempfile.TemporaryDirectory() as temp:
            store = ArtifactStore(Path(temp))
            args = dict(engine="pulse", model_version="v1", feature_version="x",
                        training_manifest_ref="test-only")
            metadata = store.save({"test": 1}, **args)
            self.assertEqual(store.load("pulse", "v1", "x"), ({"test": 1}, metadata))
            with self.assertRaises(FileExistsError):
                store.save({}, **args)
            with self.assertRaises(Unavailable):
                store.load("pulse", "v1", "y")
            with self.assertRaises(ValueError):
                store.load("pulse", "../escape", "x")
            Path(temp, metadata.artifact_ref).write_bytes(b"damaged")
            with self.assertRaises(Unavailable):
                store.load("pulse", "v1", "x")

    def test_missing_artifact(self):
        with tempfile.TemporaryDirectory() as temp:
            reg = Registry()
            self.assertFalse(reg.register_artifact("pulse", "v0", ArtifactStore(Path(temp)), "x", None))
            self.assertEqual(reg.health()["pulse"].reason, "ARTIFACT_UNAVAILABLE")
            self.assertEqual(reg.infer(sample()).pulse, ())

    def test_loaded_artifact_is_pinned_and_reused(self):
        with tempfile.TemporaryDirectory() as temp:
            reg = Registry()
            store = ArtifactStore(Path(temp))
            req = sample()
            meta = store.save({}, engine="echo", model_version="mock-v1",
                              feature_version=req.feature_version, training_manifest_ref="test")
            def factory(model):
                return lambda request, upstream: Outcome((), EngineStatus(status="ok"))
            self.assertTrue(reg.register_artifact("echo", "mock-v1", store, req.feature_version,
                                                  factory, mode="mock"))
            Path(temp, meta.artifact_ref).unlink()
            self.assertEqual(reg.infer(req).model_versions["echo"], "mock-v1")
            other = req.model_copy(update={"feature_version": "other"})
            self.assertEqual(reg.infer(other).engine_statuses["echo"].reason, "FEATURE_VERSION_MISMATCH")

    def test_future_forecast_outside_requested_horizon_is_isolated(self):
        reg = Registry()
        def bad(request, upstream):
            series = dict(district_id="DEMO-D01", model_version="mock", target_definition="mock",
                          points=[dict(target_date="2023-09-25", predicted_cases=None, lower=None, upper=None)])
            return Outcome(Forecasts(case_forecasts=[series], resource_forecasts=[]), EngineStatus(status="ok"))
        reg.register("horizon", "mock", bad, mode="mock", allow_partial=True)
        with self.assertLogs("epiwatch.registry", level="ERROR"):
            result = reg.infer(sample())
        self.assertEqual(result.engine_statuses["horizon"].reason, "ENGINE_ERROR")
        self.assertFalse(result.horizon.case_forecasts)

    def test_order_and_mode(self):
        calls = []
        reg = Registry()
        def stub(name):
            def run(request, upstream):
                calls.append((name, tuple(upstream)))
                empty = Forecasts(case_forecasts=(), resource_forecasts=()) if name == "horizon" else ()
                return Outcome(empty, EngineStatus(status="ok"))
            return run
        for name in DEPENDENCIES:
            reg.register(name, "mock-v1", stub(name), mode="mock")
        result = reg.infer(sample())
        self.assertEqual(calls, list(DEPENDENCIES.items()))
        self.assertTrue(all(v == "mock-v1" for v in result.model_versions.values()))
        with self.assertRaises(ValueError):
            reg.register("echo", "v2", stub("echo"))
        simulation = sample().model_copy(update={"data_mode": "simulation"})
        self.assertEqual(reg.infer(simulation).engine_statuses["echo"].reason, "MODE_MISMATCH")
        self.assertEqual(len(calls), 6)

    def test_degraded_dependency(self):
        reg = Registry()
        def empty(request, upstream):
            return Outcome((), EngineStatus(status="ok"))
        reg.register("pulse", "v1", empty, mode="mock")
        reg.register("prism", "v1", empty, mode="mock", allow_partial=True)
        result = reg.infer(sample())
        self.assertEqual(result.engine_statuses["pulse"].reason, "DEPENDENCY_UNAVAILABLE")
        self.assertEqual(result.engine_statuses["prism"].status, "partial")
