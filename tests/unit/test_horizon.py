"""Unit tests for causal features, chronological splits, arithmetic and evaluation."""
import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

from ml.baselines.horizon import baselines
from ml.common.core import DataError, Settings
from ml.common.inputs import Resources
from ml.common.outputs import CaseForecast, ForecastPoint
from ml.engines.horizon.model import COLUMNS, Policy, radius, vector
from ml.engines.horizon.resources import Capacity, Flow, load_plans, project, visible
from ml.evaluation.horizon import metrics
from ml.training.horizon import examples, load_rows
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.horizon_smoke import START, END, TRAIN_END, VALID_END, ORIGIN, DAY, A, B, build


class InputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        cls.manifest = build(root / "demo")
        cls.policy = Policy.load()
        cls.settings = Settings.load()
        file = root / "features.parquet"
        write_parquet(batch_rows([cls.manifest], daily_cutoffs(START, END)), file)
        _, cls.rows = load_rows(file, cls.settings)

    def test_stable_growth_decline_and_spike_inputs(self):
        for i, y in [(71, 12), (72, 12), (48, 8), (56, 32), (64, 8), (106, 55), (109, 44)]:
            f = self.rows[START+i*DAY, A]
            self.assertEqual(f.case_count_input, y)
            self.assertEqual(vector(f, self.policy)[COLUMNS.index("case_count_input")], y)

    def test_population_is_opt_in_and_preserves_feature_order(self):
        f = self.rows[ORIGIN, A]
        original = vector(f, self.policy)
        self.assertEqual(len(original), len(COLUMNS))
        extended = self.policy.model_copy(update={"include_population": True})
        self.assertEqual(vector(f, extended), original + [f.population])
        self.assertIsNone(vector(f.model_copy(update={"cases_missing": 1}), extended))

    def test_delayed_report_is_usable_only_after_release(self):
        delayed = self.rows[START+98*DAY, A]
        self.assertTrue(delayed.cases_missing)
        self.assertIsNone(vector(delayed, self.policy))
        self.assertEqual(self.rows[START+99*DAY, A].cases_lag_1, 8)
        self.assertIsNone(self.rows[START+97*DAY, A].cases_lag_1)
        self.assertIsNone(self.rows[START+96*DAY, A].case_count_input)

    def test_flags_override_imputation_and_keep_zero(self):
        f = self.rows[ORIGIN, A]
        missing = f.model_copy(update=dict(cases_missing=1))
        self.assertIsNone(vector(missing, self.policy))
        nil = f.model_copy(update=dict(case_count_input=0, lab_missing=1, fever_missing=1))
        x = dict(zip(COLUMNS, vector(nil, self.policy)))
        self.assertEqual(x["case_count_input"], 0)
        self.assertIsNone(x["positivity_input"])
        self.assertIsNone(x["fever_input"])
        self.assertEqual(self.rows[START+101*DAY, A].case_count_input, 0)

    def test_minimum_history_and_reporting(self):
        self.assertIsNone(vector(self.rows[START+6*DAY, B], self.policy))
        for value in (None, 0., .59):
            f = self.rows[ORIGIN, B].model_copy(update={"reporting_completeness": value})
            self.assertIsNone(vector(f, self.policy))
        self.assertIsNotNone(vector(self.rows[START+7*DAY, B], self.policy))

    def test_purge_across_all_split_boundaries(self):
        for lo, hi in [(START, TRAIN_END), (TRAIN_END+DAY, VALID_END), (VALID_END+DAY, END)]:
            pairs = list(examples(self.rows, lo, hi, self.policy))
            self.assertTrue(pairs)
            self.assertTrue(all(lo <= d < d+h*DAY <= d+14*DAY <= hi for d, _, h, _, _ in pairs))
            self.assertEqual(max(d for d, *_ in pairs), hi-14*DAY)

    def test_target_is_reported_count_not_imputation(self):
        subset = dict(self.rows)
        subset[ORIGIN+DAY, A] = subset[ORIGIN+DAY, A].model_copy(update={"cases_missing": 1})
        sample = list(examples(subset, ORIGIN, ORIGIN+14*DAY, self.policy))
        self.assertEqual([h for _, d, h, _, _ in sample if d == A], list(range(2, 15)))

    def test_no_later_covariates_in_any_lead(self):
        baseline = list(examples(self.rows, ORIGIN, ORIGIN+14*DAY, self.policy))
        altered = {k: f.model_copy(update=dict(temperature_c=500., rainfall_mm=500.,
                                               neighbor_mean_cases_per_100k=999.,
                                               reporting_completeness=.8)) if k[0] > ORIGIN else f
                   for k, f in self.rows.items()}
        self.assertEqual(baseline, list(examples(altered, ORIGIN, ORIGIN+14*DAY, self.policy)))

    def test_mixed_run_and_intraday_training_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            for index in (0, 1):
                rows = list(batch_rows([self.manifest], daily_cutoffs(START, START)))
                if index == 0:
                    rows[-1]["simulation_run_id"] = "foreign"
                else:
                    for row in rows:
                        row["as_of_timestamp"] -= timedelta(hours=1)
                path = Path(temp) / f"{index}.parquet"
                write_parquet(rows, path)
                with self.assertRaises(DataError):
                    load_rows(path, self.settings)

    def test_baselines_repeat_last_week_and_exclude_future(self):
        history = {ORIGIN-i*DAY: 10-i for i in range(7)}
        history[ORIGIN+DAY] = 9000
        for h in range(1, 15):
            b = baselines(history, ORIGIN, h)
            self.assertEqual((b["persistence"], b["moving_average"]), (10, 7))
            self.assertEqual(b["seasonal_naive"], 4 + (h-1) % 7)
        del history[ORIGIN]
        self.assertEqual(list(baselines(history, ORIGIN, 7).values()), [None]*3)

    def test_calibration_and_zero_denominators(self):
        self.assertEqual(radius(range(-6, 6), self.policy), 6)
        self.assertIsNone(radius([1.]*11, self.policy))
        self.assertIsNone(metrics([(0, 4, None, None)])["wape"])
        self.assertIsNone(metrics([])["mae"])
        scores = metrics([(0, 1, 0, 2), (4, 1, 0, 2), (None, 7, None, None)])
        self.assertEqual([scores[k] for k in ("n","mae","bias","wape","coverage","width")],
                         [2, 2., -1., 1., .5, 2.])
        self.assertAlmostEqual(scores["rmse"], 5**.5)


class ResourceTests(unittest.TestCase):
    def setUp(self):
        self.a = Policy.load().resources.model_copy(update={"general_los": 2, "icu_los": 2,
                                                           "admission_rate": .5, "icu_share": .2})
        self.row = Resources(district_id=A, date=ORIGIN, staffed_beds=10, occupied_beds=9,
                             dengue_occupied_beds=4, available_staff=2, stock_units=10)
        self.plan = Capacity(simulation_run_id="run_demo", data_mode="mock", district_id=A,
                             date=ORIGIN, available_at=f"{ORIGIN}T10:00:00Z",
                             physical_beds=30, operational_beds=15, staffed_icu=2,
                             occupied_icu=2, dengue_icu=2, tests_per_day=12)
        self.series = CaseForecast(district_id=A, target_definition="mock", model_version="test",
                                   points=[ForecastPoint(target_date=ORIGIN+i*DAY, predicted_cases=y,
                                                         lower=None, upper=None)
                                           for i, y in enumerate((10, 0, 0), 1)])

    def test_bed_conservation_capacity_and_shortages(self):
        forecast, detail = project(self.series, self.row, self.plan, self.a)
        rows = {p.resource_type: p for p in forecast.forecasts if p.target_date == ORIGIN+DAY}
        self.assertEqual(rows["admissions"].projected_demand, 5)
        self.assertEqual(rows["occupancy"].projected_demand, 10)
        self.assertEqual(rows["total_beds"].projected_demand, 12)
        self.assertEqual(rows["general_beds"].gap, 2)
        self.assertEqual(rows["icu_beds"].gap, 0)
        self.assertEqual(rows["medical_staff"].gap, 1)
        self.assertEqual(rows["diagnostics"].gap, 8)
        self.assertEqual(rows["supply_stock"].gap, .5)
        self.assertEqual(detail["peak_dates"]["total_beds"], str(ORIGIN+DAY))
        self.assertEqual(detail["first_shortage_dates"]["general_beds"], str(ORIGIN+DAY))
        self.assertEqual([x["dengue_bed_need"] for x in detail["census"]], [7, 5, 0])
        self.assertEqual(detail["census"][-1]["other_bed_need"], 5)

    def test_planned_transfers_and_background_patients(self):
        flow = Flow(date=ORIGIN+DAY, other_transfer_in=3, other_transfer_out=1, other_admissions=1,
                    other_discharges=2, dengue_transfer_in=2, dengue_transfer_out=1)
        plan = self.plan.model_copy(update={"flows": (flow,)})
        _, details = project(self.series, self.row, plan, self.a)
        self.assertEqual(details["census"][0]["other_bed_need"], 6)
        self.assertEqual(details["census"][0]["dengue_bed_need"], 8)

    def test_ward_bottleneck_despite_total_capacity(self):
        plan = self.plan.model_copy(update={"staffed_icu": 2})
        row = self.row.model_copy(update={"staffed_beds": 15})
        assumptions = self.a.model_copy(update={"icu_share": 1.})
        result, details = project(self.series, row, plan, assumptions)
        first = {r.resource_type: r for r in result.forecasts if r.target_date == ORIGIN+DAY}
        self.assertEqual(first["total_beds"].gap, 0)
        self.assertEqual(first["icu_beds"].gap, 4)
        self.assertEqual(details["census"][0]["unmet_beds"], 4)
        self.assertEqual(first["occupancy"].projected_demand, 8)

    def test_no_icu_or_staff_guesses(self):
        output, details = project(self.series, self.row.model_copy(update={"available_staff": None}),
                                  None, self.a)
        self.assertFalse(details["ward_breakdown"])
        self.assertNotIn("icu_beds", {p.resource_type for p in output.forecasts})
        self.assertTrue(all(p.gap is None for p in output.forecasts if p.resource_type=="medical_staff"))
        output, _ = project(self.series, None, None, self.a)
        self.assertEqual({p.resource_type for p in output.forecasts}, {"admissions", "diagnostics"})

    def test_invalid_capacity_and_departures(self):
        for plan in (self.plan.model_copy(update={"operational_beds": 9}),
                     self.plan.model_copy(update={"flows": (Flow(date=ORIGIN+DAY, other_discharges=99),)}),
                     self.plan.model_copy(update={"district_id": B})):
            with self.assertRaises(DataError):
                project(self.series, self.row, plan, self.a)
        with self.assertRaises(ValueError):
            Capacity.model_validate(self.plan.model_dump() | {"physical_beds": 5})

    def test_asof_plan_revision(self):
        from ml.common.inputs import Snapshot
        stamp = Snapshot(simulation_run_id="run_demo", inference_run_id="i", data_mode="mock",
                         feature_version="v", as_of_timestamp=f"{ORIGIN}T12:00:00Z")
        future = self.plan.model_copy(update={"available_at": stamp.as_of_timestamp+DAY})
        other = self.plan.model_copy(update={"simulation_run_id": "other"})
        self.assertIsNone(visible([future, other], stamp, A))
        self.assertEqual(visible([self.plan, other, future], stamp, A), self.plan)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "plans.json"
            path.write_text(json.dumps([self.plan.model_dump(mode="json")]*2))
            with self.assertRaises(DataError):
                load_plans(path)
