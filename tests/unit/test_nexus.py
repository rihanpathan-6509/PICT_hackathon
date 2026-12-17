import json
import secrets
import socket
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path

import networkx as nx
import uvicorn
from pydantic import SecretStr

from ml.common.core import Settings
from ml.common.outputs import InferenceResult
from ml.engines.nexus.detector import Nexus, observed_rate
from ml.engines.nexus.graph import Borders
from ml.engines.nexus.tracking import DAY, Policy, Tracker
from ml.engines.pulse.detector import DailySignal
from ml.evaluation.nexus import Snapshot, compare, evaluate
from ml.inference.pulse import pulse_registry
from ml.inference.nexus import replay
from ml.inference.registry import Outcome, unavailable
from ml.training.pulse import train
from ml_service.app import create_app
from pipelines.feature_engineering.batch import batch_rows, daily_cutoffs, write_parquet
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.nexus_smoke import build
from tests.fixtures.pulse_smoke import START, END
from tests.unit.test_nexus_geography import compile_demo


def tracker(window=1, run="demo", minimum=1):
    policy = Policy.load().model_copy(update={"window_days": window, "min_members": minimum})
    return Tracker(nx.path_graph("ABCDE"), run, policy)


def signals(i, active, missing=""):
    return [DailySignal(d, END+i*DAY, .86 if d in active else .1,
                        "high" if d in active else "none", d in active)
            for d in "ABCDE" if d not in missing]


class LineageTests(unittest.TestCase):
    def test_formation_expansion_merge_split_resolution(self):
        engine = tracker()
        first, other = engine.step(END, signals(0, "AE"))
        left, right = engine.step(END+DAY, signals(1, "ABDE"))
        self.assertEqual((first.key, other.key), (left.key, right.key))
        merged, = engine.step(END+2*DAY, signals(2, "ABCDE"))
        self.assertIn(merged.key, (first.key, other.key))
        parts = engine.step(END+3*DAY, signals(3, "ABDE"))
        self.assertEqual(len({p.key for p in parts}), 2)
        self.assertEqual(parts[0].key, merged.key)
        self.assertEqual(parts[0].start, END)
        self.assertEqual(parts[1].start, END+3*DAY)
        self.assertFalse(engine.step(END+4*DAY, signals(4, "")))
        self.assertFalse(engine.episodes)
        events = {e["event"]: e for e in engine.events}
        self.assertTrue({"formed","expanded","split","merged","absorbed","resolved"} <= events.keys())
        self.assertEqual(set(events["merged"]["related_ids"]), {first.key, other.key})
        self.assertEqual(len(events["split"]["related_ids"]), 2)

    def test_missing_pauses_then_resumes(self):
        engine = tracker(2)
        original, = engine.step(END, signals(0, "A"))
        self.assertTrue(engine.step(END+DAY, signals(1, "", "A")))
        self.assertFalse(engine.step(END+2*DAY, signals(2, "", "A")))
        self.assertEqual(engine.events[-1]["event"], "paused")
        recovered, = engine.step(END+3*DAY, signals(3, "A"))
        self.assertEqual(original.key, recovered.key)
        self.assertEqual(engine.events[-1]["event"], "resumed")

    def test_dedup_order_and_run_isolation(self):
        batch = signals(0, "ACE")
        result = tracker().step(END, batch + batch)
        self.assertEqual(len(result), 3)
        self.assertEqual(result, tracker().step(END, reversed(batch)))
        self.assertNotEqual(result, tracker(run="other").step(END, batch))
        self.assertFalse(tracker(minimum=2).step(END, batch))
        with self.assertRaises(ValueError):
            tracker().step(END, batch + signals(0, "B"))

    def test_no_future_or_time_reversal(self):
        engine = tracker()
        with self.assertRaises(ValueError):
            engine.step(END, signals(1, "A"))
        engine.step(END, [])
        with self.assertRaises(ValueError):
            engine.step(END, signals(0, "B"))

    def test_thresholds(self):
        p = Policy.load()
        self.assertEqual([p.severity(n, .55) for n in (1,2,4)], ["watch","high","critical"])
        self.assertEqual(p.severity(1, .9), "critical")
        with self.assertRaises(ValueError):
            Policy(**{**p.model_dump(), "window_days": 0})

    def test_long_running_identity(self):
        engine = tracker()
        first, = engine.step(END, signals(0, "A"))
        for i in range(1, 400):
            current, = engine.step(END+i*DAY, signals(i, "A"))
        self.assertEqual(current.key, first.key)
        self.assertEqual(current.start, END)


class IntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        compile_demo(root)
        manifest = build(root / "demo")
        cls.settings = Settings.load().model_copy(update={
            "artifact_root": root / "artifacts", "pulse_version": "smoke-v1", "echo_manifest": manifest,
            "nexus_graph": root / "graph.json", "allow_mock": True, "token": SecretStr(secrets.token_hex(16)),
        })
        features = root / "normal.parquet"
        write_parquet(batch_rows([manifest], daily_cutoffs(START, END)), features)
        train(features, START, END, "smoke-v1", "mock-normal", settings=cls.settings)
        pipe = FeaturePipeline(manifest)
        cls.registry = pulse_registry(cls.settings)
        cls.requests, cls.outputs, cls.results = {}, {}, {}
        for i in (3,4,5,6):
            request = pipe.request(pipe.snapshot(f"{END+i*DAY}T18:29:59Z", f"inf_{i}"), "mock-v1")
            cls.requests[i] = request
            cls.results[i], cls.outputs[i] = cls.registry.infer_with_context(request)
        cls.graph = Borders.load(cls.settings.nexus_graph)

    def test_watch_expands_to_member(self):
        self.assertFalse(self.results[3].nexus)
        a, = self.results[4].nexus
        b, = self.results[5].nexus
        self.assertEqual(a.district_ids, ("DEMO-D01",))
        self.assertEqual(a.watch_district_ids, ("DEMO-D02",))
        self.assertFalse(b.watch_district_ids)
        self.assertEqual((a.cluster_id, a.start_date), (b.cluster_id, b.start_date))
        self.assertEqual(len(b.district_ids), 2)
        doc, = self.outputs[4]["nexus"].context
        self.assertEqual(doc["type"], "FeatureCollection")
        self.assertEqual(doc["metadata"]["provenance"], "temporary")
        watch = doc["features"][1]["properties"]
        self.assertEqual((watch["role"], watch["watch_priority"]), ("watch", "increased"))
        self.assertEqual(watch["neighbor_mean_cases_per_100k"], 42)
        self.assertTrue(watch["shared_border_m"]["DEMO-D01"] > 0)
        self.assertEqual(self.outputs[5]["nexus"].context[0]["features"][1]["properties"]["cases_per_100k"], 35)

    def test_missing_inside_cluster(self):
        result = self.outputs[6]["nexus"]
        self.assertEqual(result.status.status, "partial")
        self.assertEqual(len(result.data[0].district_ids), 2)
        doc = json.loads(json.dumps(result.context[0], allow_nan=False))
        a = doc["features"][0]["properties"]
        self.assertTrue(a["blind_spot"])
        self.assertTrue(a["uncertain"])
        self.assertIsNone(a["cases_per_100k"])
        self.assertFalse(a["scored_today"])
        self.assertEqual(a["last_candidate"], "2023-02-16")
        self.assertEqual(a["echo_reliability"], 0)
        self.assertIn("quality", a["pulse_today"])

    def test_frozen_daily_stream(self):
        inputs = [self.requests[i] for i in range(3,7)]
        outputs = list(replay(self.settings, inputs))
        self.assertEqual(outputs, list(replay(self.settings, inputs)))
        self.assertEqual(outputs[1][0].nexus[0].cluster_id, outputs[-1][0].nexus[0].cluster_id)
        self.assertEqual([e["event"] for e in outputs[1][1]["events"]], ["formed"])
        self.assertEqual([e["event"] for e in outputs[2][1]["events"]], ["expanded"])
        with self.assertRaisesRegex(ValueError, "REPLAY_DISCONTINUITY"):
            list(replay(self.settings, [inputs[1], inputs[3]]))

    def test_missing_geometry_and_disconnected(self):
        shapes = {**self.graph.shapes, "DEMO-D02": None}
        borders = self.graph.model_copy(update={"shapes": shapes, "borders": ()})
        request = self.requests[5].model_copy(update={"adjacency": ()})
        result = Nexus(borders)(request, self.outputs[5])
        self.assertEqual(result.status.reason, "MISSING_GEOGRAPHY")
        self.assertIsNone(result.context[0]["features"][1]["geometry"])
        self.assertEqual(len(result.data), 2)
        self.assertFalse(any(c.watch_district_ids for c in result.data))
        self.assertEqual(Nexus(borders)(self.requests[5], self.outputs[5]).status.reason, "ADJACENCY_MISMATCH")

    def test_backwards_replay_and_duplicate_alert(self):
        self.registry.infer(self.requests[6])
        self.assertEqual(self.registry.infer(self.requests[3]), self.results[3])
        old = self.outputs[4]
        p = old["pulse"]
        dup = Outcome(p.data*2, p.status, p.context)
        self.assertEqual(Nexus(self.graph)(self.requests[4], {**old, "pulse": dup}), old["nexus"])
        future = Outcome(p.data, p.status, self.outputs[5]["pulse"].data)
        result = Nexus(self.graph)(self.requests[4], {**old, "pulse": future})
        self.assertEqual(result.status.reason, "SIGNAL_OUTSIDE_SNAPSHOT")

    def test_run_mode_and_unavailable_pulse(self):
        for update in ({"simulation_run_id":"other"}, {"data_mode":"simulation"}):
            result = self.registry.infer(self.requests[4].model_copy(update=update))
            self.assertEqual(result.engine_statuses["nexus"].status, "unavailable")
            self.assertFalse(result.nexus)
        outcome = Nexus(self.graph)(self.requests[4], {
            "pulse": unavailable("pulse","NOT_REGISTERED"), "echo": self.outputs[4]["echo"]})
        self.assertEqual(outcome.status.reason, "PULSE_UNAVAILABLE")

    def test_bad_spatial_file_isolated(self):
        settings = self.settings.model_copy(update={"nexus_graph": self.settings.echo_manifest})
        result = pulse_registry(settings).infer(self.requests[4])
        self.assertEqual(result.engine_statuses["nexus"].reason, "INVALID_SPATIAL_CONFIG")
        self.assertEqual(result.pulse, self.results[4].pulse)

    def test_zero_and_unknown_burden(self):
        f = self.requests[4].observations[-1].features
        self.assertEqual(observed_rate(f.model_copy(update={"case_count_input":0,"cases_per_100k":0})), 0)
        self.assertIsNone(observed_rate(f.model_copy(update={"population":None})))
        self.assertIsNone(observed_rate(f.model_copy(update={"cases_missing":1})))

    def test_frozen_evaluation_join(self):
        r = self.requests[6]
        truth = {(r.simulation_run_id, r.origin): {"e1": frozenset(["DEMO-D01","DEMO-D02"])}}
        sample = Snapshot.join(r, self.results[6], truth)
        self.assertEqual(sample.completeness, .5)
        comparison = compare([sample])
        self.assertEqual(comparison["nexus"]["spatial_iou"], 1)
        self.assertEqual(comparison["district_only"]["spatial_iou"], .5)
        self.assertIn("incomplete", comparison["by_reporting"])
        with self.assertRaises(ValueError):
            Snapshot.join(r, self.results[5], truth)

    def test_actual_v1_route(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            server = uvicorn.Server(uvicorn.Config(create_app(self.settings), log_level="error",
                                                    ws="none", http="h11"))
            thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
            thread.start()
            conn = HTTPConnection("127.0.0.1", sock.getsockname()[1], timeout=10)
            try:
                for _ in range(250):
                    if server.started:
                        break
                    time.sleep(.02)
                headers = {"Content-Type":"application/json",
                           "X-Internal-Token":self.settings.token.get_secret_value()}
                conn.request("POST", "/internal/v1/infer", self.requests[5].model_dump_json(), headers)
                response = conn.getresponse()
                self.assertEqual(response.status, 200)
                body = InferenceResult.model_validate_json(response.read())
                self.assertEqual(body, self.results[5])
                self.assertEqual(body.engine_statuses["nexus"].status, "ok")
                self.assertTrue(body.nexus)
            finally:
                conn.close()
                server.should_exit = True
                thread.join(5)


class EvaluationTests(unittest.TestCase):
    def test_errors_delay_and_accuracy(self):
        ab, cd = frozenset("AB"), frozenset("CD")
        rows = [Snapshot("run", END, ab|cd, {"a": ab}, (), ab, 1),
                Snapshot("run", END+DAY, ab|cd, {"a":ab, "b":cd}, (ab|cd,), ab, .6),
                Snapshot("run", END+2*DAY, ab|cd, {"a":ab}, (frozenset("A"),frozenset("B")), ab, None)]
        metrics = evaluate(rows, .4)
        self.assertEqual((metrics["fragmentation_errors"],metrics["merging_errors"]), (1,1))
        self.assertEqual(metrics["cluster_precision"], 2/3)
        self.assertEqual(metrics["cluster_recall"], .5)
        self.assertEqual(metrics["membership_accuracy"], 10/12)
        self.assertEqual(metrics["spatial_iou"], 6/8)
        self.assertEqual(evaluate(rows[:1]+rows[2:])["mean_delay_days"], 2)
        with self.assertRaises(ValueError):
            evaluate(rows*2)

    def test_empty_denominators(self):
        metrics = evaluate([])
        self.assertIsNone(metrics["cluster_recall"])
        self.assertIsNone(metrics["cluster_precision"])
        self.assertIsNone(metrics["mean_delay_days"])
