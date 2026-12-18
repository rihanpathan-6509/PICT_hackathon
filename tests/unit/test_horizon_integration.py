"""Small temporary XGBoost fits only. No trained artifacts are checked in."""
import json
import secrets
import socket
import tempfile
import threading
import time
import unittest
from dataclasses import replace
from http.client import HTTPConnection
from pathlib import Path

import uvicorn
from pydantic import SecretStr

from ml.common.core import DataError, Settings
from ml.common.outputs import InferenceResult
from ml.engines.horizon.model import COLUMNS, LEADS, Policy
from ml.engines.horizon.detector import Horizon
from ml.evaluation.horizon import compare, resource_metrics, rolling_origins
from ml.inference.horizon import load_model
from ml.inference.pulse import pulse_registry
from ml.training.horizon import train
from ml.training.pulse import train as train_pulse
from ml_service.app import create_app
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.horizon_smoke import START, END, TRAIN_END, VALID_END, ORIGIN, DAY, A, B, build
from tests.fixtures.pulse_smoke import END as NORMAL_END
from tests.unit.test_nexus_geography import compile_demo


class HorizonIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = root = Path(tmp.name)
        cls.manifest = build(root / "fixture")
        cls.path = root / "rows.parquet"
        write_parquet(batch_rows([cls.manifest], daily_cutoffs(START, END)), cls.path)
        cls.settings = Settings.load().model_copy(update=dict(
            artifact_root=root / "models", allow_mock=True, horizon_version="mock-v1",
            horizon_capacity=root / "capacity.json", token=SecretStr(secrets.token_hex(16)),
            echo_manifest=cls.manifest, nexus_graph=root / "graph.json", pulse_version="pulse-demo"))
        compile_demo(root)
        train_pulse(cls.path, START, NORMAL_END, "pulse-demo", "mock-normal", settings=cls.settings)
        train(cls.path, START, TRAIN_END, VALID_END, "mock-v1", "mock", settings=cls.settings)
        cls.model = load_model(cls.settings)
        cls.registry = pulse_registry(cls.settings)
        cls.request = cls.snapshot(ORIGIN)
        cls.result, cls.outcomes = cls.registry.infer_with_context(cls.request)

    @classmethod
    def snapshot(cls, day, days=14):
        pipe = FeaturePipeline(cls.manifest)
        return pipe.request(pipe.snapshot(f"{day}T18:29:59.999999Z", f"inf_{day}"), "v1", days)

    def test_nested_seven_and_fourteen(self):
        first = self.registry.infer(self.snapshot(ORIGIN, 7))
        self.assertEqual(len(first.horizon.case_forecasts), 2)
        for a, b in zip(first.horizon.case_forecasts, self.result.horizon.case_forecasts, strict=True):
            self.assertEqual(a.points, b.points[:7])
            self.assertEqual([p.target_date for p in b.points], [ORIGIN+i*DAY for i in LEADS])
            self.assertTrue(all(0 <= p.lower <= p.predicted_cases <= p.upper for p in b.points))
        self.assertTrue(all(p.target_date <= ORIGIN+7*DAY for r in first.horizon.resource_forecasts
                            for p in r.forecasts))

    def test_same_snapshot_context(self):
        self.assertTrue(all(self.result.engine_statuses[k].status == "ok"
                            for k in ("pulse","echo","nexus","horizon")))
        evidence, = self.outcomes["horizon"].context
        self.assertEqual(set(evidence["gain_by_lead"][1]), set(COLUMNS))
        self.assertEqual(evidence["districts"][0]["clusters"][0]["role"], "member")
        self.assertEqual(evidence["districts"][1]["clusters"][0]["role"], "watch")
        self.assertIsNotNone(evidence["districts"][0]["reliability"])
        self.assertNotIn("gain_by_lead", self.result.model_dump_json())
        for d, series in zip(evidence["districts"], self.result.horizon.case_forecasts, strict=True):
            for lead, p in enumerate(series.points, 1):
                c = d["contributions"][lead]
                raw = c["base"] + sum(c["strongest"].values()) + c["remaining"]
                self.assertAlmostEqual(max(0, raw), p.predicted_cases, places=4)

    def test_district_only_matches_batch(self):
        req = self.request
        one = req.model_copy(update={k: tuple(r for r in getattr(req, k) if r.district_id == A)
                                     for k in ("observations","resources","reporting")} | {"adjacency": ()})
        result = self.registry.infer(one)
        self.assertEqual(result.horizon.case_forecasts, self.result.horizon.case_forecasts[:1])

    def test_batch_shape_for_36_synthetic_districts(self):
        # Exercise the API shape and actual batched regressors without fitting a statewide model.
        from ml.common.inputs import InferenceRequest
        ids = [f"MOCK-{i:02}" for i in range(36)]
        sample = next(r for r in self.request.observations if r.key == (A, ORIGIN))
        obs = [sample.model_copy(update={"district_id": d}) for d in ids]
        req = InferenceRequest.model_validate(self.request.model_dump() | dict(
            observations=obs, resources=(), reporting=(), adjacency=()))
        engine = Horizon(replace(self.model, districts=frozenset(ids)))
        result = engine(req, self.outcomes)
        self.assertEqual([c.district_id for c in result.data.case_forecasts], ids)
        self.assertEqual(sum(len(c.points) for c in result.data.case_forecasts), 504)
        self.assertEqual(result.status.status, "partial")

    def test_no_origin_reports_withholds_every_district(self):
        obs = tuple(r for r in self.request.observations if r.date < ORIGIN)
        req = self.request.model_copy(update={"observations": obs})
        outcome = self.registry.entries["horizon"].predict(req, self.outcomes)
        self.assertEqual(outcome.status.reason, "NO_ELIGIBLE_DISTRICTS")
        self.assertFalse(outcome.data.case_forecasts or outcome.data.resource_forecasts)

    def test_split_and_cutoff_guard(self):
        self.assertEqual(self.registry.infer(self.snapshot(VALID_END)).engine_statuses["horizon"].reason,
                         "MODEL_NOT_YET_AVAILABLE")
        early = self.request.model_copy(update={"as_of_timestamp": self.request.as_of_timestamp - DAY/4})
        self.assertEqual(self.registry.infer(early).engine_statuses["horizon"].reason, "DAY_CLOSE_REQUIRED")
        with self.assertRaises(DataError):
            list(rolling_origins(self.model, self.path, VALID_END, END, settings=self.settings))
        with self.assertRaises(DataError):
            train(self.path, START, START+15*DAY, VALID_END, "short", "test", settings=self.settings)

    def test_isolation(self):
        for field, value in (("simulation_run_id", "foreign"), ("data_mode", "simulation"),
                             ("config_version", "other"), ("feature_version", "other")):
            changed = self.request.model_copy(update={field: value})
            result = self.registry.infer(changed)
            self.assertEqual(result.engine_statuses["horizon"].status, "unavailable")
            self.assertFalse(result.horizon.case_forecasts or result.horizon.resource_forecasts)

    def test_missing_origin_is_partial_without_zero_fill(self):
        for i in (96, 98):
            result, context = self.registry.infer_with_context(self.snapshot(START+i*DAY))
            self.assertEqual([f.district_id for f in result.horizon.case_forecasts], [B])
            self.assertIn(A, context["horizon"].context[0]["withheld"])
            self.assertEqual(result.engine_statuses["horizon"].status, "partial")

    def test_no_fallback_for_missing_or_corrupt_version(self):
        path = self.root / "models" / "horizon" / "bad"
        path.mkdir()
        (path/"metadata.json").write_text("{}")
        (path/"model.joblib").write_bytes(b"invalid")
        for v in ("bad", "unknown", None):
            result = pulse_registry(self.settings.model_copy(update={"horizon_version": v})).infer(self.request)
            self.assertEqual(result.engine_statuses["horizon"].status, "unavailable")
            self.assertFalse(result.horizon.case_forecasts)

    def test_roundtrip_and_refit_without_future_information(self):
        self.assertEqual(pulse_registry(self.settings).infer(self.request).horizon, self.result.horizon)
        early = self.root / "only_fit_and_validation.parquet"
        write_parquet(batch_rows([self.manifest], daily_cutoffs(START, VALID_END)), early)
        train(early, START, TRAIN_END, VALID_END, "copy", "truncated", settings=self.settings)
        cfg = self.settings.model_copy(update={"horizon_version": "copy"})
        rerun = pulse_registry(cfg).infer(self.request)
        self.assertEqual([c.points for c in rerun.horizon.case_forecasts],
                         [c.points for c in self.result.horizon.case_forecasts])
        self.assertEqual(self.result.horizon.resource_forecasts, rerun.horizon.resource_forecasts)
        self.assertEqual(load_model(cfg).radii, self.model.radii)

    def test_uncertainty_is_independent_of_reporting_warning(self):
        echo = self.outcomes["echo"]
        altered = tuple(r.model_copy(update={"metrics": r.metrics.model_copy(update={"reliability": .1})})
                        for r in echo.context)
        outcome = self.registry.entries["horizon"].predict(
            self.request, {"echo": replace(echo, context=altered), "nexus": self.outcomes["nexus"]})
        self.assertEqual(outcome.data.case_forecasts, self.result.horizon.case_forecasts)
        self.assertIn("REPORTING_CAUTION", outcome.context[0]["issues"])

    def test_missing_calibration_and_wrong_mode_assumptions(self):
        a = Policy.load().resources.model_copy(update={"mode": "simulation"})
        model = replace(self.model, policy=self.model.policy.model_copy(update={"resources": a}),
                        radii=dict.fromkeys(LEADS))
        forecast = Horizon(model)(self.request, self.outcomes)
        self.assertTrue(forecast.data.case_forecasts)
        self.assertTrue(all(p.lower is None and p.upper is None for c in forecast.data.case_forecasts
                            for p in c.points))
        self.assertFalse(forecast.data.resource_forecasts)
        self.assertEqual(forecast.status.status, "partial")

    def test_invalid_plan_preserves_disease_forecasts(self):
        cfg = self.settings.model_copy(update={"horizon_capacity": self.root / "absent.json"})
        result = pulse_registry(cfg).infer(self.request)
        self.assertEqual(result.horizon.case_forecasts, self.result.horizon.case_forecasts)
        self.assertFalse(result.horizon.resource_forecasts)
        self.assertEqual(result.engine_statuses["horizon"].reason, "INVALID_CAPACITY_CONFIGURATION")

    def test_rolling_comparison(self):
        rows = list(rolling_origins(self.model, self.path, VALID_END+DAY, END, settings=self.settings))
        self.assertTrue(all(r["origin"] > VALID_END and r["target_date"] <= END for r in rows))
        self.assertEqual({r["lead"] for r in rows}, set(LEADS))
        self.assertGreater(len({r["origin"] for r in rows}), 1)
        scores = compare(rows)
        self.assertEqual(scores["overall"]["n"], len(rows))
        for name in ("seasonal_naive", "moving_average", "persistence"):
            self.assertEqual(scores["baseline/"+name]["n"], scores["matched_model/"+name]["n"])
        self.assertEqual(scores["district/"+A]["n"] + scores["district/"+B]["n"], len(rows))

    def test_admission_occupancy_and_shortage_evaluation(self):
        first = {r.resource_type: r for r in self.result.horizon.resource_forecasts[0].forecasts
                 if r.target_date == ORIGIN+DAY}
        outcomes = {("run_demo", "mock", A, ORIGIN+DAY, k): (first[k].projected_demand+1, None)
                    for k in ("occupancy", "admissions")}
        outcomes["foreign","mock",A,ORIGIN+DAY,"admissions"] = (1000, None)
        outcomes["run_demo","mock",A,ORIGIN+DAY,"total_beds"] = (24, 20)
        score = resource_metrics(self.result, outcomes)
        self.assertEqual(score["admissions"]["n"], 1)
        self.assertAlmostEqual(score["admissions"]["mae"], 1)
        self.assertAlmostEqual(score["occupancy"]["rmse"], 1)
        self.assertEqual(score["total_beds"]["shortage_accuracy"], 1)
        self.assertIsNone(score["medical_staff"]["shortage_accuracy"])

    def test_private_fastapi_loopback(self):
        app = create_app(self.settings)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            server = uvicorn.Server(uvicorn.Config(app, log_level="error", ws="none", http="h11"))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            try:
                for _ in range(250):
                    if server.started:
                        break
                    time.sleep(.02)
                self.assertTrue(server.started)
                for days in (7, 14):
                    client = HTTPConnection("127.0.0.1", sock.getsockname()[1], timeout=10)
                    try:
                        req = self.snapshot(ORIGIN, days)
                        client.request("POST", "/internal/v1/infer", req.model_dump_json(),
                                       {"Content-Type": "application/json",
                                        "X-Internal-Token": self.settings.token.get_secret_value()})
                        response = client.getresponse()
                        self.assertEqual(response.status, 200)
                        result = InferenceResult.model_validate(json.loads(response.read()))
                        self.assertEqual(result.horizon, self.registry.infer(req).horizon)
                        self.assertEqual(len(result.horizon.case_forecasts[0].points), days)
                    finally:
                        client.close()
            finally:
                server.should_exit = True
                thread.join(timeout=5)
