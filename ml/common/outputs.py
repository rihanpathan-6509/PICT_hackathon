"""Typed engine results. The service does not assign persistence IDs."""
from datetime import timedelta
from math import isclose
from typing import Annotated, Literal, get_args

from pydantic import Field, JsonValue, StrictBool, model_validator

from .core import (
    Amount, Contract, Count, Day, DistrictId, Engine, EventDay, FacilityId,
    Identifier, Ratio, Status, Version,
)
from .inputs import Beds, DistrictDay, Evidence, Snapshot

Severity = Literal["none", "watch", "high", "critical"]
Priority = Literal["low", "medium", "high", "urgent"]


class Alert(DistrictDay):
    alert_id: Identifier | None = None
    priority_tier: Literal["high", "watch", "none", "unscored"] | None = None
    anomaly_score: Ratio | None
    level: Severity
    candidate: StrictBool
    evidence: tuple[Evidence, ...]
    model_version: Version


class History(Contract):
    date: EventDay
    completeness: Ratio | None


class ReportingResult(DistrictDay):
    expected_reports: Count | None
    received_reports: Count | None
    completeness: Ratio | None
    timeliness: Ratio | None
    blind_spot: StrictBool | None
    affected_facility_ids: tuple[FacilityId, ...]
    history: tuple[History, ...]

    @model_validator(mode="after")
    def ratios(self):
        if (not self.expected_reports or self.received_reports is None) and self.completeness is not None:
            raise ValueError("undefined completeness")
        if self.expected_reports is not None and self.received_reports is not None:
            if self.received_reports > self.expected_reports:
                raise ValueError("received exceeds expected")
            if self.completeness is not None and not isclose(
                self.completeness, self.received_reports / self.expected_reports
            ):
                raise ValueError("inconsistent completeness")
        if not self.received_reports and self.timeliness is not None:
            raise ValueError("undefined timeliness")
        if any(point.date > self.date for point in self.history):
            raise ValueError("future reporting history")
        return self


class Cluster(Contract):
    cluster_id: Identifier | None = None
    district_ids: tuple[DistrictId, ...] = Field(min_length=1)
    watch_district_ids: tuple[DistrictId, ...]
    start_date: EventDay
    end_date: EventDay
    severity: Severity

    @model_validator(mode="after")
    def dates(self):
        if self.end_date < self.start_date or set(self.district_ids).intersection(self.watch_district_ids):
            raise ValueError("invalid cluster")
        return self


class ForecastPoint(Contract):
    target_date: Day
    predicted_cases: Amount | None
    lower: Amount | None
    upper: Amount | None

    @model_validator(mode="after")
    def interval(self):
        if self.lower is not None or self.upper is not None:
            if None in (self.lower, self.upper, self.predicted_cases) or not (
                self.lower <= self.predicted_cases <= self.upper
            ):
                raise ValueError("invalid interval")
        return self


class CaseForecast(Contract):
    district_id: DistrictId
    target_definition: str
    model_version: Version
    points: tuple[ForecastPoint, ...] = Field(max_length=14)


class ResourcePoint(Contract):
    target_date: Day
    resource_type: Identifier
    projected_demand: Amount | None
    available_capacity: Amount | None
    gap: Amount | None
    unit: str

    @model_validator(mode="after")
    def balance(self):
        if self.projected_demand is None or self.available_capacity is None:
            if self.gap is not None:
                raise ValueError("unknown gap")
        elif self.gap is None or not isclose(self.gap, max(0, self.projected_demand - self.available_capacity)):
            raise ValueError("gap inconsistent with capacity")
        return self


class ResourceForecast(Contract):
    district_id: DistrictId
    observed: Beds
    forecasts: tuple[ResourcePoint, ...]


class Forecasts(Contract):
    case_forecasts: tuple[CaseForecast, ...]
    resource_forecasts: tuple[ResourceForecast, ...]

    def validate_horizon(self, origin, days):
        for series in self.case_forecasts + self.resource_forecasts:
            points = series.points if isinstance(series, CaseForecast) else series.forecasts
            seen = set()
            for point in points:
                key = point.target_date, getattr(point, "resource_type", None)
                if key in seen or not origin < point.target_date <= origin + timedelta(days=days):
                    raise ValueError("duplicate or invalid forecast target")
                seen.add(key)


class Risk(Contract):
    district_id: DistrictId
    risk_index: Annotated[Amount, Field(le=100)] | None
    reliability: Ratio | None
    investigation_priority: Priority
    evidence: tuple[Evidence, ...]
    model_version: Version


class Allocation(Contract):
    district_id: DistrictId
    requested_units: Count
    allocated_units: Count
    unmet_units: Count

    @model_validator(mode="after")
    def balance(self):
        if self.allocated_units + self.unmet_units != self.requested_units:
            raise ValueError("allocation does not balance")
        return self


class Recommendation(Contract):
    status: Literal["proposed"]
    allocations: tuple[Allocation, ...]
    unmet_demand: Count
    constraints: dict[str, JsonValue]

    @model_validator(mode="after")
    def total(self):
        if sum(r.unmet_units for r in self.allocations) != self.unmet_demand:
            raise ValueError("invalid unmet demand")
        return self


class EngineStatus(Contract):
    status: Status
    reason: Identifier | None = None

    @model_validator(mode="after")
    def explain(self):
        if self.status != "ok" and not self.reason:
            raise ValueError("missing status reason")
        return self


class InferenceResult(Snapshot):
    model_versions: dict[Engine, Version | None]
    engine_statuses: dict[Engine, EngineStatus]
    quality_flags: tuple[Identifier, ...]
    pulse: tuple[Alert, ...]
    echo: tuple[ReportingResult, ...]
    nexus: tuple[Cluster, ...]
    horizon: Forecasts
    prism: tuple[Risk, ...]
    shield: tuple[Recommendation, ...]

    @model_validator(mode="after")
    def consistency(self):
        for name in get_args(Engine):
            if name not in self.engine_statuses or name not in self.model_versions:
                raise ValueError("missing engine metadata")
            payload = getattr(self, name)
            if name == "horizon":
                payload = payload.case_forecasts + payload.resource_forecasts
            if self.engine_statuses[name].status == "unavailable":
                if payload:
                    raise ValueError("unavailable output must be empty")
            elif not self.model_versions[name]:
                raise ValueError("available output needs model version")
        if self.data_mode == "mock" and "ILLUSTRATIVE_MOCK_DATA" not in self.quality_flags:
            raise ValueError("missing mock flag")
        if any(r.date > self.origin for r in self.pulse + self.echo) or any(
            r.end_date > self.origin for r in self.nexus
        ):
            raise ValueError("future observation")
        for row in self.pulse + self.prism:
            if any(e.observed_at > self.as_of_timestamp for e in row.evidence):
                raise ValueError("future evidence")
        self.validate_horizon(14)
        return self

    def validate_horizon(self, days: int):
        self.horizon.validate_horizon(self.origin, days)
