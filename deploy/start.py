"""Fetch the verified private synthetic bundle, then start the two services."""
import hashlib
import json
import os
import signal
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
BLOB = "https://uy88dwlofxnos0kk.private.blob.vercel-storage.com/EpiWatch-week.zip"
SHA = "a91e7364637d86499bc62be0bfef04147110ddc79f860caa99f9e91d332db1d6"
proc = ROOT / "data/processed/sim_001_v2"
os.environ.update(
    EPIWATCH_PULSE_VERSION="sim-ops-v3",
    EPIWATCH_HORIZON_VERSION="sim-ops-v2",
    EPIWATCH_HORIZON_CAPACITY=str(proc / "capacity_hosted.json"),
    EPIWATCH_NEXUS_GRAPH=str(proc / "graph.json"),
    EPIWATCH_ECHO_POLICY=str(ROOT / "configs/models/echo_sim_v3.toml"),
    EPIWATCH_ALLOW_MOCK="false",
    EPIWATCH_TRIM_MEMORY="1",
    EPIWATCH_INTERNAL_TOKEN=os.environ["ML_TOKEN"],
    ML_URL="http://127.0.0.1:8000",
    HOST="0.0.0.0",
)
os.environ.setdefault("APP_ORIGIN", os.environ.get("RENDER_EXTERNAL_URL", ""))
token = os.environ.pop("BLOB_READ_WRITE_TOKEN")
with tempfile.TemporaryDirectory() as temp:
    path = Path(temp) / "bundle.zip"
    req = urllib.request.Request(BLOB, headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(req, timeout=90) as response, path.open("wb") as f:
        while chunk := response.read(1048576):
            f.write(chunk)
            if f.tell() > 20000000:
                raise RuntimeError("Bundle exceeds expected size")
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != SHA:
            raise RuntimeError("Unexpected bundle checksum")
    with zipfile.ZipFile(path) as z:
        for item in z.infolist():
            parts = Path(item.filename).parts
            if not parts or parts[0] != "EpiWatch-week" or ".." in parts:
                raise RuntimeError("Unexpected ZIP entry")
            if item.is_dir():
                continue
            dest = ROOT.joinpath(*parts[1:])
            if not any(dest.is_relative_to(ROOT / prefix) for prefix in ("data/processed/sim_001_v2", "data/raw/synthetic/shared_simulation_state/sim_001_v2", "ml/artifacts")):
                raise RuntimeError("Unexpected output path")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(item) as source, dest.open("wb") as target:
                shutil.copyfileobj(source, target, length=1048576)
del token
print("Verified bundle extracted", flush=True)
subprocess.run([sys.executable, "-m", "deploy.prepare"], check=True)
ml = subprocess.Popen([sys.executable, "-m", "uvicorn", "ml_service.app:app", "--host", "127.0.0.1", "--port", "8000", "--workers", "1"])
api = None
def stop(*_):
    for child in (api, ml):
        if child and child.poll() is None: child.terminate()
    for child in (api, ml):
        if child:
            try: child.wait(timeout=10)
            except subprocess.TimeoutExpired: child.kill()
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    for _ in range(120):
        if ml.poll() is not None: raise RuntimeError("ML service stopped")
        try:
            req = urllib.request.Request("http://127.0.0.1:8000/internal/v1/health", headers={"X-Internal-Token": os.environ["ML_TOKEN"]})
            with urllib.request.urlopen(req, timeout=2) as resp:
                ready = json.load(resp)
            if not ready["ready"]: raise RuntimeError("ML engines unavailable: " + str(ready["engine_statuses"]))
            break
        except (OSError, urllib.error.URLError):
            time.sleep(1)
    else: raise RuntimeError("ML service did not become ready")
    api = subprocess.Popen(["node","--expose-gc","deploy/server.mjs"])
    while api.poll() is None and ml.poll() is None: time.sleep(1)
    raise RuntimeError("A service exited")
finally:
    for child in (api, ml):
        if child and child.poll() is None: child.terminate()
