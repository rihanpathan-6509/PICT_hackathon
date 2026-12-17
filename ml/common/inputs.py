"""Private v1 inference payload. A request is one immutable as-of snapshot."""
from datetime import timedelta
from typing import Annotated

from pydantic import Field, StrictBool, StrictFloat, model_validator

from .core import (
    IST, Amount, Contract, Count, DistrictId, Day, Engine, EventDay, FacilityId, HorizonDays,
    Identifier, Mode, Ratio, RunId, Timestamp, Version,
)

MAX_DAYS = 366
MAX_ROWS = 36 * MAX_DAYS
Flag = Annotated[Count, Field(le=1)]
Cycle = Annotated[StrictFloat, Field(ge=-1, le=1)]


class Features(Contract):
    case_count_input: Count | None
    fever_input: Count | None
    positivity_input: Ratio | None
    cases_missing: Flag
    fever_missing: Flag
    lab_missing: Flag
    reporting_completeness: Ratio | None
    cases_lag_1: Count | None
    cases_lag_7: Count | None
    cases_mean_7: Amount | None
    cases_mean_28: Amount | None
    cases_std_28: Amount | None
    case_growth_smoothed: StrictFloat | None
    seasonal_deviation_z: StrictFloat | None
    cases_per_100k: Amount | None
    rainfall_mm: Amount | None
    temperature_c: StrictFloat | None
    humidity_pct: Annotated[Amount, Field(le=100)] | None
    rainfall_prior_14_mean: Amount | None
    rainfall_lag_14: Amount | None
    season_sin: Cycle | None
    season_cos: Cycle | None
    neighbor_mean_cases_per_100k: Amount | None
    population: Annotated[Count, Field(gt=0)] | None

    @model_validator(mode="after")
    def check_missing(self):
        for value, flag in ((self.case_count_input, self.cases_missing),
                            (self.fever_input, self.fever_missing),
                            (self.positivity_input, self.lab_missing)):
            if value is None and not flag:
                raise ValueError("absent inputs require missing flags")
        return self


FEATURE_ORDER = tuple(Features.model_fields)


class Snapshot(Contract):
    simulation_run_id: RunId
    inference_run_id: RunId
    as_of_timestamp: Timestamp
    data_mode: Mode
    feature_version: Version

    @property
    def origin(self):
        return self.as_of_timestamp.astimezone(IST).date()


class DistrictDay(Contract):
    district_id: DistrictId
    date: EventDay

    @property
    def key(self):
        return self.district_id, self.date


class Observation(DistrictDay):
    features: Features
    quality_flags: tuple[Identifier, ...] = Field(max_length=64)


class Reporting(DistrictDay):
    expected_reports: Count | None
    received_reports: Count | None
    on_time_reports: Count | None
    backlog: Count | None
    affected_facility_ids: tuple[FacilityId, ...] = Field(max_length=10000)

    @model_validator(mode="after")
    def counts(self):
        known = [x for x in (self.expected_reports, self.received_reports, self.on_time_reports)
                 if x is not None]
        if known != sorted(known, reverse=True):
            raise ValueError("on-time <= accepted <= expected required")
        if len(set(self.affected_facility_ids)) != len(self.affected_facility_ids):
            raise ValueError("duplicate facility")
        return self


class Adjacency(Contract):
    district_id: DistrictId
    neighbor_district_id: DistrictId

    @model_validator(mode="after")
    def distinct(self):
        if self.district_id == self.neighbor_district_id:
            raise ValueError("self edge")
        return self


class Beds(Contract):
    staffed_beds: Count | None
    occupied_beds: Count | None


class Resources(Beds, DistrictDay):
    dengue_occupied_beds: Count | None
    available_staff: Count | None
    stock_units: Count | None

    @model_validator(mode="after")
    def occupancy(self):
        if self.dengue_occupied_beds is not None and self.occupied_beds is not None:
            if self.dengue_occupied_beds > self.occupied_beds:
                raise ValueError("dengue occupancy exceeds total")
        return self


class InferenceRequest(Snapshot):
    snapshot_version: Version
    observations: tuple[Observation, ...] = Field(min_length=1, max_length=MAX_ROWS)
    reporting: tuple[Reporting, ...] = Field(max_length=MAX_ROWS)
    adjacency: tuple[Adjacency, ...] = Field(max_length=36 * 35)
    resources: tuple[Resources, ...] = Field(max_length=MAX_ROWS)
    config_version: Version
    horizon_days: HorizonDays

    @model_validator(mode="after")
    def consistent(self):
        districts = {row.district_id for row in self.observations}
        if len(districts) > 36 or not 2016 <= self.origin.year <= 2025:
            raise ValueError("outside prototype scope")
        start = self.origin - timedelta(days=MAX_DAYS - 1)
        for table in (self.observations, self.reporting, self.resources):
            seen = set()
            for row in table:
                if row.key in seen or row.district_id not in districts:
                    raise ValueError("duplicate day or unknown district")
                if not start <= row.date <= self.origin:
                    raise ValueError("outside observed window")
                seen.add(row.key)
        if len(set(self.adjacency)) != len(self.adjacency):
            raise ValueError("duplicate edge")
        for edge in self.adjacency:
            if {edge.district_id, edge.neighbor_district_id} - districts:
                raise ValueError("unknown adjacent district")
        return self

    def flags(self):
        flags = {flag for row in self.observations for flag in row.quality_flags}
        known = {row.key for row in self.observations if not row.features.cases_missing}
        if any((district, self.origin - timedelta(days=n)) not in known
               for district in {r.district_id for r in self.observations} for n in range(1, 29)):
            flags.add("INSUFFICIENT_HISTORY")
        if self.data_mode == "mock":
            flags.add("ILLUSTRATIVE_MOCK_DATA")
        return tuple(sorted(flags))


class Evidence(Contract):
    engine: Engine
    metric: Identifier
    value: StrictFloat | StrictBool | str | None
    unit: str
    source_ref: str
    observed_at: Timestamp
    model_version: Version


class DemandEvidence(Contract):
    district_id: DistrictId
    gap: Amount
    unit: str
    target_date: Day


class ScenarioPoint(Contract):
    target_date: Day
    resource_type: Identifier
    projected_demand: Amount | None
    available_capacity: Amount | None
    gap: Amount | None
    unit: str


class ScenarioEvidence(Contract):
    forecasts: tuple[ScenarioPoint, ...] = Field(min_length=1, max_length=1000)


class PinnedCommand(Contract):
    simulation_run_id: RunId
    inference_run_id: RunId
    data_mode: Mode | None = None


class AllocateRequest(PinnedCommand):
    evidence: tuple[DemandEvidence | Evidence, ...] = Field(default=(), max_length=MAX_ROWS)
    resource_type: Identifier
    available_units: Count
    minimum_reserve: Count

    @model_validator(mode="after")
    def feasible(self):
        if self.minimum_reserve > self.available_units:
            raise ValueError("reserve exceeds available units")
        return self


class SimulateRequest(PinnedCommand):
    evidence: tuple[Evidence, ...] | ScenarioEvidence = ()
    district_id: DistrictId
    horizon_days: HorizonDays
    assumptions: dict[Identifier, StrictFloat] = Field(max_length=64)
