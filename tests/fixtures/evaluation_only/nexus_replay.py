"""Offline example. Synthetic memberships exist only in this evaluator."""
import json

from ml.common.core import Settings
from ml.evaluation.nexus import Snapshot, compare
from ml.inference.nexus import replay
from pipelines.feature_engineering.district_day import FeaturePipeline
from tests.fixtures.pulse_smoke import END, DAY


def main():
    settings = Settings.load()
    pipe = FeaturePipeline(settings.echo_manifest)
    requests = [pipe.request(pipe.snapshot(f"{END+i*DAY}T18:29:59Z", f"inf_{i}"), "mock-v1")
                for i in range(1, 10)]
    outputs = list(replay(settings, requests))
    evaluations = []
    for i, (request, (response, _)) in enumerate(zip(requests, outputs, strict=True), 1):
        affected = ["DEMO-D01"] if i == 4 else ["DEMO-D01", "DEMO-D02"]
        episode = {"example": frozenset(affected)} if 4 <= i <= 6 else {}
        labels = {(request.simulation_run_id, request.origin): episode}
        evaluations.append(Snapshot.join(request, response, labels))
    print(json.dumps(compare(evaluations), indent=2))


if __name__ == "__main__":
    main()
