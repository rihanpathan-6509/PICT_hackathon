"""Local authorized reporting diagnostics. No changes to the v1 HTTP payload."""
import argparse
import json
from pathlib import Path

from ml.common.core import Settings
from ml.common.inputs import InferenceRequest
from ml.engines.echo.detector import Echo
from pipelines.feature_engineering.district_day import FeaturePipeline


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--manifest", type=Path, help="Trusted local manifest for facility diagnostics")
    parser.add_argument("--history", action="store_true", help="Include all event days")
    args = parser.parse_args()
    settings = Settings.load()
    request = InferenceRequest.model_validate_json(args.request.read_bytes())
    if request.data_mode == "mock" and not settings.allow_mock:
        parser.error("mock data disabled")
    if (request.feature_version, request.config_version) != (settings.feature_version, settings.config_version):
        parser.error("incompatible feature/config version")
    path = args.manifest or settings.echo_manifest
    engine = Echo(pipeline=FeaturePipeline(path, settings) if path else None)
    _, details = engine.analyze(request)
    print(json.dumps({
        "simulation_run_id": request.simulation_run_id, "inference_run_id": request.inference_run_id,
        "data_mode": request.data_mode, "as_of_timestamp": request.as_of_timestamp.isoformat(),
        "model_version": engine.policy.version, "ledger_used": path is not None,
        "findings": [r.model_dump(mode="json") for r in details if args.history or r.date == request.origin],
    }, indent=2))


if __name__ == "__main__":
    main()
