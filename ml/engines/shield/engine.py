"""Stateless preparation and immutable scenario calculations on pinned forecasts."""
from dataclasses import dataclass
from datetime import date, timedelta
from math import ceil, isfinite

from ml.common.core import DataError, Unavailable
from ml.common.outputs import EngineStatus, Forecasts
from ml.engines.horizon.model import Assumptions
from ml.engines.horizon.resources import Capacity, project
from ml.inference.registry import Outcome, unavailable
from .planning import Limit, Need, Policy, allocate

RESOURCES = {"staff": "medical_staff", "stock_units": "supply_stock", "supplies": "supply_stock"}
ADDITIONS = {"additional_staff": "medical_staff", "additional_supplies": "supply_stock",
             "mobile_icu_beds": "icu_beds",
             "additional_tests_per_day": "diagnostics", "additional_staffed_beds": "general_beds"}


@dataclass(frozen=True)
class Snapshot:
    origin: date
    risks: tuple
    forecasts: Forecasts
    census: dict
    details: dict
    policy: Policy

    def demands(self, kind):
        if kind not in RESOURCES:
            raise ValueError("only deployable units are eligible")
        rows = {}
        for series in self.forecasts.resource_forecasts:
            choices = [p for p in series.forecasts if p.resource_type == RESOURCES[kind] and p.gap is not None]
            if choices:
                rows[series.district_id] = min(choices, key=lambda p: p.target_date)
        if not rows or len({p.unit for p in rows.values()}) != 1:
            raise Unavailable("compatible demand unavailable")
        return rows

    def plan(self, kind, available, reserve, limits=None, baseline=False):
        rows = self.demands(kind)
        limits = limits or {}
        if set(limits) - rows.keys():
            raise ValueError("unknown receiving district")
        ranks = {r.district_id:r.investigation_priority for r in self.risks}
        if rows.keys() - ranks.keys():
            raise Unavailable("priority unavailable")
        needs = [Need(district_id=d, requested=ceil(p.gap), priority=ranks[d],
                      limit=limits.get(d, Limit())) for d,p in rows.items()]
        return allocate(needs, available, reserve, self.policy, baseline=baseline)

    def window(self, district, days):
        if days not in (7,14):
            raise ValueError("invalid horizon")
        series = next((s for s in self.forecasts.case_forecasts if s.district_id == district), None)
        resources = next((s for s in self.forecasts.resource_forecasts if s.district_id == district), None)
        if not series or not resources:
            raise Unavailable("district unavailable")
        dates = [self.origin+timedelta(days=i+1) for i in range(days)]
        points = sorted((p for p in series.points if p.target_date in dates), key=lambda p:p.target_date)
        if [p.target_date for p in points] != dates or any(p.predicted_cases is None for p in points):
            raise Unavailable("insufficient horizon")
        demand = tuple(p for p in resources.forecasts if p.target_date in dates)
        if {p.target_date for p in demand} != set(dates):
            raise Unavailable("incomplete resource series")
        return series.model_copy(update={"points":tuple(points)}), demand

    def simulate(self, district, days, assumptions):
        series, demand = self.window(district, days)
        if set(assumptions) - (ADDITIONS.keys() | {"case_multiplier"}):
            raise ValueError("unsupported assumption")
        for k, value in assumptions.items():
            if type(value) not in (int,float) or not isfinite(value) or value < 0:
                raise ValueError("invalid intervention")
            if k != "case_multiplier" and (value > 2**53-1 or int(value) != value):
                raise ValueError("whole additional units required")
        multiplier = assumptions.get("case_multiplier", 1.)
        if multiplier > self.policy.max_case_multiplier:
            raise ValueError("case multiplier outside policy")
        detail = self.details.get(district)
        if not detail:
            raise Unavailable("scenario parameters unavailable")
        row = self.census.get(district)
        plan = Capacity.model_validate(detail["capacity"]) if detail["capacity"] else None
        params = Assumptions.model_validate(detail["parameters"])
        for key, resource in ADDITIONS.items():
            if assumptions.get(key) and sum(p.resource_type==resource and p.gap is not None for p in demand) != days:
                raise Unavailable("missing daily capacity")
        beds = int(assumptions.get("additional_staffed_beds", 0))
        if beds and (not plan or not row or row.staffed_beds is None or row.staffed_beds+beds > plan.operational_beds):
            raise ValueError("staffed bed expansion exceeds operational headroom")
        if row:
            changes = {}
            for field, key in (("available_staff","additional_staff"), ("stock_units","additional_supplies"),
                               ("staffed_beds","additional_staffed_beds")):
                if assumptions.get(key):
                    changes[field] = getattr(row, field)+int(assumptions[key])
            row = row.model_copy(update=changes)
        mobile = int(assumptions.get("mobile_icu_beds", 0))
        if mobile:
            if not plan or plan.staffed_icu is None or not row or row.staffed_beds is None:
                raise Unavailable("mobile ICU comparison requires a ward breakdown")
            # External staffed capacity. It must not create headroom for the general ward.
            plan = Capacity.model_validate(plan.model_dump() | {
                "physical_beds": plan.physical_beds + mobile,
                "operational_beds": plan.operational_beds + mobile,
                "staffed_icu": plan.staffed_icu + mobile,
            })
            row = row.model_copy(update={"staffed_beds": row.staffed_beds + mobile})
        if assumptions.get("additional_tests_per_day"):
            plan = plan.model_copy(update={"tests_per_day":plan.tests_per_day+int(assumptions["additional_tests_per_day"])})
        changed = series.model_copy(update={"points":tuple(
            p.model_copy(update=dict(predicted_cases=p.predicted_cases*multiplier, lower=None, upper=None))
            for p in series.points)})
        try:
            new, _ = project(changed, row, plan, params)
        except DataError as exc:
            raise ValueError("infeasible scenario") from exc
        return dict(baseline=summary(series,demand), result=summary(changed,new.forecasts),
                    assumptions=assumptions, limitations=[
                        *(["Mobile ICU beds assume external equipment and a dedicated team. "
                           "No local beds are converted or staff reassigned."] if mobile else []),
                        "Conditional estimates only. No intervention effectiveness is established.",
                        "Added capacity is assumed ready from day one. No dispatch or approval.",
                        "Resource parameters: "+params.reference, "Policy: "+self.policy.version])


def summary(series, demand):
    result = {"cases":sum(p.predicted_cases for p in series.points)}
    for name, kind in (("staff","medical_staff"), ("stock","supply_stock"), ("tests","diagnostics"),
                       ("general","general_beds"), ("icu","icu_beds"), ("beds","total_beds")):
        points = [p for p in demand if p.resource_type==kind]
        complete = len(points)==len(series.points)
        for suffix, attr in (("gap","gap"), ("demand","projected_demand"), ("capacity","available_capacity")):
            values = [getattr(p,attr) for p in points]
            result[name+"_"+suffix] = max(values) if complete and None not in values else None
    values = [p.projected_demand for p in demand if p.resource_type == "unmet_beds"]
    result["peak_unmet_beds"] = max(values) if len(values) == len(series.points) and None not in values else None
    return result


class Shield:
    def __init__(self, policy):
        self.policy = policy

    def __call__(self, request, upstream):
        horizon, prism = upstream["horizon"], upstream["prism"]
        if not horizon.context or not horizon.data.resource_forecasts or not prism.data:
            return unavailable("shield","PLANNING_INPUTS_UNAVAILABLE")
        details = {d["district_id"]:d["resources"] for d in horizon.context[0]["districts"] if d["resources"]}
        census = {r.district_id:r for r in request.resources if r.date == request.origin}
        snap = Snapshot(request.origin, prism.data, horizon.data, census, details, self.policy)
        # Inference never invents state stock. An explicit command supplies the pool.
        return Outcome((), EngineStatus(status="ok"), (snap,))
