"""Print a deterministic mock request without training or writing datasets."""
from ml.common.core import ROOT
from ml.common.inputs import Snapshot
from pipelines.feature_engineering.district_day import build_request

MANIFEST = ROOT / "tests/fixtures/foundation/manifest.json"


def sample():
    return build_request(MANIFEST, Snapshot(
        simulation_run_id="run_demo", inference_run_id="inf_demo_001",
        as_of_timestamp="2023-09-17T18:29:59Z", data_mode="mock",
        feature_version="district-day-v2",
    ), snapshot_version="mock-v1")


if __name__ == "__main__":
    print(sample().model_dump_json(indent=2))
