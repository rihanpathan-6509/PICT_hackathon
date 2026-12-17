"""Offline mechanics check only, with explicit synthetic labels outside operational data."""
import json

from ml.common.core import Settings
from ml.evaluation.prism import compare
from ml.inference.prism import timeline
from ml.inference.pulse import pulse_registry
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.horizon_smoke import A, B, ORIGIN, DAY


def main():
    settings = Settings.load()
    if not settings.allow_mock:
        raise ValueError("mock opt-in required")
    pipe = FeaturePipeline(settings.echo_manifest)
    registry = pulse_registry(settings, frozen_replay=True)
    results = []
    for i in range(-2, 2):
        day = ORIGIN + i*DAY
        stamp = pipe.snapshot(f"{day}T18:29:59.999999Z", f"replay_{day}")
        request = pipe.request(stamp, "smoke-v1", horizon_days=7)
        if request.data_mode != "mock" or request.simulation_run_id != "run_demo":
            raise ValueError("Horizon mock fixture required")
        result = registry.infer(request)
        if not result.prism:
            raise RuntimeError(result.engine_statuses["prism"].reason)
        results.append(result)
    truth = {(r.simulation_run_id, d, r.origin): ("example" if d == A and r.origin >= ORIGIN-DAY else None)
             for r in results for d in (A, B)}
    print(json.dumps(dict(mode="mock", timeline=list(timeline(results)),
                          evaluation=compare(truth, results, k=1)), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
