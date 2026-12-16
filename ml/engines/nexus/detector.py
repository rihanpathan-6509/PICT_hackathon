"""Connected components of recent Pulse candidates with independent Echo context."""
from collections import defaultdict
from itertools import chain
from math import isclose

from ml.common.outputs import Cluster, EngineStatus
from ml.inference.registry import Outcome, unavailable
from .graph import Borders, digest
from .tracking import DAY, Policy, Tracker


def observed_rate(f):
    if f is None or f.cases_missing or not f.population:
        return None
    rate = 100_000 * f.case_count_input / f.population
    if f.cases_per_100k is not None and not isclose(rate, f.cases_per_100k):
        raise ValueError("inconsistent observed burden")
    return rate


class Nexus:
    def __init__(self, borders: Borders, policy=None):
        self.borders = borders
        self.graph = borders.graph()
        self.policy = policy or Policy.load()
        self.graph_hash = digest(borders.model_dump(mode="json"))

    def __call__(self, request, upstream):
        return self._detect(request, upstream, None)

    def frozen_replay(self):
        """Create an isolated, sequential predictor for a single offline replay."""
        state = {}

        def advance(request, upstream):
            return self._detect(request, upstream, state)

        return advance

    def _detect(self, request, upstream, state):
        pulse, echo = upstream["pulse"], upstream["echo"]
        if pulse.status.status == "unavailable":
            return unavailable("nexus", "PULSE_UNAVAILABLE")
        if (request.data_mode == "mock") != (self.borders.provenance == "temporary"):
            return unavailable("nexus", "MODE_MISMATCH")
        origin = request.origin
        districts = {row.district_id for row in request.observations}
        features = {row.district_id: row.features for row in request.observations if row.date == origin}
        findings = {x.district_id: x for x in echo.context if x.date == origin}
        missing = {d for d in districts if not self.borders.shapes.get(d)}
        graph = self.graph.subgraph(districts).copy()
        graph.add_nodes_from(sorted(missing))
        supplied = {tuple(sorted((e.district_id, e.neighbor_district_id))) for e in request.adjacency}
        if supplied != {tuple(sorted(e)) for e in graph.edges}:
            return unavailable("nexus", "ADJACENCY_MISMATCH")

        scope = [request.simulation_run_id, request.data_mode, self.graph_hash,
                 self.policy.model_dump(), sorted(districts)]
        tracker = state.get("tracker") if state is not None else None
        if tracker is None:
            tracker = Tracker(graph, scope, self.policy)
        elif tracker.scope != scope or origin != tracker.day + DAY:
            return unavailable("nexus", "REPLAY_DISCONTINUITY")
        daily = defaultdict(list)
        start = min(row.date for row in request.observations)
        # Frozen replay takes only each day's original decision. Later backfills
        # cannot rewrite a previously emitted cluster or its formation date.
        history = pulse.context if state is None else ()
        for signal in chain(history, pulse.data):
            if not start <= signal.date <= origin or signal.district_id not in districts:
                return unavailable("nexus", "SIGNAL_OUTSIDE_SNAPSHOT")
            daily[signal.date].append(signal)
        today = {s.district_id: s for s in daily[origin]}
        day = min(daily) if state is None else origin
        event_offset = len(tracker.events)
        while day <= origin:
            episodes = tracker.step(day, daily[day])
            day += DAY
        members = {}
        watches = defaultdict(list)
        clusters = []
        for episode in episodes:
            group = episode.members
            neighbors = set().union(*(graph[d] for d in group)) - tracker.recent.keys()
            for d in neighbors:
                watches[d].append(episode.key)
            peak = max(tracker.recent[d].anomaly_score for d in group)
            cluster = Cluster(cluster_id=episode.key, district_ids=tuple(sorted(group)),
                              watch_district_ids=tuple(sorted(neighbors)), start_date=episode.start,
                              end_date=origin, severity=self.policy.severity(len(group), peak))
            clusters.append(cluster)
            members.update(dict.fromkeys(group, cluster))

        paused = {d: ep.key for ep in tracker.episodes.values() if ep.paused for d in ep.members}
        rows = []
        for d in sorted(districts):
            f, finding, hit = features.get(d), findings.get(d), tracker.recent.get(d)
            rate = observed_rate(f)
            nearby = f.neighbor_mean_cases_per_100k if f and graph.degree(d) else None
            reliability = finding.metrics.reliability if finding else None
            blind = finding.blind_spot if finding else None
            signal = today.get(d)
            unscored = signal is None or signal.anomaly_score is None
            uncertain = unscored or rate is None or blind is not False or (
                reliability is None or reliability < self.policy.low_reliability)
            linked = sorted(set(graph[d]).intersection(members))
            cluster = members.get(d)
            priority = None
            if watches[d]:
                elevated = any(v is not None and v >= self.policy.watch_burden_per_100k
                               for v in (rate, nearby))
                priority = "increased" if elevated or uncertain or len(linked) > 1 else "routine"
            role = ("member" if cluster else "candidate" if hit else "watch" if watches[d]
                    else "unknown" if unscored else "outside")
            evidence = {e.metric: e.value for e in getattr(signal, "evidence", ())
                        if e.metric in ("ewma_z", "forest_score", "quality", "lifecycle")}
            properties = dict(
                district_id=d, role=role, cluster_id=cluster.cluster_id if cluster else None,
                severity=cluster.severity if cluster else None, paused_id=paused.get(d),
                watch_for=sorted(watches[d]), watch_priority=priority, adjacent_members=linked,
                shared_border_m={n: graph[d][n]["meters"] for n in linked},
                geography="missing" if d in missing else self.borders.provenance,
                population=f.population if f else None, cases_per_100k=rate,
                neighbor_mean_cases_per_100k=nearby, echo_reliability=reliability, blind_spot=blind,
                reporting_completeness=f.reporting_completeness if f else None,
                uncertain=uncertain, last_candidate=hit.date.isoformat() if hit else None,
                candidate_score=hit.anomaly_score if hit else None, candidate_level=hit.level if hit else None,
                pulse_today=evidence, scored_today=not unscored,
            )
            rows.append(dict(type="Feature", id=d, geometry=self.borders.shapes.get(d),
                             properties=properties))
        document = dict(
            type="FeatureCollection", features=rows,
            metadata=dict(simulation_run_id=request.simulation_run_id, data_mode=request.data_mode,
                          inference_run_id=request.inference_run_id, snapshot_version=request.snapshot_version,
                          as_of_timestamp=request.as_of_timestamp.isoformat(), date=origin.isoformat(),
                          graph_version=self.borders.graph_version, graph_sha256=self.graph_hash,
                          source=self.borders.source, provenance=self.borders.provenance,
                          min_border_m=self.borders.min_border_m, policy=self.policy.model_dump(),
                          interpretation="Suspected activity only. Shared borders do not establish transmission."),
            clusters=[c.model_dump(mode="json") for c in clusters], events=tracker.events[event_offset:],
        )
        if state is not None:
            state["tracker"] = tracker
            tracker.events.clear()
        reason = ("MISSING_GEOGRAPHY" if missing else "INCOMPLETE_SPATIAL_CONTEXT"
                  if any(r["properties"]["uncertain"] for r in rows) else None)
        status = EngineStatus(status="partial" if reason else "ok", reason=reason)
        return Outcome(tuple(clusters), status, (document,))
