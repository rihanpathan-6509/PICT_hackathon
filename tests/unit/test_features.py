import csv
import importlib.util
import json
import math
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from ml.common.core import DataError
from ml.common.inputs import FEATURE_ORDER
from ml_service.sample import MANIFEST
from pipelines.feature_engineering.batch import (
    audit_columnar, batch_rows, daily_cutoffs, validate_parquet, write_parquet,
)
from pipelines.feature_engineering.district_day import FeaturePipeline, build_request
from tests.fixtures.feature_history import ORIGIN, extend

DAY = timedelta(days=1)
END = "2023-09-17T18:29:59Z"
LATER = "2023-09-18T10:00:00Z"


class FeatureTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.manifest = extend(self.root / "history")

    def replace(self, table, before, after):
        path = self.manifest.parent / f"{table}.csv"
        content = path.read_text()
        self.assertIn(before, content)
        path.write_text(content.replace(before, after))

    def rows(self, cutoff=END):
        pipe = FeaturePipeline(self.manifest)
        return pipe.origin_rows(pipe.snapshot(cutoff, "fixture"))

    def test_all_24_against_hand_calculated_values(self):
        first, second = self.rows()
        # Prior counts are 0,2,...,28. Sum 405, sum of squares 7713.
        mu = 405 / 28
        sigma = math.sqrt(7713 / 28 - mu * mu)
        angle = math.tau * 259 / 365
        expected = [
            40, 80, 40/60, 0, 0, 0, 1, 0, 7, 27/7, mu, sigma,
            (27/7 - 11)/12, (40 - mu)/sigma, 40, 7.2, 26, 75, 7.5, 14,
            math.sin(angle), math.cos(angle), 3, 100000,
        ]
        self.assertEqual(len(FEATURE_ORDER), len(expected))
        for key, value in zip(FEATURE_ORDER, expected):
            with self.subTest(feature=key):
                self.assertAlmostEqual(getattr(first.features, key), value, places=10)
        self.assertEqual(first.quality_flags, ())
        self.assertEqual(second.features.neighbor_mean_cases_per_100k, 40)
        self.assertIn("INSUFFICIENT_HISTORY", second.quality_flags)
        self.assertEqual(second.features.reporting_completeness, .5)

    def test_current_count_cannot_change_baseline(self):
        before = self.rows()[0].features
        self.replace("surveillance", ",40,80", ",400,800")
        after = self.rows()[0].features
        for name in ("cases_lag_1", "cases_lag_7", "cases_mean_7", "cases_mean_28",
                     "cases_std_28", "case_growth_smoothed"):
            self.assertEqual(getattr(before, name), getattr(after, name))
        self.assertNotEqual(before.seasonal_deviation_z, after.seasonal_deviation_z)

    def test_gap_is_not_a_row_shift(self):
        for table in ("surveillance", "weather"):
            path = self.manifest.parent / f"{table}.csv"
            lines = [line for line in path.read_text().splitlines() if "2023-09-10" not in line]
            path.write_text("\n".join(lines))
        row = self.rows()[0].features
        for key in ("cases_lag_7", "cases_mean_7", "cases_mean_28", "cases_std_28",
                    "case_growth_smoothed", "seasonal_deviation_z"):
            self.assertIsNone(getattr(row, key))
        pipe = FeaturePipeline(self.manifest)
        snap = pipe.snapshot(END, "missing")
        result = pipe.request(snap, "test")
        gap = next(r for r in result.observations if r.key == ("DEMO-D01", ORIGIN - 7 * DAY))
        self.assertEqual(gap.features.cases_missing, 1)
        self.assertEqual(row.cases_lag_1, 0)
        self.assertIsNone(row.rainfall_prior_14_mean)
        self.assertEqual(row.rainfall_lag_14, 14)

    def test_missing_whole_day_and_imputation_isolation(self):
        pipe = FeaturePipeline(MANIFEST)
        snap = pipe.snapshot("2023-09-18T07:00:00Z", "empty")
        original = pipe.origin_rows(snap)
        self.assertTrue(all(r.features.case_count_input is None for r in original))
        filled = pipe.model_inputs(snap)
        self.assertEqual(filled[0].features.case_count_input, 40)
        self.assertEqual(filled[0].features.cases_missing, 1)
        self.assertIn("IMPUTED_CASE_COUNT_INPUT", filled[0].quality_flags)
        self.assertIsNone(filled[0].features.cases_per_100k)
        self.assertIsNone(filled[1].features.neighbor_mean_cases_per_100k)
        self.assertEqual(original, pipe.origin_rows(snap))
        after = pipe.snapshot("2023-09-19T12:00:00Z", "tomorrow")
        self.assertIsNone(pipe.model_inputs(after)[0].features.case_count_input)
        self.assertIsNone(pipe.origin_rows(after)[0].features.cases_lag_1)

    def test_zero_denominators(self):
        self.replace("districts", "A,100000", "A,")
        self.replace("lab", ",60,40", ",0,0")
        first, second = self.rows()
        self.assertIsNone(first.features.cases_per_100k)
        self.assertIsNone(second.features.neighbor_mean_cases_per_100k)
        self.assertIsNone(first.features.positivity_input)
        self.assertEqual(first.features.lab_missing, 1)
        self.assertIsNone(self.rows("2023-09-17T11:59:59Z")[1].features.reporting_completeness)
        self.replace("districts", "A,\n", "A,0\n")
        with self.assertRaises(DataError):
            self.rows()

    def test_growth_zero_history_and_finite_transition(self):
        for lag in range(8, 15):
            self.replace("surveillance", f"Z,{lag},{lag*2}\n", "Z,0,0\n")
        self.assertAlmostEqual(self.rows()[0].features.case_growth_smoothed, 27/7)
        for lag in range(2, 8):
            self.replace("surveillance", f"Z,{lag},{lag*2}\n", "Z,0,0\n")
        self.assertEqual(self.rows()[0].features.case_growth_smoothed, 0)

    def test_due_and_accepted_boundaries(self):
        pipe = FeaturePipeline(self.manifest)
        def get(clock):
            snap = pipe.snapshot(f"2023-09-17T{clock}Z", "t" + clock)
            return pipe.origin_rows(snap)[1].features
        self.assertIsNone(get("11:59:59").reporting_completeness)
        due = get("12:00:00")
        self.assertEqual(due.reporting_completeness, 0)
        self.assertIsNone(due.case_count_input)
        self.assertEqual(get("13:00:00").reporting_completeness, 1)
        self.assertEqual(get("14:00:00").reporting_completeness, .5)

    def test_future_weather_and_revision_do_not_leak_into_training(self):
        rows = list(batch_rows([self.manifest], [END, LATER]))
        self.assertEqual(rows[0]["case_count_input"], 40)
        self.assertIsNone(rows[1]["rainfall_mm"])
        self.assertEqual(rows[2]["cases_lag_1"], 52)
        self.assertIsNone(rows[2]["rainfall_mm"])
        self.replace("surveillance", ",52,90", ",1000,4000")
        self.replace("weather", ",16,28,83", ",100,32,87")
        self.assertEqual(rows[:2], list(batch_rows([self.manifest], [END])))

    def test_spatial_as_of_and_zero(self):
        self.replace("surveillance", "DEMO-D02,2023-09-17,2023-09-17T13:00:00Z,6",
                     "DEMO-D02,2023-09-17,2023-09-17T14:00:00Z,0")
        self.assertIsNone(self.rows("2023-09-17T13:59:59Z")[0].features.neighbor_mean_cases_per_100k)
        self.assertEqual(self.rows()[0].features.neighbor_mean_cases_per_100k, 0)
        self.replace("adjacency", "DEMO-D01,DEMO-D02", "")
        self.assertIsNone(self.rows()[0].features.neighbor_mean_cases_per_100k)

    def test_leap_year(self):
        row = self.rows("2024-12-31T13:00:00Z")[0]
        self.assertAlmostEqual(row.features.season_sin, math.sin(math.tau * 365 / 366))
        self.assertAlmostEqual(row.features.season_cos, math.cos(math.tau * 365 / 366))

    def test_batch_isolation(self):
        second = extend(self.root / "other", "run_other")
        self.replace("surveillance", ",40,80", ",150,180")
        rows = list(batch_rows([self.manifest, second], [END]))
        self.assertEqual([r["case_count_input"] for r in rows], [150, 6, 40, 6])
        self.assertEqual([r["neighbor_mean_cases_per_100k"] for r in rows], [3, 150, 3, 40])
        self.assertNotEqual(rows[0]["inference_run_id"], rows[2]["inference_run_id"])
        with self.assertRaises(DataError):
            list(batch_rows([second, second], [END]))

    def test_incremental_matches_one_shot_and_batch(self):
        times = list(daily_cutoffs(ORIGIN - 29 * DAY, ORIGIN + DAY))
        pipe = FeaturePipeline(self.manifest)
        exported = iter(batch_rows([self.manifest], times))
        for index, cutoff in enumerate(times):
            snap = pipe.snapshot(cutoff, f"inf_{index}")
            result = pipe.origin_rows(snap)
            for row in result:
                record = next(exported)
                self.assertEqual(row.features.model_dump(), {k: record[k] for k in FEATURE_ORDER})
            if index in (0, 28, 29, 30):
                req = build_request(self.manifest, snap, "mock")
                self.assertEqual(req, pipe.request(snap, "mock"))
                self.assertEqual(result, tuple(r for r in req.observations if r.date == snap.origin))
        with self.assertRaises(DataError):
            pipe.origin_rows(pipe.snapshot(END, "rewind"))

    def test_warmup_history_is_preserved(self):
        pipe = FeaturePipeline(self.manifest)
        snap = pipe.snapshot(END, "short")
        self.assertEqual(pipe.request(snap, "test", history_days=1).observations, pipe.origin_rows(snap))

    def test_truth_alias_rejected(self):
        self.replace("surveillance", ",cases,", ",outbreak_label,")
        manifest = json.loads(self.manifest.read_text())
        manifest["tables"]["surveillance"]["columns"] = {"outbreak_label": "reported_cases"}
        self.manifest.write_text(json.dumps(manifest))
        with self.assertRaises(DataError):
            self.rows()

    def test_typed_parquet_and_validation(self):
        target = self.root / "test.parquet"
        times = list(daily_cutoffs(ORIGIN - DAY, ORIGIN + DAY))
        self.assertEqual(write_parquet(batch_rows([self.manifest], times), target, 2), 6)
        csv_path = self.root / "test.csv"
        summary = validate_parquet(target, csv_path)
        self.assertEqual(summary["complete_rows"], 1)
        with csv_path.open() as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(rows[2]["cases_lag_1"], "0")
        self.assertEqual(rows[3]["rainfall_mm"], "")
        self.assertEqual(tuple(rows[0])[-24:], FEATURE_ORDER)
        with self.assertRaises(FileExistsError):
            write_parquet([], target)
        self.assertEqual(validate_parquet(target), summary)
        if all(importlib.util.find_spec(p) for p in ("polars", "duckdb")):
            self.assertEqual(audit_columnar(target), summary["nulls"])

    def test_unsorted_batch_leaves_no_output(self):
        target = self.root / "invalid.parquet"
        with self.assertRaises(DataError):
            write_parquet(batch_rows([self.manifest], [LATER, END]), target, 1)
        self.assertFalse(target.exists())

    def test_typed_parquet_input_matches_csv(self):
        import pyarrow as pa
        import pyarrow.parquet as pq
        from pipelines.feature_engineering.sources import load_sources

        times = [END, LATER]
        expected = list(batch_rows([self.manifest], times))
        manifest = json.loads(self.manifest.read_text())
        snapshot = FeaturePipeline(self.manifest).snapshot(END, "convert")
        for name, table in load_sources(self.manifest, snapshot).items():
            target = self.manifest.parent / f"{name}.parquet"
            pq.write_table(pa.Table.from_pylist([r.model_dump() for r in table]), target)
            manifest["tables"][name] = {"file": target.name}
        self.manifest.write_text(json.dumps(manifest))
        self.assertEqual(list(batch_rows([self.manifest], times)), expected)

    def test_hidden_table_location_is_rejected(self):
        hidden = self.manifest.parent / "evaluation_only"
        hidden.mkdir()
        (self.manifest.parent / "lab.csv").rename(hidden / "lab.csv")
        manifest = json.loads(self.manifest.read_text())
        manifest["tables"]["lab"]["file"] = "evaluation_only/lab.csv"
        self.manifest.write_text(json.dumps(manifest))
        with self.assertRaises(DataError):
            self.rows()

    def test_visible_withdrawal_removes_spatial_value(self):
        with (self.manifest.parent / "surveillance.csv").open("a") as source:
            source.write("run_demo,mock,DEMO-D01,2023-09-17,2023-09-17T17:00:00Z,,80\n")
        pipeline = FeaturePipeline(self.manifest)
        early = pipeline.origin_rows(pipeline.snapshot("2023-09-17T16:59:59Z", "early"))
        late = pipeline.origin_rows(pipeline.snapshot(END, "late"))
        self.assertEqual(early[1].features.neighbor_mean_cases_per_100k, 40)
        self.assertIsNone(late[1].features.neighbor_mean_cases_per_100k)
        self.assertIsNone(late[0].features.case_count_input)
