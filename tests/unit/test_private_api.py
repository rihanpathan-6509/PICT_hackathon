"""Exercise real loopback HTTP without requiring an additional test client."""
import json
import secrets
import socket
import threading
import time
import unittest
from http.client import HTTPConnection

import uvicorn
from pydantic import SecretStr

from ml.common.core import Settings
from ml.common.outputs import InferenceResult
from ml.inference.registry import Registry
from ml_service.app import create_app
from ml_service.sample import sample


class PrivateApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.token = secrets.token_hex(24)
        settings = Settings.load().model_copy(update={"token": SecretStr(cls.token), "allow_mock": True})
        # Exercise the original empty-registry 503 contract explicitly now that Echo is built in.
        cls.app = create_app(settings, Registry())
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        cls.port = sock.getsockname()[1]
        cls.addClassCleanup(sock.close)
        server = uvicorn.Server(uvicorn.Config(cls.app, log_level="error", ws="none", http="h11"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        def stop():
            server.should_exit = True
            thread.join(timeout=5)
        cls.addClassCleanup(stop)
        for _ in range(250):
            if server.started:
                return
            time.sleep(0.02)
        raise RuntimeError("loopback server did not start")

    def call(self, path, body=None, authorized=True):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            headers = {"Content-Type": "application/json"}
            if authorized:
                headers["X-Internal-Token"] = self.token
            raw = body if isinstance(body, str) or body is None else json.dumps(body)
            conn.request("GET" if body is None else "POST", "/internal/v1/" + path, raw, headers)
            res = conn.getresponse()
            response = res.read().decode()
            self.assertNotIn(self.token, response)
            return res.status, json.loads(response)
        finally:
            conn.close()

    def test_health_and_routes(self):
        self.assertEqual(set(self.app.openapi()["paths"]),
                         {"/internal/v1/" + n for n in ("infer", "health", "allocate", "simulate")})
        status, payload = self.call("health")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ready"])
        self.assertEqual(len(payload["engine_statuses"]), 6)

    def test_auth_precedes_parsing(self):
        for path in ["health", "infer", "allocate", "simulate"]:
            status, payload = self.call(path, None if path == "health" else "{", False)
            self.assertEqual(status, 401)
            self.assertIn("request_id", payload["meta"])

    def test_no_artifacts_no_predictions(self):
        for mode in ("mock", "simulation"):
            req = sample().model_dump(mode="json") | {"data_mode": mode}
            status, payload = self.call("infer", req)
            self.assertEqual(status, 503)
            self.assertEqual(payload["error"]["code"], "MODELS_UNAVAILABLE")
            result = InferenceResult.model_validate(payload["error"]["details"][0])
            self.assertEqual(result.inference_run_id, req["inference_run_id"])
            self.assertEqual("ILLUSTRATIVE_MOCK_DATA" in result.quality_flags, mode == "mock")
            self.assertTrue(all(s.status == "unavailable" for s in result.engine_statuses.values()))
            self.assertFalse(result.pulse or result.prism or result.horizon.case_forecasts)

    def test_schema_errors_redacted(self):
        self.assertEqual(self.call("infer", "{")[0], 400)
        data = sample().model_dump(mode="json")
        self.assertEqual(self.call("infer", data | {"feature_version": "unknown"})[0], 409)
        self.assertEqual(self.call("infer", data | {"horizon_days": 28})[0], 422)
        data["observations"][0]["features"]["hidden_label"] = "sensitive-value"
        status, error = self.call("infer", data)
        self.assertEqual(status, 422)
        self.assertNotIn("sensitive-value", str(error))

    def test_shield_is_unavailable(self):
        pin = {"simulation_run_id": "r", "inference_run_id": "i"}
        self.assertEqual(self.call("simulate", pin | dict(district_id="D", horizon_days=14,
                                                          assumptions={}))[0], 503)
        self.assertEqual(self.call("allocate", pin | dict(resource_type="stock", available_units=10,
                                                          minimum_reserve=1))[0], 503)
        self.assertEqual(self.call("allocate", {})[0], 422)
