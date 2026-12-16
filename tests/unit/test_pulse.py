import json
import secrets
import socket
import tempfile
import threading
import time
import unittest
from datetime import date
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import uvicorn
from pydantic import SecretStr, ValidationError
from sklearn.ensemble import IsolationForest

from ml.baselines.pulse import fixed, rolling
from ml.common.artifacts import ArtifactStore
from ml.common.core import Settings, DataError
from ml.common.inputs import InferenceRequest
from ml.common.outputs import InferenceResult
from ml.engines.pulse.detector import Episode, ewma, normalize, unique_notifications
from ml.engines.pulse.model import Policy
from ml.evaluation.pulse import evaluate, compare, lead_time
from ml.inference.pulse import pulse_registry
from ml.training.pulse import train
from ml_service.app import create_app
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.pulse_smoke import START, END, DAY, fixture


def evidence(row):
    return {e.metric: e.value for e in row.evidence}


def request(pipe, offset, history_days=366):
    snap = pipe.snapshot(f"{END + offset * DAY}T18:29:59Z", f"inf_{offset}")
    return pipe.request(snap, "mock-v1", history_days=history_days)


class PulseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.manifest = fixture(cls.root / "fixture")
        cls.settings = Settings.load().model_copy(update={
            "artifact_root": cls.root / "artifacts", "pulse_version": "smoke-v1",
            "allow_mock": True, "token": SecretStr(secrets.token_hex(16)),
        })
        cls.features = cls.root / "normal.parquet"
        write_parquet(batch_rows([cls.manifest], daily_cutoffs(START, END)), cls.features)
        train(cls.features, START, END, "smoke-v1", "mock-normal", settings=cls.settings)
        cls.registry = pulse_registry(cls.settings)
        pipe = FeaturePipeline(cls.manifest)
        cls.requests = [request(pipe, i) for i in range(8)]
        cls.results = [cls.registry.infer(r) for r in cls.requests]

    def scenario(self, counts):
        path = fixture(self.root / self._testMethodName, counts)
        return self.registry.infer(request(FeaturePipeline(path), len(counts)))

    def test_spike_normal_persistence_and_resolution(self):
        days = [r.pulse[0] for r in self.results[1:]]
        self.assertEqual([evidence(a)["lifecycle"] for a in days],
                         ["quiet", "quiet", "quiet", "opened", "continuing", "cooling", "resolved"])
        self.assertEqual([a.candidate for a in days], [False] * 3 + [True, True, False, False])
        self.assertEqual(sum(evidence(a)["notify"] for a in days), 1)
        self.assertEqual(days[3].level, "critical")
        self.assertEqual(self.results[4].engine_statuses["pulse"].status, "ok")
        without_echo = pulse_registry(self.settings, include_echo=False).infer(self.requests[4])
        self.assertEqual(without_echo.engine_statuses["pulse"].reason, "ECHO_UNAVAILABLE")
        self.assertFalse(self.results[4].pulse[1].candidate)
        self.assertEqual(evidence(days[3])["episode_start"], evidence(days[4])["episode_start"])
        self.assertEqual(len({a.key for a in self.results[4].pulse}), 2)

    def test_score_components_and_evidence(self):
        result = self.results[4]
        alert = result.pulse[0]
        ev = evidence(alert)
        self.assertAlmostEqual(alert.anomaly_score, .7 * ev["ewma_score"] + .3 * ev["forest_score"])
        self.assertGreater(ev["ewma_z"], 5)
        self.assertTrue(ev["fixed_baseline"] and ev["rolling_baseline"])
        self.assertTrue(all(e.observed_at == result.as_of_timestamp and e.engine == "pulse"
                            for e in alert.evidence))
        self.assertNotIn("probability", alert.model_dump_json())
        self.assertNotIn("outbreak_label", alert.model_dump_json())

    def test_notice_dedup_across_snapshots_and_escalation(self):
        pipe = FeaturePipeline(fixture(self.root / "notices", [16, 18, 20, 40, 8, 8, 72]))
        results = []
        for i in range(1, 8):
            req = request(pipe, i)
            results.append(self.registry.infer(req))
            results.append(self.registry.infer(req.model_copy(update={"inference_run_id": f"copy_{i}"})))
        notifications = list(unique_notifications(results))
        self.assertEqual([evidence(a)["lifecycle"] for _, a in notifications],
                         ["opened", "escalated", "opened"])
        self.assertEqual(len(set(k for k, _ in notifications)), 3)

    def test_gradual_outbreak(self):
        alert = self.scenario([9, 11, 13, 17, 21, 25]).pulse[0]
        self.assertTrue(alert.candidate)
        self.assertGreaterEqual(evidence(alert)["consecutive_days"], 2)

    def test_smooth_seasonal_ramp(self):
        alert = self.scenario([8, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14]).pulse[0]
        self.assertEqual(evidence(alert)["lifecycle"], "quiet")
        self.assertLess(evidence(alert)["ewma_z"], 1.5)

    def test_missing_and_zero(self):
        result = self.scenario([0, None])
        row = result.pulse[0]
        self.assertIsNone(row.anomaly_score)
        self.assertIsNone(evidence(row)["fixed_baseline"])
        self.assertEqual(evidence(row)["quality"], "MISSING_CASES")
        self.assertEqual(result.engine_statuses["pulse"].status, "partial")

    def test_explicit_zero(self):
        row = self.scenario([0]).pulse[0]
        self.assertEqual(evidence(row)["reported_cases"], 0)
        self.assertIsNotNone(row.anomaly_score)
        self.assertFalse(row.candidate)

    def test_insufficient_history(self):
        req = request(FeaturePipeline(self.manifest), 4, history_days=4)
        row = self.registry.infer(req).pulse[0]
        self.assertIsNone(row.anomaly_score)
        self.assertEqual(evidence(row)["quality"], "INSUFFICIENT_HISTORY")

    def test_backlog_delayed_partial_and_missing_lab(self):
        for group, change, expected in (
            ("reporting", {"on_time_reports": 0}, "LATE_REPORTS"),
            ("reporting", {"expected_reports": 5, "received_reports": 4,
                           "on_time_reports": 4, "backlog": 1}, "BACKLOG"),
            ("observations", {"reporting_completeness": .3}, "LOW_COVERAGE"),
            ("observations", {"positivity_input": None, "lab_missing": 1}, "MISSING_FOREST_INPUT"),
        ):
            with self.subTest(expected=expected):
                data = self.requests[4].model_dump(mode="json")
                item = next(r for r in data[group] if r["district_id"] == "DEMO-D01"
                            and r["date"] == "2023-02-15")
                (item if group == "reporting" else item["features"]).update(change)
                row = self.registry.infer(InferenceRequest(**data)).pulse[0]
                self.assertFalse(row.candidate)
                self.assertIsNone(row.anomaly_score)
                self.assertEqual(evidence(row)["quality"], expected)

    def test_delayed_acceptance_as_of(self):
        path = fixture(self.root / "late", [42])
        for name in ("surveillance", "lab", "revisions"):
            source = path.parent / f"{name}.csv"
            source.write_text(source.read_text().replace("2023-02-12T12:00:00Z", "2023-02-12T17:00:00Z"))
        pipe = FeaturePipeline(path)
        before = pipe.request(pipe.snapshot("2023-02-12T16:00:00Z", "early"), "s1")
        after = request(pipe, 1)
        self.assertEqual(evidence(self.registry.infer(before).pulse[0])["quality"], "MISSING_CASES")
        self.assertEqual(evidence(self.registry.infer(after).pulse[0])["quality"], "LATE_REPORTS")

    def test_prior_only_and_no_future_leakage(self):
        path = fixture(self.root / "parallel", [8, 9, 8, 7, 90])
        other = self.registry.infer(request(FeaturePipeline(path), 4))
        self.assertEqual(evidence(other.pulse[0])["ewma_prior"],
                         evidence(self.results[4].pulse[0])["ewma_prior"])
        self.assertEqual(other.pulse[1], self.results[4].pulse[1])
        self.assertEqual(self.registry.infer(request(FeaturePipeline(path), 3)), self.results[3])
        self.assertEqual(self.results[0].engine_statuses["pulse"].reason, "TRAINING_OVERLAP")
        invalid = self.requests[4].model_dump()
        invalid["observations"][0]["date"] = date(2023, 2, 16)
        with self.assertRaises(ValidationError):
            InferenceRequest(**invalid)

    def test_run_mode_and_district_isolation(self):
        for field, value in (("simulation_run_id", "other"), ("data_mode", "simulation")):
            result = self.registry.infer(self.requests[4].model_copy(update={field: value}))
            self.assertEqual(result.engine_statuses["pulse"].status, "unavailable")
            self.assertEqual(result.pulse, ())
        self.assertNotEqual(evidence(self.results[4].pulse[0])["ewma_prior"],
                            evidence(self.results[4].pulse[1])["ewma_prior"])

    def test_forest_serialization_repeatability_and_no_retraining(self):
        model, meta = ArtifactStore(self.settings.artifact_root).load(
            "pulse", "smoke-v1", self.settings.feature_version)
        self.assertEqual(model.samples, {"DEMO-D01": 42, "DEMO-D02": 42})
        self.assertIsInstance(model.forests["DEMO-D01"], IsolationForest)
        self.assertEqual(meta.training_manifest_ref, "mock-normal")
        with patch.object(IsolationForest, "fit", side_effect=AssertionError("online training")):
            loaded = pulse_registry(self.settings)
            self.assertEqual(loaded.infer(self.requests[4]), self.results[4])
            self.assertEqual(loaded.infer(self.requests[4]), self.results[4])
        train(self.features, START, END, "repeat", "mock-normal", settings=self.settings)
        repeat = pulse_registry(self.settings.model_copy(update={"pulse_version": "repeat"}))
        self.assertEqual(repeat.infer(self.requests[4]).pulse[0].anomaly_score,
                         self.results[4].pulse[0].anomaly_score)

    def test_invalid_training_window_and_missing_model(self):
        with self.assertRaises(DataError):
            train(self.features, START, START + DAY, "short", "mock-normal", settings=self.settings)
        empty = pulse_registry(self.settings.model_copy(update={"pulse_version": "absent"}))
        self.assertEqual(empty.health()["pulse"].reason, "ARTIFACT_UNAVAILABLE")
        self.assertEqual(empty.infer(self.requests[4]).pulse, ())

    def test_private_inference_over_http(self):
        app = create_app(self.settings)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            server = uvicorn.Server(uvicorn.Config(app, log_level="error", ws="none", http="h11"))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            conn = HTTPConnection("127.0.0.1", sock.getsockname()[1], timeout=10)
            try:
                for _ in range(250):
                    if server.started:
                        break
                    time.sleep(.02)
                headers = {"Content-Type": "application/json",
                           "X-Internal-Token": self.settings.token.get_secret_value()}
                conn.request("GET", "/internal/v1/health", headers=headers)
                health = json.loads(conn.getresponse().read())
                self.assertEqual(health["model_versions"]["pulse"], "smoke-v1")
                conn.request("POST", "/internal/v1/infer", self.requests[4].model_dump_json(), headers)
                response = conn.getresponse()
                self.assertEqual(response.status, 200)
                self.assertEqual(InferenceResult.model_validate_json(response.read()), self.results[4])
            finally:
                conn.close()
                server.should_exit = True
                thread.join(timeout=5)

    def test_comparison_and_duplicate_guard(self):
        truth = {("run_demo", "DEMO-D01", END + i * DAY): None for i in range(1, 8)}
        metrics = compare(truth, self.results[1:])
        self.assertEqual(metrics["pulse"]["fp"], 2)
        self.assertEqual(metrics["false_episode_starts"][0]["count"], 1)
        with self.assertRaises(ValueError):
            compare(truth, [self.results[4]] * 2)


class StatisticalTests(unittest.TestCase):
    def test_config_baselines_and_normalization(self):
        p = Policy.load()
        self.assertAlmostEqual(ewma([1, 3, 5], .5), 3.5)
        self.assertEqual([normalize(x, (1, 3)) for x in [0, 2, 6]], [0, .5, 1])
        self.assertTrue(fixed(20, p))
        self.assertIsNone(rolling(20, [], p))
        self.assertTrue(rolling(13, [10] * 14, p))
        self.assertFalse(rolling(12, [10] * 14, p))
        for change in ({"alpha": 0}, {"watch": .8}, {"ewma_bounds": [2, 2]}):
            with self.assertRaises(ValidationError):
                Policy(**(p.model_dump() | change))

    def test_gaps_escalation_and_pause(self):
        episode = Episode()
        def step(i, x):
            return episode.step(END + i * DAY, x, 3, Policy.load())[2]
        self.assertEqual([step(i, x) for i, x in enumerate([.5, None, .5, .5, .9, None, .1, .1])],
                         ["pending", "unscored", "pending", "opened", "escalated", "paused",
                          "cooling", "resolved"])

    def test_metrics_and_lead_time(self):
        keys = [("r", "d", START + i * DAY) for i in range(7)]
        truth = dict(zip(keys, [None, "a", "a", None, "b", None, None]))
        pred = dict(zip(keys, [False, True, True, True, False, False, None]))
        baseline = dict(zip(keys, [False, False, True, False, True, False, None]))
        m = evaluate(truth, pred)
        self.assertEqual((m["tp"], m["fp"], m["fn"], m["tn"], m["unscored"]), (2, 1, 1, 2, 1))
        for name in ("precision", "recall", "f1", "district_day_accuracy"):
            self.assertAlmostEqual(m[name], 2/3)
        self.assertAlmostEqual(m["false_positive_rate"], 1/3)
        self.assertEqual(m["outbreak_detection_rate"], .5)
        self.assertEqual(lead_time(truth, pred, baseline)["mean_days"], 1)
        self.assertEqual(lead_time(truth, baseline, pred)["mean_days"], -1)
        self.assertIsNone(lead_time(truth, pred, {})["mean_days"])
        self.assertIsNone(evaluate({}, {})["precision"])
