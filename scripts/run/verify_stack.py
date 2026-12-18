"""Check a fresh checkout. All database writes use temporary local replica sets."""
from pathlib import Path
import os
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def run(*args, folder=ROOT):
    print("\n>", *args, flush=True)
    subprocess.run(args, cwd=folder, check=True, env={**os.environ, "VITE_DATA_MODE": "backend"})


def main():
    fixture = ROOT / "tests/fixtures/nexus_demo.geojson"
    if not fixture.is_file() or fixture.read_bytes().startswith(b"version https://git-lfs"):
        sys.exit('Run git lfs pull --include="tests/fixtures/nexus_demo.geojson" first.')
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm:
        sys.exit("Install Node.js and npm first.")
    frontend = ROOT / "frontend"
    check = (sys.executable, "scripts/run/check_mongo.py", "--backend", "backend")
    run(sys.executable, "-m", "pytest", "-q", "tests/unit")
    run(npm, "test", folder=frontend)
    run(npm, "run", "build", folder=frontend)
    for script in ("contract", "portal-acceptance"):
        run("node", "scripts/" + script + ".mjs", folder=frontend)
    run("node", "tests/integration/reporting_week.mjs")
    run(*check, "--replay", "backend-tests")
    run(*check)
    run(*check, "--replay", "portal-browser")
    run(*check, "--replay", "fixture-browser")
    print("\nPASS local fixture stack. Full Maharashtra replay and model evaluation are separate checks.")


if __name__ == "__main__":
    main()
