"""Contract checks and synthetic, evaluation-only stress cases."""
import shutil
import tempfile
import unittest
from datetime import date
from pathlib import Path

from pydantic import ValidationError

from ml.common.core import DataError, Settings
from ml.common.inputs import InferenceRequest
from ml.engines.echo.detector import Echo, Episode, assess, unique_notifications
from ml.engines.echo.metrics import Policy, measure
from ml.evaluation.echo import blind_spots, compare_pulse, reliability_by_condition, stress
from ml.inference.pulse import pulse_registry
from ml.training.pulse import train
from ml_service.sample import MANIFEST
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.echo_smoke import extend
from tests.fixtures.pulse_smoke import START, END, DAY

STAMP = "2023-09-17T18:29:59Z"


def snapshot(pipe, stamp=STAMP):
    return pipe.request(pipe.snapshot(stamp, "echo_check"), "snapshot_v1")


def signals(finding):
    return {item.metric: item.value for item in finding.evidence}


class LedgerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "ledger"
        shutil.copytree(MANIFEST.parent, self.root)
        self.path = self.root / "manifest.json"

    def details(self, stamp=STAMP):
        pipeline = FeaturePipeline(self.path)
        request = snapshot(pipeline, stamp)
        return Echo(pipeline=pipeline).analyze(request)[1]

    def test_timely_nil_and_zero(self):
        nil, _, good, _ = self.details()
        self.assertEqual(nil.reports[0].status, "nil")
        self.assertTrue(nil.reports[0].is_nil)
        self.assertEqual(nil.metrics.received, 1)
        self.assertIsNone(nil.metrics.field_completeness)
        self.assertFalse(good.blind_spot)
        self.assertEqual(good.metrics.reliability, 1)
        self.assertEqual(good.metrics.on_time_coverage, 1)
        self.assertEqual(good.facilities["F01"].timeliness, 1)
        p = self.root / "revisions.csv"
        p.write_text(p.read_text().replace("accepted,true", "accepted,false"))
        zero = self.details()[0]
        self.assertEqual(zero.reports[0].status, "accepted")
        self.assertEqual(zero.metrics, nil.metrics)
        self.assertEqual(snapshot(FeaturePipeline(self.path)).observations[0].features.case_count_input, 0)

    def test_eligibility_due_and_acceptance_boundaries(self):
        early = self.details("2023-09-17T11:59:59Z")[-1]
        self.assertEqual(early.metrics.expected, 0)
        self.assertIsNone(early.blind_spot)
        self.assertIsNone(early.metrics.reliability)
        due = self.details("2023-09-17T12:00:00Z")[-1]
        self.assertEqual(due.metrics.expected, 1)
        self.assertEqual(due.reports[0].status, "missing")
        self.assertIsNone(due.metrics.timeliness)
        self.assertEqual((due.metrics.completeness, due.metrics.on_time_coverage), (0, 0))
        self.assertEqual(self.details("2023-09-17T12:55:00Z")[-1].reports[0].status, "pending")
        self.assertEqual(self.details("2023-09-17T13:00:00Z")[-1].metrics.received, 1)

    def test_delayed_and_pending(self):
        row = self.details()[-1]
        m = row.metrics
        self.assertEqual((m.expected, m.received, m.on_time, m.backlog), (2, 1, 0, 1))
        self.assertEqual((m.completeness, m.timeliness, m.on_time_coverage), (.5, 0, 0))
        self.assertEqual(m.mean_delay_hours, 1)
        self.assertEqual(row.reports[0].submission_delay_hours, .75)
        self.assertAlmostEqual(m.max_overdue_hours, 4.5, places=3)
        self.assertEqual(row.reports[1].status, "pending")
        self.assertEqual(row.facilities["F03"].reliability, 0)
        self.assertNotIn("F01", row.facilities)
        self.assertEqual(set(m.affected), {"F02", "F03"})

    def test_operational_facility_dates(self):
        path = self.root / "facilities.csv"
        path.write_text("facility_id,district_id,operational_from,operational_to\n"
                        "F01,DEMO-D01,2023-09-18,\nF02,DEMO-D02,,2023-09-16\n"
                        "F03,DEMO-D02,2023-09-18,\n")
        rows = self.details()
        self.assertTrue(all(r.metrics.expected == 0 and r.blind_spot is None for r in rows))

    def test_duplicate_retries_and_conflicting_revisions(self):
        original = self.details()
        for name in ("schedule", "revisions"):
            path = self.root / (name + ".csv")
            lines = path.read_text().splitlines()
            path.write_text("\n".join(lines + [lines[1], lines[2]]) + "\n")
        self.assertEqual(self.details(), original)
        with path.open("a") as f:
            f.write(lines[2].replace("accepted,false", "accepted,true") + "\n")
        with self.assertRaises(DataError):
            self.details()

    def test_revision_cutoff_event_date_and_repeated_reads(self):
        earlier = self.details()[2]
        self.assertEqual(earlier.reports[0].revision, 1)
        rows = self.details("2023-09-18T10:00:00Z")
        later = rows[2]
        self.assertEqual(later.reports[0].revision, 2)
        self.assertEqual(later.metrics.received, 1)
        self.assertEqual(later.reports[0].event_date, date(2023, 9, 17))
        self.assertEqual(later.reports[0].accepted_at.day, 18)
        self.assertEqual(signals(rows[-2])["late_prior_releases"], 1)
        self.assertEqual(self.details()[2], earlier)

    def test_future_edit_does_not_leak(self):
        a = self.details()
        path = self.root / "revisions.csv"
        path.write_text(path.read_text().replace("2023-09-18T10:00:00Z,accepted,false",
                                                 "2023-09-19T09:00:00Z,accepted,true"))
        self.assertEqual(self.details(), a)

    def test_wrong_run_and_conflicting_snapshot(self):
        pipe = FeaturePipeline(self.path)
        req = snapshot(pipe)
        engine = Echo(pipeline=pipe)
        for patch in ({"simulation_run_id": "other"}, {"data_mode": "simulation"}, {"reporting": ()}):
            with self.assertRaises(DataError):
                engine.analyze(req.model_copy(update=patch))
        self.assertEqual(engine(req.model_copy(update={"reporting": ()}), {}).status.status, "unavailable")
        path = self.root / "schedule.csv"
        path.write_text(path.read_text().replace("F02", "F01"))
        with self.assertRaises(DataError):
            FeaturePipeline(self.path)

    def test_no_ledger_does_not_invent_field_or_facility_scores(self):
        request = snapshot(FeaturePipeline(self.path))
        results, details = Echo().analyze(request)
        row = details[-1]
        self.assertEqual(row.facilities, {})
        self.assertIsNone(row.metrics.field_completeness)
        self.assertIsNone(row.metrics.mean_delay_hours)
        self.assertEqual(results[-1].completeness, .5)
        self.assertEqual(set(results[-1].model_dump()), {
            "district_id", "date", "history", "expected_reports", "received_reports",
            "blind_spot", "affected_facility_ids", "timeliness", "completeness",
        })

    def test_field_mask_validation(self):
        path = self.root / "revisions.csv"
        lines = path.read_text().splitlines()
        path.write_text("\n".join(x + (",field_completeness" if i == 0 else ",0.5")
                                  for i, x in enumerate(lines)))
        row = self.details()[2]
        self.assertEqual(row.metrics.field_completeness, .5)
        self.assertTrue(row.blind_spot)
        path.write_text(path.read_text().replace(",0.5", ",1.1"))
        with self.assertRaises(DataError):
            self.details()

    def test_district_wide_failure_and_rejection(self):
        path = self.root / "revisions.csv"
        path.write_text(path.read_text().replace("2023-09-17T13:00:00Z,accepted", ",rejected"))
        row = self.details()[-1]
        self.assertEqual(row.metrics.backlog, 2)
        self.assertEqual(row.metrics.received, 0)
        self.assertEqual(row.metrics.reliability, 0)
        self.assertEqual(row.severity, "critical")
        self.assertTrue(row.blind_spot)
        self.assertEqual(row.reports[0].status, "rejected")
        self.assertEqual(set(row.metrics.affected), {"F02", "F03"})


class EchoIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        manifest = extend(root / "fixture")
        cls.pipe = FeaturePipeline(manifest)
        cls.settings = Settings.load().model_copy(update={
            "echo_manifest": manifest, "allow_mock": True, "artifact_root": root / "artifacts",
            "pulse_version": "paired",
        })
        features = root / "normal.parquet"
        write_parquet(batch_rows([manifest], daily_cutoffs(START, END)), features)
        train(features, START, END, "paired", "fixture-only", settings=cls.settings)
        cls.with_echo = pulse_registry(cls.settings)
        cls.without = pulse_registry(cls.settings, include_echo=False)
        cls.requests = [snapshot(cls.pipe, f"{END + i*DAY}T18:29:59Z") for i in range(1, 8)]
        cls.results = [cls.with_echo.infer(req) for req in cls.requests]
        cls.details = Echo(pipeline=cls.pipe).analyze(cls.requests[3])[1]

    def test_normal_integration_and_no_circular_dependence(self):
        r = self.results[0]
        self.assertEqual(r.engine_statuses["echo"].status, "ok")
        self.assertEqual(r.engine_statuses["pulse"].status, "ok")
        self.assertTrue(all(not row.blind_spot for row in r.echo))
        self.assertEqual(self.without.infer(self.requests[0]).engine_statuses["pulse"].reason,
                         "ECHO_UNAVAILABLE")
        self.assertEqual(r.echo, Echo(pipeline=self.pipe).analyze(self.requests[0])[0])

    def test_pinned_ledger_mismatch_fails_closed(self):
        result = self.with_echo.infer(self.requests[3].model_copy(update={"reporting": ()}))
        for name in ("echo", "pulse"):
            self.assertEqual(result.engine_statuses[name].reason, "LEDGER_MISMATCH")
            self.assertEqual(getattr(result, name), ())

    def test_corroborated_spike_despite_missing_reports(self):
        result = self.results[3]
        self.assertTrue(result.echo[0].blind_spot)
        self.assertEqual(result.echo[0].completeness, .5)
        self.assertTrue(result.pulse[0].candidate)
        self.assertEqual(signals(result.pulse[0])["quality"], "CORROBORATED_LOW_COVERAGE")
        self.assertEqual(signals(result.pulse[0])["reported_cases"], 42)
        self.assertFalse(self.without.infer(self.requests[3]).pulse[0].candidate)
        self.assertEqual(result.engine_statuses["pulse"].reason, "UNSCORED_DISTRICT")

    def test_partial_fields_and_prior_history(self):
        a, b = self.details[-2:]
        self.assertEqual(a.prior_completeness, 1)
        self.assertIn("HISTORICAL_DROP", signals(a)["reasons"])
        self.assertEqual(a.facilities["F04"].backlog, 1)
        self.assertEqual(b.reports[0].status, "partial")
        self.assertEqual(b.metrics.field_rates, {"positive_tests": 0, "valid_tests": 1})
        self.assertEqual(b.metrics.field_completeness, .5)
        self.assertEqual(b.metrics.mean_delay_hours, 2)
        self.assertTrue(signals(b)["nearby_burden"])
        self.assertEqual(b.metrics.completeness, 1)
        self.assertEqual(len(self.results[3].echo[0].history), 28)

    def test_lifecycle_and_dedup(self):
        _, rows = Echo(pipeline=self.pipe).analyze(self.requests[5])
        self.assertEqual([r.lifecycle for r in rows[-6::2]], ["opened", "recovering", "resolved"])
        self.assertEqual(len(list(unique_notifications(rows + rows))), 2)
        state = Episode()
        self.assertEqual([state.step(END + i*DAY, b, rank, 2)
                          for i, (b, rank) in enumerate([(True, 1), (True, 3), (True, 3),
                                                      (None, 0), (False, 0), (False, 0)])],
                         ["opened", "escalated", "continuing", "paused", "recovering", "resolved"])

    def test_backlog_spike_and_context_independence(self):
        data = self.requests[3].model_dump(mode="json")
        report = next(r for r in data["reporting"] if r["district_id"] == "DEMO-D01"
                      and r["date"] == "2023-02-15")
        report["on_time_reports"] = 0
        req = InferenceRequest(**data)
        a = Echo().analyze(req)[1][-2]
        self.assertTrue(a.backlog_spike)
        self.assertFalse(a.corroborated)
        registry = pulse_registry(self.settings.model_copy(update={"echo_manifest": None}))
        result = registry.infer(req)
        self.assertTrue(signals(result.pulse[0])["echo_backlog_spike"])
        self.assertFalse(result.pulse[0].candidate)
        self.assertIsNone(result.pulse[0].anomaly_score)
        f = next(r.features for r in req.observations if r.key == ("DEMO-D01", req.origin))
        p = Policy.load()
        good = measure(p, 10, 10, 10)
        self.assertFalse(assess(p, good, 1, f, 0)[0])
        self.assertEqual(good.reliability, 1)

    def test_evaluation_separate_truth(self):
        truth = {("run_demo", "DEMO-D01", END + i*DAY): "gap" if i in (3, 4) else None
                 for i in range(1, 8)}
        metrics = blind_spots(truth, self.results)
        self.assertEqual(metrics["mean_delay_days"], 1)
        self.assertEqual(metrics["precision"], 1)
        self.assertEqual(metrics["recall"], .5)
        self.assertAlmostEqual(metrics["f1"], 2/3)
        self.assertEqual(metrics["false_blind_spot_days"], 0)
        self.assertEqual(blind_spots(dict.fromkeys(truth), self.results)["false_blind_spot_days"], 1)
        disease = {k: "spike" if k[2] == END + 4*DAY else None for k in truth}
        paired = compare_pulse(disease, self.requests, self.with_echo, self.without)
        self.assertEqual(paired["with_echo"]["tp"], 1)
        self.assertEqual(paired["without_echo"]["tp"], 0)
        self.assertNotIn("gap", self.results[3].model_dump_json())

    def test_stress_and_reliability(self):
        p = Policy.load()
        rows = stress(p)
        self.assertEqual([r["completeness"] for r in rows[::2]], [.95, .8, .6, .4])
        scores = [r["reliability"] for r in rows[::2]]
        self.assertTrue(all(a > b for a, b in zip(scores, scores[1:])))
        for good, bad in zip(rows[::2], rows[1::2]):
            self.assertGreater(good["reliability"], bad["reliability"])
        metrics = reliability_by_condition([("all_missing", measure(p, 100, 0, 0)),
                                             ("no_due", measure(p, 0, 0, 0))])
        self.assertEqual(metrics["all_missing"]["mean_reliability"], 0)
        self.assertIsNone(metrics["no_due"]["mean_reliability"])
        with self.assertRaises(ValidationError):
            Policy(**(p.model_dump() | {"minimum_reliability": .2}))
