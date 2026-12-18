"""Run from an AIML checkout with the owner's test dependencies and LFS fixture."""
import os
import csv
from contextlib import contextmanager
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


@contextmanager
def serve(settings):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(create_app(settings), log_level="warning"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(.05)
            else:
                raise RuntimeError("FastAPI startup failed")
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(timeout=10)


def main():
    if not os.environ.get("TEST_MONGODB_URI"):
        raise RuntimeError("Set TEST_MONGODB_URI to a disposable replica set")
    if sys.argv[1:] in (["fixture-browser"], ["fixture-serve"]):
        from tests.unit.test_prism_integration import PrismIntegration
        try:
            PrismIntegration.setUpClass()
            config = PrismIntegration.settings
            with serve(config) as ml:
                subprocess.run(
                    ["node", "tests/fixture-stack.mjs", sys.argv[1]], cwd=Path(__file__).resolve().parents[1],
                    input=PrismIntegration.req.model_dump_json(), text=True, check=True,
                    env=dict(os.environ, ML_URL=ml, ML_TOKEN=config.token.get_secret_value()),
                )
        finally:
            PrismIntegration.doClassCleanups()
        return
    try:
        Fixture.setUpClass()
        # The fixture's private ledger and model artifacts belong exclusively to run_demo.
        portal = Fixture.settings.model_copy(update={
            "echo_manifest": None, "pulse_version": None, "nexus_graph": None,
        })
        with serve(Fixture.settings) as ml, serve(portal) as echo:
            env = dict(os.environ, ML_URL=ml, PORTAL_ML_URL=echo,
                       NEXUS_REFERENCE=str(Path.cwd() / "reports/validation/nexus_mock_response.json"),
                       ML_TOKEN=Fixture.settings.token.get_secret_value())
            subprocess.run(["node", "tests/live-aiml.mjs"], env=env, check=True,
                           cwd=Path(__file__).resolve().parents[1],
                           input=json.dumps({
                               "input": Fixture.requests[5].model_dump(mode="json"),
                               **{name: table(name) for name in ("schedule", "revisions")}
                           }), text=True)
    finally:
        Fixture.doClassCleanups()


if __name__ == "__main__":
    main()
