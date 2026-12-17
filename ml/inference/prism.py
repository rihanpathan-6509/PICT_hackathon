"""Run private v1 snapshots or export the ranked human review queue as JSON."""
import argparse
import json
from pathlib import Path

from ml.common.core import Settings
from ml.common.inputs import InferenceRequest
from ml.inference.pulse import pulse_registry


def timeline(results):
    """Project frozen snapshots without smoothing, backfilling or sharing state across runs."""
    scope = last = None
    for result in results:
        identity = (result.simulation_run_id, result.data_mode, result.feature_version,
                    result.model_versions["prism"])
        if (scope and scope != identity) or (last and result.origin <= last):
            raise ValueError("select one version and run with increasing district-day snapshots")
        scope, last = identity, result.origin
        for rank, row in enumerate(result.prism, 1):
            facts = {e.metric: e.value for e in row.evidence}
            yield dict(simulation_run_id=result.simulation_run_id, data_mode=result.data_mode,
                       inference_run_id=result.inference_run_id, date=str(result.origin),
                       as_of_timestamp=result.as_of_timestamp.isoformat(), district_id=row.district_id,
                       review_rank=rank, priority=row.investigation_priority, index=row.risk_index,
                       reliability=row.reliability, versions=result.model_versions,
                       evidence=facts)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--request", type=Path, required=True)
    p.add_argument("--queue", type=Path, help="Optional ranked review diagnostics")
    args = p.parse_args()
    settings = Settings.load()
    request = InferenceRequest.model_validate_json(args.request.read_bytes())
    if request.data_mode == "mock" and not settings.allow_mock:
        p.error("mock runs disabled")
    if (request.feature_version, request.config_version) != (settings.feature_version, settings.config_version):
        p.error("version mismatch")
    result = pulse_registry(settings).infer(request)
    if result.engine_statuses["prism"].status == "unavailable":
        p.error(result.engine_statuses["prism"].reason)
    if args.queue:
        with args.queue.open("x", encoding="utf-8") as out:
            json.dump(list(timeline([result])), out, allow_nan=False, indent=2)
    print(result.model_dump_json(indent=2))


if __name__ == "__main__":
    main()
