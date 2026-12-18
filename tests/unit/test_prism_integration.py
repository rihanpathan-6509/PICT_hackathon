"""End-to-end checks with temporary Pulse and Horizon artifacts."""
import secrets
import socket
import tempfile
import threading
import time
import unittest
from dataclasses import replace
from datetime import timedelta
from http.client import HTTPConnection
from pathlib import Path

import uvicorn
from pydantic import SecretStr

from ml.common.core import Settings
from ml.common.outputs import InferenceResult
from ml.engines.prism.scoring import CHANNELS
from ml.evaluation.prism import compare
from ml.inference.prism import timeline
from ml.inference.pulse import pulse_registry
from ml.inference.registry import unavailable
from ml.training.horizon import train
from ml.training.pulse import train as fit_pulse
from ml_service.app import create_app
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.horizon_smoke import A, B, START, END, DAY, TRAIN_END, VALID_END, ORIGIN, build
from tests.fixtures.pulse_smoke import END as NORMAL_END
from tests.unit.test_nexus_geography import compile_demo


class SnapshotFixture:
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        cls.manifest = build(root / "fixture")
        compile_demo(root)
        cls.settings = Settings.load().model_copy(update=dict(
            artifact_root=root/"models", pulse_version="p", horizon_version="h", allow_mock=True,
            nexus_graph=root/"graph.json", horizon_capacity=root/"capacity.json",
            echo_manifest=cls.manifest, token=SecretStr(secrets.token_hex(16)), prism_policy=None))
        path = root / "features.parquet"
        write_parquet(batch_rows([cls.manifest], daily_cutoffs(START, END)), path)
        fit_pulse(path, START, NORMAL_END, "p", "mock", settings=cls.settings)
        train(path, START, TRAIN_END, VALID_END, "h", "mock", settings=cls.settings)
        cls.registry = pulse_registry(cls.settings)
        cls.req = cls.request(ORIGIN)
        cls.result, cls.out = cls.registry.infer_with_context(cls.req)
        cls.engine = cls.registry.entries["prism"].predict

    @classmethod
    def request(cls, day):
        pipe = FeaturePipeline(cls.manifest)
        return pipe.request(pipe.snapshot(f"{day}T18:29:59.999999Z", f"inf_{day}"), "fixture", 14)

class PrismIntegration(SnapshotFixture, unittest.TestCase):
    def test_exact_row_and_evidence_contract(self):
        self.assertEqual(self.result.engine_statuses["prism"].status, "ok")
        self.assertEqual([r.district_id for r in self.result.prism], [A, B])
        for row in self.result.prism:
            values = {e.metric: e.value for e in row.evidence}
            self.assertEqual(len(values), len(row.evidence))
            self.assertEqual(values["evidence_coverage"], 1.)
            self.assertAlmostEqual(sum(values[c+"_contribution"] for c in CHANNELS), row.risk_index, places=5)
            self.assertTrue(all(e.observed_at == self.req.as_of_timestamp for e in row.evidence))
            self.assertEqual(values["last_received_at"], values["last_accepted_at"])
        self.assertEqual(self.result.model_versions["prism"], "prism-v1")
        self.assertFalse(self.result.shield)

    def test_isolation_forest_not_added_to_lab(self):
        original = self.out["pulse"]
        alerts = tuple(a.model_copy(update={"anomaly_score": 0.}) for a in original.data)
        outcome = self.engine(self.req, dict(self.out, pulse=replace(original, data=alerts)))
        self.assertEqual([a.risk_index for a in outcome.data], [a.risk_index for a in self.result.prism])

    def test_shortage_changes_priority_only(self):
        original = {r.district_id: r for r in self.result.prism}
        outcome = self.engine(self.req, dict(self.out, horizon=unavailable("horizon","NO_ARTIFACT")))
        self.assertEqual(outcome.status.status, "partial")
        self.assertEqual(original[B].investigation_priority, "urgent")
        second = {r.district_id: r for r in outcome.data}
        self.assertEqual(second[B].investigation_priority, "medium")
        for d in (A,B):
            self.assertEqual(second[d].risk_index, original[d].risk_index)

    def test_reliability_is_independent(self):
        echo = self.out["echo"]
        altered = tuple(r.model_copy(update={"metrics": r.metrics.model_copy(update={"reliability": 0.})})
                        for r in echo.context)
        out = self.engine(self.req, dict(self.out, echo=replace(echo, context=altered)))
        for changed, old in zip(out.data, self.result.prism, strict=True):
            self.assertEqual(changed.risk_index, old.risk_index)
            self.assertEqual(changed.reliability, 0.)
            self.assertIn("VERIFY_REPORTING", next(e.value for e in changed.evidence if e.metric=="review_actions"))

    def test_missing_case_pauses_risk_even_with_environment(self):
        for idx in (96,98):
            output = self.registry.infer(self.request(START+idx*DAY))
            rows = {r.district_id: r for r in output.prism}
            self.assertIsNone(rows[A].risk_index)
            self.assertIsNotNone(rows[B].risk_index)
            self.assertNotEqual(rows[A].investigation_priority, "low")
            self.assertEqual(output.engine_statuses["prism"].status, "partial")

    def test_no_pulse_no_substitute(self):
        outcome = self.engine(self.req, dict(self.out, pulse=unavailable("pulse","MISSING_ARTIFACT")))
        self.assertEqual((outcome.data, outcome.status.status), ((), "unavailable"))

    def test_mismatch_and_future_guard(self):
        wrong = self.req.model_copy(update={"simulation_run_id": "other"})
        self.assertFalse(self.registry.infer(wrong).prism)
        self.assertFalse(self.engine(wrong, self.out).data)
        prior = self.req.model_copy(update={"as_of_timestamp": self.req.as_of_timestamp-timedelta(seconds=1)})
        self.assertEqual(self.engine(prior, self.out).status.reason, "FUTURE_EVIDENCE")
        altered = self.req.model_copy(update={"inference_run_id": "other"})
        self.assertFalse(self.engine(altered, dict(self.out, nexus=unavailable("nexus","MISSING"))).data)

    def test_ambiguous_and_stale_alerts(self):
        pulse = self.out["pulse"]
        with self.assertRaises(ValueError):
            self.engine(self.req, dict(self.out, pulse=replace(pulse, data=pulse.data*2)))
        stale = tuple(a.model_copy(update={"date": ORIGIN-DAY}) for a in pulse.data)
        result = self.engine(self.req, dict(self.out, pulse=replace(pulse, data=stale)))
        self.assertTrue(all(r.risk_index is None for r in result.data))

    def test_missing_spatial_context_not_counted_as_zero(self):
        result = self.engine(self.req, dict(self.out, nexus=unavailable("nexus","MISSING")))
        for row in result.data:
            facts = {e.metric: e.value for e in row.evidence}
            self.assertEqual(facts["missing_channels"], "spatial")
            self.assertIsNone(facts["spatial_contribution"])
            self.assertAlmostEqual(facts["evidence_coverage"], .85)

    def test_versioned_custom_configuration(self):
        path = self.settings.artifact_root.parent / "policy.toml"
        path.write_text("version='bad'")
        config = self.settings.model_copy(update={"prism_policy": path})
        self.assertEqual(pulse_registry(config).health()["prism"].reason, "INVALID_PRISM_CONFIG")
        from ml.common.core import ROOT
        path.write_text((ROOT / "configs/models/prism.toml").read_text().replace("prism-v1","prism-test"))
        self.assertEqual(pulse_registry(config).infer(self.req).model_versions["prism"], "prism-test")

    def test_stable_replay_and_ambiguous_timeline(self):
        first = list(timeline([self.result]))
        self.assertEqual([r["review_rank"] for r in first], [1, 2])
        self.assertEqual(first, list(timeline([self.registry.infer(self.req)])))
        with self.assertRaises(ValueError):
            list(timeline([self.result]*2))
        with self.assertRaises(ValueError):
            list(timeline([self.result, self.result.model_copy(update={"simulation_run_id":"other"})]))

    def test_evaluation_separation_and_no_denominator(self):
        truth = {("run_demo",A,ORIGIN):"example", ("run_demo",B,ORIGIN):None, ("other",A,ORIGIN):"x"}
        metrics = compare(truth, [self.result], k=1)
        self.assertEqual(metrics["prism"]["unscored"], 1)
        self.assertEqual(metrics["prism"]["tp"], 1)
        self.assertEqual(metrics["review_queue"]["precision_at_k"], 1.)
        self.assertEqual(metrics["review_queue"]["recall_at_k"], .5)
        self.assertIsNone(compare({}, [self.result])["prism"]["recall"])
        with self.assertRaises(ValueError):
            compare(truth, [self.result, self.result])
        with self.assertRaises(ValueError):
            compare(truth, [self.result], k=0)

    def test_private_http_and_token(self):
        app = create_app(self.settings, self.registry)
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
                for authenticated in [False, True]:
                    client = HTTPConnection("127.0.0.1", sock.getsockname()[1], timeout=25)
                    try:
                        headers = {"Content-Type": "application/json"}
                        if authenticated:
                            headers["X-Internal-Token"] = self.settings.token.get_secret_value()
                        client.request("POST","/internal/v1/infer", self.req.model_dump_json(), headers)
                        response = client.getresponse()
                        self.assertEqual(response.status, 200 if authenticated else 401)
                        if authenticated:
                            result = InferenceResult.model_validate_json(response.read())
                            self.assertEqual(result.prism, self.result.prism)
                    finally:
                        client.close()
            finally:
                server.should_exit = True
                thread.join(timeout=5)
