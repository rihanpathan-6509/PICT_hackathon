"""Compare proposals for the same pool and eligible districts."""
from ml.engines.prism.scoring import PRIORITIES


def compare(baseline, proposal, risks, policy):
    weights = dict(zip(PRIORITIES, policy.weights))
    ranks = {r.district_id: weights[r.investigation_priority] for r in risks}
    if baseline.constraints != proposal.constraints or any(
        len(set(a.district_id for a in p.allocations)) != len(p.allocations)
        for p in (baseline, proposal)
    ) or {a.district_id:a.requested_units for a in baseline.allocations} != {
            a.district_id:a.requested_units for a in proposal.allocations}:
        raise ValueError("incompatible plans")
    budget = proposal.constraints["available_units"] - proposal.constraints["minimum_reserve"]

    def score(p):
        used = sum(a.allocated_units for a in p.allocations)
        if used > budget:
            raise ValueError("reserve breached")
        return dict(unmet=p.unmet_demand, deployed=used, utilization=used/budget if budget else None,
                    weighted_unmet=sum(ranks[a.district_id]*a.unmet_units for a in p.allocations))

    a, b = score(baseline), score(proposal)
    return dict(proportional=a, priority=b, weighted_reduction=a["weighted_unmet"]-b["weighted_unmet"])
