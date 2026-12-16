"""Offline only. Supply independently labeled district-days after freezing predictions."""
from collections import Counter
from datetime import date
from statistics import fmean
from typing import Mapping

Key = tuple[str, str, date]  # run, district, event day
Truth = Mapping[Key, str | None]  # scoped event ID, or None for a known negative
Predictions = Mapping[Key, bool | None]


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def first_hits(truth: Truth, predictions: Predictions):
    hits = {}
    for (run, district, day), event in sorted(truth.items()):
        if event is not None and predictions.get((run, district, day)) is True:
            hits.setdefault((run, district, event), day)
    return hits


def evaluate(truth: Truth, predictions: Predictions):
    """Count positive district-days separately from distinct events and alert starts."""
    counts = Counter()
    false_days, periods, events = Counter(), set(), set()
    for key, event in truth.items():
        run, district, day = key
        period = run, district, day.strftime("%Y-%m")
        periods.add(period)
        if event is not None:
            if not isinstance(event, str) or not event:
                raise ValueError("each positive day needs a nonempty event ID")
            events.add((run, district, event))
        decision = predictions.get(key)
        if decision is None:
            continue
        if type(decision) is not bool:
            raise ValueError("expected boolean decisions or None")
        if event is not None:
            counts["tp" if decision else "fn"] += 1
        else:
            counts["fp" if decision else "tn"] += 1
            false_days[period] += int(decision)
    tp, fp, fn, tn = (counts[k] for k in ("tp", "fp", "fn", "tn"))
    scored = sum(counts.values())
    hits = first_hits(truth, predictions)
    return dict(
        tp=tp, fp=fp, fn=fn, tn=tn, scored=scored, unscored=len(truth) - scored,
        coverage=ratio(scored, len(truth)), precision=ratio(tp, tp + fp), recall=ratio(tp, tp + fn),
        f1=ratio(2 * tp, 2 * tp + fp + fn), false_positive_rate=ratio(fp, fp + tn),
        district_day_accuracy=ratio(tp + tn, scored), detected_events=len(hits), events=len(events),
        outbreak_detection_rate=ratio(len(hits), len(events)),
        false_alert_days=[dict(run=r, district=d, month=m, count=false_days[r, d, m])
                          for r, d, m in sorted(periods)],
    )


def lead_time(truth: Truth, pulse: Predictions, baseline: Predictions):
    """Positive days mean Pulse was earlier. Only compare events detected by both."""
    a, b = first_hits(truth, pulse), first_hits(truth, baseline)
    matched = sorted(a.keys() & b.keys())
    days = [(b[key] - a[key]).days for key in matched]
    return dict(matched=len(days), mean_days=fmean(days) if days else None,
                pulse_only=len(a.keys() - b.keys()), baseline_only=len(b.keys() - a.keys()),
                by_event=[dict(run=r, district=d, event=e, days=n)
                          for (r, d, e), n in zip(matched, days)])


def compare(truth: Truth, results):
    """One result per pinned cutoff. Reject ambiguous duplicate district-day replays."""
    predictions = {k: {} for k in ("pulse", "fixed", "rolling")}
    starts = {}
    for result in results:
        for row in result.pulse:
            key = result.simulation_run_id, row.district_id, row.date
            if key in predictions["pulse"]:
                raise ValueError("select one snapshot per district-day")
            evidence = {e.metric: e.value for e in row.evidence}
            predictions["pulse"][key] = row.candidate if row.anomaly_score is not None else None
            starts[key] = evidence["lifecycle"] == "opened" if row.anomaly_score is not None else None
            for name in ("fixed", "rolling"):
                predictions[name][key] = evidence[name + "_baseline"]
    metrics = {name: evaluate(truth, values) for name, values in predictions.items()}
    metrics["false_episode_starts"] = evaluate(truth, starts)["false_alert_days"]
    metrics["lead_time"] = {name: lead_time(truth, predictions["pulse"], predictions[name])
                            for name in ("fixed", "rolling")}
    return metrics
