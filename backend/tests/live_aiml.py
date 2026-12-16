"""Run from an AIML checkout with the owner's test dependencies and LFS fixture."""
import os
import csv
import json
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time

import uvicorn

sys.path.insert(0, str(Path.cwd()))
from ml_service.app import create_app
from tests.unit.test_nexus import IntegrationTests as Fixture


def table(name):
    with (Fixture.settings.echo_manifest.parent / f"{name}.csv").open(newline="") as stream:
        return list(csv.DictReader(stream))


def main():
    if not os.environ.get("TEST_MONGODB_URI"):
        raise RuntimeError("Set TEST_MONGODB_URI to a disposable replica set")
    try:
        Fixture.setUpClass()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            server = uvicorn.Server(uvicorn.Config(create_app(Fixture.settings), log_level="warning"))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            try:
                for _ in range(200):
                    if server.started:
                        break
                    time.sleep(.05)
                else:
                    raise RuntimeError("FastAPI startup failed")
                env = dict(os.environ, NEXUS_REFERENCE=str(Path.cwd() / "reports/validation/nexus_mock_response.json"),
                           ML_URL=f"http://127.0.0.1:{sock.getsockname()[1]}",
                           ML_TOKEN=Fixture.settings.token.get_secret_value())
                subprocess.run(["node", "tests/live-aiml.mjs"], env=env, check=True,
                               cwd=Path(__file__).resolve().parents[1],
                               input=json.dumps({
                                   "input": Fixture.requests[5].model_dump(mode="json"),
                                   **{name: table(name) for name in ("schedule", "revisions")}
                               }), text=True)
            finally:
                server.should_exit = True
                thread.join(timeout=10)
    finally:
        Fixture.doClassCleanups()


if __name__ == "__main__":
    main()
