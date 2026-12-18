"""Deterministic district-set lineage, scoped to one chronological replay."""
import tomllib
from dataclasses import dataclass
from datetime import date, timedelta

import networkx as nx
from pydantic import Field, StrictInt, model_validator

from ml.common.core import Amount, Contract, Ratio, ROOT, Version
from .graph import digest

DAY = timedelta(days=1)


class Policy(Contract):
    version: Version
    window_days: StrictInt = Field(ge=1, le=366)
    min_members: StrictInt = Field(ge=1, le=36)
    high_members: StrictInt = Field(ge=1, le=36)
    critical_members: StrictInt = Field(ge=1, le=36)
    high_score: Ratio
    critical_score: Ratio
    watch_burden_per_100k: Amount
    low_reliability: Ratio

    @model_validator(mode="after")
    def ordered(self):
        if self.high_members >= self.critical_members or self.high_score >= self.critical_score:
            raise ValueError("unordered severity thresholds")
        return self

    @classmethod
    def load(cls, path=ROOT / "configs/models/nexus.toml"):
        return cls(**tomllib.loads(path.read_text(encoding="utf-8")))

    def severity(self, size, peak):
        if size >= self.critical_members or peak >= self.critical_score:
            return "critical"
        if size >= self.high_members or peak >= self.high_score:
            return "high"
        return "watch"


@dataclass(frozen=True)
class Episode:
    key: str
    start: date
    members: frozenset[str]
    paused: bool = False


class Tracker:
    """One instance per run, mode, graph, policy and fixed district scope."""
    def __init__(self, graph, scope, policy):
        self.graph = graph
        self.scope = scope
        self.policy = policy
        self.day = None
        self.recent = {}
        self.episodes = {}
        self.events = []

    def _event(self, kind, episode, related=()):
        self.events.append(dict(date=self.day.isoformat(), event=kind, cluster_id=episode.key,
                                members=sorted(episode.members), related_ids=sorted(related)))

    def step(self, day, signals):
        if self.day is not None and day != self.day + DAY:
            raise ValueError("advance one local day at a time including missing days")
        seen = {}
        for s in signals:
            if s.date != day or s.district_id not in self.graph:
                raise ValueError("signal outside day or scope")
            if s.candidate and s.anomaly_score is None:
                raise ValueError("unscored candidate")
            if seen.setdefault(s.district_id, s) != s:
                raise ValueError("conflicting duplicate signal")
        self.day = day
        self.recent = {d: s for d, s in self.recent.items()
                       if (day - s.date).days < self.policy.window_days}
        self.recent.update({d: s for d, s in seen.items() if s.candidate})
        known = {d for d, s in seen.items() if s.anomaly_score is not None}
        active = self.graph.subgraph(self.recent)
        groups = sorted(tuple(sorted(g)) for g in nx.connected_components(active)
                        if len(g) >= self.policy.min_members)
        parents = {g: [] for g in groups}
        children = {k: [] for k in self.episodes}
        pairs = []
        for key, old in self.episodes.items():
            for group in groups:
                common = len(old.members.intersection(group))
                if common:
                    parents[group].append(key)
                    children[key].append(group)
                    pairs.append((-common, old.paused, old.start, key, group))
        # A parent and a child can inherit at most one identity each.
        assigned, used = {}, set()
        for _, _, _, key, group in sorted(pairs):
            if key not in used and group not in assigned:
                assigned[group] = key
                used.add(key)
        current = {}
        ids = {}
        for group in groups:
            old = self.episodes.get(assigned.get(group))
            key = old.key if old else "nx-" + digest([self.scope, day.isoformat(), group])[:24]
            ids[group] = key
            item = Episode(key, old.start if old else day, frozenset(group))
            current[key] = item
            if not old:
                self._event("formed", item, parents[group])
            elif old.paused:
                self._event("resumed", item)
            if len(parents[group]) > 1:
                self._event("merged", item, parents[group])
            if old and item.members > old.members:
                self._event("expanded", item)
            elif old and item.members != old.members and len(children[key]) == 1:
                self._event("contracted" if item.members < old.members else "changed", item)
        for key, old in self.episodes.items():
            links = [ids[g] for g in children[key]]
            if len(links) > 1:
                self._event("split", old, links)
            if links:
                if key not in used:
                    self._event("absorbed", old, links)
                continue
            unknown = old.members - known
            if unknown:
                # No positive evidence left in the window. Keep identity off-map
                # until a fresh hit or a scored clear observation is available.
                current[key] = Episode(key, old.start, unknown, True)
                if not old.paused:
                    self._event("paused", old)
            else:
                self._event("resolved", old)
        self.episodes = current
        return tuple(current[ids[g]] for g in groups)
