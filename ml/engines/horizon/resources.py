"""Scenario accounting for Dataset 5. No patient-level recommendations."""
from collections import defaultdict
from pathlib import Path
from typing import Literal

from pydantic import TypeAdapter, model_validator

from ml.common.core import Contract, Count, DataError, DistrictId, EventDay, Mode, RunId, Timestamp, Day
from ml.common.outputs import ResourceForecast, ResourcePoint
from ml.common.inputs import Beds


class Flow(Contract):
    date: Day
    ward: Literal["general", "icu"] = "general"
    other_admissions: Count = 0
    other_discharges: Count = 0
    other_transfer_in: Count = 0
    other_transfer_out: Count = 0
    dengue_transfer_in: Count = 0
    dengue_transfer_out: Count = 0


class Capacity(Contract):
    simulation_run_id: RunId
    data_mode: Mode
    district_id: DistrictId
    date: EventDay
    available_at: Timestamp
    physical_beds: Count
    operational_beds: Count
    staffed_icu: Count | None = None
    occupied_icu: Count | None = None
    dengue_icu: Count | None = None
    tests_per_day: Count | None = None
    flows: tuple[Flow, ...] = ()

    @model_validator(mode="after")
    def check(self):
        intensive = (self.staffed_icu, self.occupied_icu, self.dengue_icu)
        if self.operational_beds > self.physical_beds:
            raise ValueError("operational beds exceed physical beds")
        if any(v is not None for v in intensive):
            if None in intensive or not self.dengue_icu <= self.occupied_icu <= self.staffed_icu <= self.operational_beds:
                raise ValueError("inconsistent ICU breakdown")
        if len({(f.date, f.ward) for f in self.flows}) != len(self.flows):
            raise ValueError("duplicate flow")
        for f in self.flows:
            if (f.date <= self.date
                    or (f.ward == "icu" and self.staffed_icu is None)):
                raise ValueError("invalid forward plan")
        return self


def load_plans(path):
    if not path:
        return ()
    plans = TypeAdapter(tuple[Capacity, ...]).validate_json(Path(path).read_bytes())
    keys = {(p.simulation_run_id, p.data_mode, p.date, p.district_id, p.available_at) for p in plans}
    if len(keys) != len(plans):
        raise DataError("ambiguous capacity revision")
    return plans


def visible(plans, request, district):
    return max((p for p in plans if p.simulation_run_id == request.simulation_run_id
                and p.data_mode == request.data_mode and p.district_id == district
                and p.date == request.origin and p.available_at <= request.as_of_timestamp),
               key=lambda p: p.available_at, default=None)


class Census:
    """Unconstrained bed need. Cohorts carry remaining days to discharge."""
    def __init__(self, occupied, dengue, beds, los):
        if not 0 <= dengue <= occupied <= beds:
            raise DataError("inconsistent origin census")
        self.other = occupied - dengue
        self.beds = beds
        self.los = los
        self.cohorts = [dengue / los] * los

    def advance(self, admitted, flow):
        self.other += (flow.other_admissions + flow.other_transfer_in
                       - flow.other_discharges - flow.other_transfer_out)
        discharged = self.cohorts.pop(0)
        self.cohorts.append(admitted + flow.dengue_transfer_in)
        leaving = flow.dengue_transfer_out
        for i, value in enumerate(self.cohorts):
            removed = min(leaving, value)
            self.cohorts[i] -= removed
            leaving -= removed
        if self.other < 0 or leaving > 1e-8:
            raise DataError("planned departures exceed census")
        return self.other + sum(self.cohorts), sum(self.cohorts), discharged


def project(series, row, plan, assumptions):
    """Return v1 demand rows plus scenario details. Bed counts include ICU."""
    from .model import DAY
    if not series.points or any(p.predicted_cases is None or
                                p.target_date != series.points[0].target_date + i*DAY
                                for i, p in enumerate(series.points)):
        raise DataError("complete daily forecast required")
    for source in (row, plan):
        if source and (source.district_id != series.district_id
                       or source.date != series.points[0].target_date - DAY):
            raise DataError("capacity outside forecast origin")
    observed = Beds(staffed_beds=row.staffed_beds if row else None,
                    occupied_beds=row.occupied_beds if row else None)
    wards, points, ledger = {}, [], []
    flows = {(f.date, f.ward): f for f in plan.flows} if plan else {}
    split = plan is not None and plan.staffed_icu is not None
    if row and row.staffed_beds is not None:
        if ((row.occupied_beds is not None and row.occupied_beds > row.staffed_beds)
                or (split and plan.staffed_icu > row.staffed_beds)):
            raise DataError("inconsistent staffed capacity")
    if row and plan and row.staffed_beds is not None and row.staffed_beds > plan.operational_beds:
        raise DataError("staffed beds exceed operational beds")
    if row and None not in (row.staffed_beds, row.occupied_beds, row.dengue_occupied_beds):
        if split and assumptions.icu_share is not None:
            wards["icu"] = Census(plan.occupied_icu, plan.dengue_icu, plan.staffed_icu, assumptions.icu_los)
            wards["general"] = Census(row.occupied_beds-plan.occupied_icu,
                                      row.dengue_occupied_beds-plan.dengue_icu,
                                      row.staffed_beds-plan.staffed_icu, assumptions.general_los)
        elif not split:
            wards["all"] = Census(row.occupied_beds, row.dengue_occupied_beds,
                                  row.staffed_beds, assumptions.general_los)
    cumulative = 0.
    for point in series.points:
        day, cases = point.target_date, point.predicted_cases

        def emit(kind, value, capacity, unit):
            gap = None if value is None or capacity is None else max(0., value-capacity)
            points.append(ResourcePoint(target_date=day, resource_type=kind, projected_demand=value,
                                        available_capacity=capacity, gap=gap, unit=unit))

        admitted = cases * assumptions.admission_rate
        emit("admissions", admitted, None, "patients/day")
        emit("diagnostics", cases*assumptions.tests_per_case, plan.tests_per_day if plan else None, "tests/day")
        if not wards:
            continue
        total = dengue = served = discharges = 0.
        for ward, census in wards.items():
            fraction = 1. if not split else (assumptions.icu_share if ward == "icu" else 1-assumptions.icu_share)
            flow = flows.get((day, "general" if ward == "all" else ward), Flow(date=day))
            demand, patients, exited = census.advance(admitted*fraction, flow)
            if split:
                emit(ward+"_beds", demand, census.beds, "beds")
            total += demand
            dengue += patients
            served += min(demand, census.beds)
            discharges += exited
        emit("total_beds", total, row.staffed_beds, "beds")
        emit("unmet_beds", max(0., total-served), None, "beds")
        emit("occupancy", served, None, "occupied beds")
        emit("medical_staff", total*assumptions.staff_per_bed, row.available_staff, "staff equivalents")
        cumulative += dengue*assumptions.supply_per_patient_day
        emit("supply_stock", cumulative, row.stock_units, "units through date")
        ledger.append(dict(date=day.isoformat(), dengue_bed_need=dengue, other_bed_need=total-dengue,
                           dengue_discharges=discharges, unmet_beds=total-served))
    by_type = defaultdict(list)
    for p in points:
        by_type[p.resource_type].append(p)
    peaks = {k: max(v, key=lambda p: p.projected_demand).target_date.isoformat() for k,v in by_type.items()}
    shortages = {k: next((p.target_date.isoformat() for p in v if p.gap), None)
                 for k, v in by_type.items() if v[0].available_capacity is not None}
    detail = dict(reference=assumptions.reference, parameters=assumptions.model_dump(mode="json"),
                  peak_dates=peaks, first_shortage_dates=shortages, census=ledger,
                  capacity=plan.model_dump(mode="json") if plan else None,
                  ward_breakdown=bool(wards and split), staffed_beds=observed.staffed_beds)
    return ResourceForecast(district_id=series.district_id, observed=observed, forecasts=points), detail
