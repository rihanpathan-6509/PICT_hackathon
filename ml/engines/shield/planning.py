"""Single-pool integer allocation and scoped investigation proposals."""
import tomllib
from math import floor
from pathlib import Path

import networkx as nx
from pydantic import Field, PositiveInt, model_validator

from ml.common.core import ROOT, Contract, Count, DistrictId, Ratio, Version
from ml.common.outputs import Allocation, Recommendation, Priority
from ml.engines.prism.scoring import PRIORITIES


class Policy(Contract):
    version: Version
    weights: tuple[PositiveInt, PositiveInt, PositiveInt, PositiveInt]
    equity_fraction: Ratio
    max_case_multiplier: float = Field(ge=1)
    cache_size: PositiveInt = Field(le=256)

    @model_validator(mode="after")
    def ordered(self):
        if sorted(set(self.weights)) != list(self.weights):
            raise ValueError("strictly increasing priority weights required")
        return self

    @classmethod
    def load(cls, path=None):
        with Path(path or ROOT / "configs/models/shield.toml").open("rb") as stream:
            return cls(**tomllib.load(stream))


class Limit(Contract):
    eligible: bool = True
    receiving_capacity: Count | None = None
    transport_capacity: Count | None = None


class Need(Contract):
    district_id: DistrictId
    requested: Count
    priority: Priority
    limit: Limit = Limit()

    @property
    def cap(self):
        if not self.limit.eligible:
            return 0
        return min(x for x in (self.requested, self.limit.receiving_capacity,
                               self.limit.transport_capacity) if x is not None)


def proportional(caps, budget):
    """Hamilton apportionment with exact integer remainders."""
    total = sum(caps.values())
    if not total:
        return dict.fromkeys(caps, 0)
    shares = {d: divmod(min(total, budget)*v, total) for d, v in caps.items()}
    result = {d: q for d, (q, _) in shares.items()}
    order = sorted(caps, key=lambda d: (-shares[d][1], d))
    for d in order[:min(total, budget)-sum(result.values())]:
        result[d] += 1
    return result


def allocate(needs, available, reserve, policy, *, baseline=False):
    rows = sorted(needs, key=lambda r: r.district_id)
    caps = {r.district_id: r.cap for r in rows}
    if (not rows or len(caps) != len(rows) or len(rows) > 36 or type(available) is not int
            or type(reserve) is not int or not 0 <= reserve <= available):
        raise ValueError("invalid demand or pool")
    budget = min(available-reserve, sum(caps.values()))
    fair = proportional(caps, budget)
    used = fair if baseline else {d: floor(n*policy.equity_fraction) for d, n in fair.items()}
    left = budget - sum(used.values())
    for r in sorted(rows, key=lambda r: -PRIORITIES.index(r.priority)):
        d = r.district_id
        take = min(left, r.cap-used[d])
        used[d] += take
        left -= take
    items = [Allocation(district_id=r.district_id, requested_units=r.requested,
                        allocated_units=used[r.district_id], unmet_units=r.requested-used[r.district_id])
             for r in rows]
    return Recommendation(status="proposed", allocations=items, unmet_demand=sum(x.unmet_units for x in items),
                          constraints=dict(available_units=available, minimum_reserve=reserve))


def investigations(risks, teams):
    """Maximum-cardinality matching, then lexicographically prefer earlier review ranks."""
    graph = nx.Graph()
    order = [r.district_id for r in risks if r.investigation_priority != "low"]
    if len(set(order)) != len(order) or len(order) > 36:
        raise ValueError("invalid queue")
    for team in sorted(teams):
        for i, d in enumerate(order):
            if d in teams[team]:
                graph.add_edge(("team", team), ("district", d), weight=1 << (len(order)-i))
    matches = {}
    for a, b in nx.max_weight_matching(graph, maxcardinality=True):
        team, district = (a,b) if a[0]=="team" else (b,a)
        matches[district[1]] = team[1]
    return [dict(district_id=d, proposed_team=matches.get(d),
                 status="proposed" if d in matches else "queued") for d in order]
