"""Export one validated replay snapshot without extending the v1 HTTP schema."""
import argparse
import json
from pathlib import Path

from ml.common.core import Settings
from ml.common.inputs import InferenceRequest
from ml.inference.pulse import pulse_registry


def replay(settings, requests):
    """Yield (v1 result, map) for each consecutive as-of snapshot, starting fresh."""
    registry = pulse_registry(settings, frozen_replay=True)
    for request in requests:
        if request.data_mode == "mock" and not settings.allow_mock:
            raise ValueError("mock runs disabled")
        if (request.feature_version, request.config_version) != (settings.feature_version, settings.config_version):
            raise ValueError("version mismatch")
        result, outcomes = registry.infer_with_context(request)
        nexus = outcomes["nexus"]
        if nexus.status.status == "unavailable":
            raise ValueError(nexus.status.reason)
        yield result, nexus.context[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--map", type=Path, required=True)
    args = parser.parse_args()
    settings = Settings.load()
    request = InferenceRequest.model_validate_json(args.request.read_bytes())
    if request.data_mode == "mock" and not settings.allow_mock:
        parser.error("mock runs disabled")
    if (request.feature_version, request.config_version) != (settings.feature_version, settings.config_version):
        parser.error("version mismatch")
    result, outcomes = pulse_registry(settings).infer_with_context(request)
    nexus = outcomes["nexus"]
    if nexus.status.status == "unavailable":
        parser.error(nexus.status.reason)
    with args.map.open("x", encoding="utf-8") as stream:
        json.dump(nexus.context[0], stream, allow_nan=False, indent=2)
    print(result.model_dump_json(indent=2))


if __name__ == "__main__":
    main()
