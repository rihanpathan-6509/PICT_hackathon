"""Offline only. Join hidden labels to frozen outputs by simulation run and local day."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from statistics import mean

import networkx as nx


@dataclass(frozen=True)
class Snapshot:
    run: str
    day: date
    districts: frozenset[str]
    truth: dict[str, frozenset[str]]  # episode ID -> affected districts
    predicted: tuple[frozenset[str], ...]
    independent: frozenset[str]  # today's Pulse candidates, no graph or temporal carry
    completeness: float | None

    @classmethod
    def join(cls, request, response, labels):
        if (request.simulation_run_id, request.inference_run_id, request.as_of_timestamp,
                request.data_mode) != (response.simulation_run_id, response.inference_run_id,
                                       response.as_of_timestamp, response.data_mode):
            raise ValueError("snapshot mismatch")
        if any(response.engine_statuses[k].status == "unavailable" for k in ("pulse", "nexus")):
            raise ValueError("cannot evaluate unavailable detector")
        reports = [r for r in response.echo if r.date == request.origin]
        districts = frozenset(r.district_id for r in request.observations)
        complete = len(reports) == len(districts) and all(
            r.expected_reports is not None and r.received_reports is not None for r in reports)
        coverage = ratio(sum(r.received_reports for r in reports),
                         sum(r.expected_reports for r in reports)) if complete else None
        key = (request.simulation_run_id, request.origin)
        return cls(*key, districts, labels[key],
                   tuple(frozenset(c.district_ids) for c in response.nexus),
                   frozenset(a.district_id for a in response.pulse if a.date == key[1] and a.candidate),
                   coverage)


def ratio(a, b):
    return a / b if b else None


def iou(a, b):
    return ratio(len(a & b), len(a | b))


def match(truth, groups, threshold):
    pairing = nx.Graph()
    fragments = merges = 0
    for key, affected in sorted(truth.items()):
        fragments += max(0, sum(bool(affected & g) for g in groups) - 1)
        for i, group in enumerate(groups):
            similarity = iou(affected, group)
            if similarity >= threshold:
                pairing.add_edge(("truth", key), ("pred", i), weight=similarity)
    for group in groups:
        merges += max(0, sum(bool(group & a) for a in truth.values()) - 1)
    pairs = nx.max_weight_matching(pairing, maxcardinality=True)
    hits = {a[1] if a[0] == "truth" else b[1] for a, b in pairs}
    return hits, fragments, merges


def evaluate(rows, threshold=.5, *, district_only=False):
    if not 0 < threshold <= 1:
        raise ValueError("invalid IoU threshold")
    seen, starts, detections = set(), {}, {}
    hits = actual = predicted = correct = total = overlap = union = fragments = merges = 0
    for r in sorted(rows, key=lambda x: (x.run, x.day)):
        key = (r.run, r.day)
        if key in seen or not r.districts or (r.completeness is not None and not 0 <= r.completeness <= 1):
            raise ValueError("invalid or duplicate evaluation day")
        seen.add(key)
        groups = [frozenset([d]) for d in sorted(r.independent)] if district_only else r.predicted
        if any(not g or not g <= r.districts for g in (*groups, *r.truth.values())):
            raise ValueError("empty cluster or unknown district")
        if sum(map(len, groups)) != len(set().union(*groups)):
            raise ValueError("duplicate prediction membership")
        matched, frag, merged = match(r.truth, groups, threshold)
        fragments += frag
        merges += merged
        hits += len(matched)
        actual += len(r.truth)
        predicted += len(groups)
        expected = set().union(*r.truth.values())
        observed = set().union(*groups)
        total += len(r.districts)
        correct += len(r.districts) - len(expected ^ observed)
        overlap += len(expected & observed)
        union += len(expected | observed)
        for episode in r.truth:
            starts.setdefault((r.run, episode), r.day)
            if episode in matched:
                detections.setdefault((r.run, episode), r.day)
    delays = [(detected - starts[k]).days for k, detected in detections.items()]
    return dict(snapshot_count=len(seen), cluster_precision=ratio(hits, predicted),
                cluster_recall=ratio(hits, actual), membership_accuracy=ratio(correct, total),
                spatial_iou=ratio(overlap, union), fragmentation_errors=fragments,
                merging_errors=merges, detected_episodes=len(delays), missed_episodes=len(starts)-len(delays),
                mean_delay_days=mean(delays) if delays else None)


def compare(rows, threshold=.5):
    rows = list(rows)
    def metrics(batch):
        return {"nexus": evaluate(batch, threshold),
                "district_only": evaluate(batch, threshold, district_only=True)}
    buckets = defaultdict(list)
    for r in rows:
        key = "unknown" if r.completeness is None else "complete" if r.completeness == 1 else "incomplete"
        buckets[key].append(r)
    # Subsets can omit onset, so report delays only for complete chronological replays.
    by_reporting = {key: metrics(group) for key, group in buckets.items()}
    for values in by_reporting.values():
        for summary in values.values():
            for name in ("mean_delay_days", "detected_episodes", "missed_episodes"):
                del summary[name]
    return {**metrics(rows), "by_reporting": by_reporting}
