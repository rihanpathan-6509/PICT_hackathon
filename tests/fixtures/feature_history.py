"""Extend a private copy of the foundation mock with exactly the required history."""
import json
import shutil
import sys
from datetime import date, timedelta
from pathlib import Path

ORIGIN = date(2023, 9, 17)


def extend(destination, run="run_demo"):
    root = Path(destination)
    shutil.copytree(Path(__file__).parent / "foundation", root)
    manifest = root / "manifest.json"
    settings = json.loads(manifest.read_text())
    settings.update(source_version="history-v1", simulation_run_id=run)
    manifest.write_text(json.dumps(settings, indent=2))
    for path in root.glob("*.csv"):
        lines = path.read_text().replace("run_demo,", run + ",").splitlines()
        if path.stem in ("surveillance", "weather"):
            for lag in range(1, 29):
                day = ORIGIN - timedelta(days=lag)
                prefix = f"{run},mock,DEMO-D01,{day},{day}T12:00:00Z"
                if path.stem == "surveillance" and lag > 1:
                    lines.append(f"{prefix},{lag},{lag * 2}")
                if path.stem == "weather" and lag <= 14:
                    lines.append(f"{prefix},{lag},25,75")
        path.write_text("\n".join(lines) + "\n")
    return manifest


if __name__ == "__main__":
    print(extend(sys.argv[1]))
