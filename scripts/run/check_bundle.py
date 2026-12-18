"""Check prerequisites before starting the full Maharashtra simulation."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))


def main():
    from ml.common.core import Settings

    models = Settings.load().artifact_root
    data = ROOT / "data/processed/sim_001_v2"
    refs = ROOT / "data/raw/synthetic/shared_simulation_state/sim_001_v2"
    files = [data / name for name in ("features.parquet", "graph.json", "capacity.json")]
    files.extend(refs / name for name in ("registry.parquet", "adjacency.parquet"))
    for engine, version in (("pulse", "sim-ops-v3"), ("horizon", "sim-ops-v2")):
        files.extend(models / engine / version / name for name in ("metadata.json", "model.joblib"))
    missing = [path for path in files if not path.is_file() or not path.stat().st_size]
    if not any((data / "district_daily").rglob("*.parquet")):
        missing.append(data / "district_daily")
    if missing:
        print("36-district replay cannot start. Missing local inputs:", file=sys.stderr)
        for path in missing:
            print(" -", path.relative_to(ROOT) if path.is_relative_to(ROOT) else path, file=sys.stderr)
        sys.exit("Use the trusted team bundle or run the two-district exercise: "
                 "python scripts/run/check_mongo.py --backend backend --replay fixture-serve")
    if not (data / "replay_request.json").is_file():
        subprocess.run([sys.executable, "-m", "pipelines.generation.replay", "--refresh"],
                       cwd=ROOT, check=True)
    print("Full replay inputs found. Run the live checks to verify compatibility.")


if __name__ == "__main__":
    main()
