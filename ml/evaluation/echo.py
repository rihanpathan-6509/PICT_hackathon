"""Offline evaluation only. Never imported by either operational engine."""
from collections import defaultdict
from statistics import fmean

from ml.engines.echo.metrics import Policy, measure, mean
from ml.evaluation.pulse import evaluate


def blind_spots(truth, results):
    """Truth keys are (run, district, date), values are failure IDs or known negatives."""
    decisions, onsets, hits = {}, {}, {}
    for result in results:
        for row in result.echo:
            key = result.simulation_run_id, row.district_id, row.date
            if key in decisions:
                raise ValueError("choose one Echo snapshot per district-day")
            decisions[key] = row.blind_spot
    metrics = evaluate(truth, decisions)
    for key, event in sorted(truth.items()):
        if event is None:
            continue
        run, district, day = key
        scoped = run, district, event
        onsets.setdefault(scoped, day)
        if decisions.get(key) is True:
            hits.setdefault(scoped, day)
    delays = [(day - onsets[k]).days for k, day in hits.items()]
    metrics["failure_detection_rate"] = metrics.pop("outbreak_detection_rate")
    metrics["false_blind_spot_days"] = metrics.pop("fp")
    metrics["delay_days"] = delays
    metrics["mean_delay_days"] = fmean(delays) if delays else None
    metrics["missed_failures"] = len(onsets) - len(hits)
    return metrics


def compare_pulse(truth, requests, with_echo, without_echo):
    """Both registries must use the same frozen Pulse model and identical snapshots."""
    if "echo" not in with_echo.entries or "echo" in without_echo.entries:
        raise ValueError("expected Echo enabled and disabled registries")
    if any("pulse" not in reg.entries for reg in (with_echo, without_echo)):
        raise ValueError("Pulse artifact required for comparison")
    if with_echo.entries["pulse"].version != without_echo.entries["pulse"].version:
        raise ValueError("model versions differ")
    decisions = {"with_echo": {}, "without_echo": {}}
    for request in requests:
        for name, registry in (("with_echo", with_echo), ("without_echo", without_echo)):
            result = registry.infer(request)
            if result.engine_statuses["pulse"].status == "unavailable" or (
                name == "with_echo" and result.engine_statuses["echo"].status == "unavailable"
            ):
                raise ValueError("unavailable comparison engine")
            for row in result.pulse:
                key = result.simulation_run_id, row.district_id, row.date
                if key in decisions[name]:
                    raise ValueError("duplicate prediction")
                decisions[name][key] = row.candidate if row.anomaly_score is not None else None
    return {k: evaluate(truth, v) for k, v in decisions.items()}


def reliability_by_condition(labeled_metrics):
    """The caller supplies evaluation-only condition names paired with measurements."""
    groups = defaultdict(list)
    for condition, metrics in labeled_metrics:
        groups[condition].append(metrics.reliability)
    return {label: {"mean_reliability": mean(values), "days": len(values),
                    "unknown": values.count(None)} for label, values in groups.items()}


def stress(policy=None):
    """Illustrative 100-slot exercise. Change one reporting dimension at a time."""
    p = policy or Policy.load()
    rows = []
    for received in (95, 80, 60, 40):
        for condition, on_time in (("timely", received), ("half_late", received // 2)):
            metrics = measure(p, 100, received, on_time)
            rows.append(dict(condition=condition, completeness=metrics.completeness,
                             timeliness=metrics.timeliness, reliability=metrics.reliability,
                             on_time_coverage=metrics.on_time_coverage, backlog=metrics.backlog))
    return rows


if __name__ == "__main__":
    import json
    print(json.dumps(stress(), indent=2))
