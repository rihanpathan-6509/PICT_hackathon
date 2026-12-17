"""Evaluation only. Attach episode labels after freezing the scores and queue."""
from collections import defaultdict

from ml.evaluation.pulse import evaluate, lead_time, ratio


def compare(truth, results, *, threshold=65, k=3):
    """Keys are (run, district, event day). Explicit None labels are reviewed negatives."""
    if not 0 <= threshold <= 100 or type(k) is not int or k < 1:
        raise ValueError("invalid review threshold or capacity")
    scored, pulse, ranked = {}, {}, {}
    buckets = defaultdict(dict)
    seen, modes = set(), {}
    for result in results:
        run = result.simulation_run_id
        origin = result.origin
        if (run, origin) in seen or modes.setdefault(run, result.data_mode) != result.data_mode:
            raise ValueError("ambiguous replay")
        seen.add((run, origin))
        for alert in result.pulse:
            if alert.date == origin:
                pulse[run, alert.district_id, origin] = (alert.candidate if alert.anomaly_score is not None
                                                         else None)
        for rank, row in enumerate(result.prism, 1):
            key = run, row.district_id, origin
            if key in scored:
                raise ValueError("duplicate district score")
            scored[key] = None if row.risk_index is None else row.risk_index >= threshold
            ranked[key] = rank <= k
            if key in truth:
                band = ("unknown" if row.reliability is None else
                        "below_0.8" if row.reliability < .8 else "at_least_0.8")
                buckets[band][key] = truth[key]
    selected = [key for key in truth if ranked.get(key)]
    hits = sum(truth[key] is not None for key in selected)
    positives = sum(event is not None for event in truth.values())
    return dict(prism=evaluate(truth, scored), pulse=evaluate(truth, pulse),
                lead_vs_pulse=lead_time(truth, scored, pulse),
                by_reliability={b: evaluate(labels, scored) for b, labels in buckets.items()},
                review_queue=dict(k=k, selected_labelled=len(selected), positive_hits=hits,
                                  precision_at_k=ratio(hits, len(selected)), recall_at_k=ratio(hits, positives)),
                threshold=threshold)
