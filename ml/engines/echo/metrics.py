"""As-of measurement of the eligible reporting ledger and v1 aggregates."""
import tomllib
from collections import defaultdict
from statistics import fmean

from pydantic import Field, PositiveFloat, PositiveInt, model_validator

from ml.common.core import ROOT, IST, Contract, Count, Day, FacilityId, Identifier, Ratio, Timestamp, Version
from pipelines.feature_engineering.district_day import latest_accepted


class Policy(Contract):
    version: Version
    weights: tuple[PositiveFloat, PositiveFloat, PositiveFloat, PositiveFloat]
    minimum_completeness: Ratio
    minimum_timeliness: Ratio
    minimum_fields: Ratio
    minimum_reliability: Ratio
    high_below: Ratio
    critical_below: Ratio
    history_days: PositiveInt = Field(le=365)
    minimum_history: PositiveInt
    drop: Ratio = Field(gt=0)
    case_z: PositiveFloat
    positivity: Ratio
    neighbor_per_100k: PositiveFloat
    late_spike_fraction: Ratio = Field(gt=0)
    recovery_days: PositiveInt

    @model_validator(mode="after")
    def check(self):
        if self.minimum_history > self.history_days or not (
            self.critical_below < self.high_below < self.minimum_reliability
        ):
            raise ValueError("invalid Echo thresholds")
        return self

    @classmethod
    def load(cls, path=ROOT / "configs/models/echo.toml"):
        with path.open("rb") as stream:
            return cls(**tomllib.load(stream))


def ratio(n, d):
    return n / d if d and n is not None else None


def mean(values):
    known = [x for x in values if x is not None]
    return fmean(known) if known else None


class Fact(Contract):
    report_id: Identifier
    facility_id: FacilityId
    event_date: Day
    due_at: Timestamp
    submitted_at: Timestamp | None
    received_at: Timestamp | None
    accepted_at: Timestamp | None
    revision: Count | None
    status: str
    is_nil: bool | None
    fields: Ratio | None
    presence: dict[str, bool] | None
    submission_delay_hours: float | None
    delay_hours: float | None
    overdue_hours: float | None


class Metrics(Contract):
    expected: Count | None
    received: Count | None
    on_time: Count | None
    completeness: Ratio | None
    timeliness: Ratio | None
    on_time_coverage: Ratio | None
    field_completeness: Ratio | None
    field_rates: dict[str, Ratio]
    field_observations: Count
    backlog: Count | None
    mean_delay_hours: float | None
    max_overdue_hours: float | None
    reliability: Ratio | None
    affected: tuple[FacilityId, ...]


def measure(policy, expected, received, on_time, *, backlog=None, affected=(), facts=()):
    """Weight defined components only. No due reports means no score."""
    c, t, o = ratio(received, expected), ratio(on_time, received), ratio(on_time, expected)
    fields = [r.fields for r in facts if r.fields is not None]
    rates = defaultdict(list)
    for row in facts:
        for key, present in (row.presence or {}).items():
            rates[key].append(int(present))
    field_mean = mean(fields)
    components = [(w, v) for w, v in zip(policy.weights, (c, t, o, field_mean)) if v is not None]
    score = None if c is None else sum(w * v for w, v in components) / sum(w for w, _ in components)
    if backlog is None and c is not None:
        backlog = expected - received
    return Metrics(
        expected=expected, received=received, on_time=on_time, completeness=c, timeliness=t,
        on_time_coverage=o, field_completeness=field_mean, field_observations=len(fields),
        field_rates={k: fmean(v) for k, v in rates.items()}, backlog=backlog,
        mean_delay_hours=mean(r.delay_hours for r in facts),
        max_overdue_hours=max((r.overdue_hours for r in facts if r.overdue_hours is not None), default=None),
        reliability=score, affected=sorted(set(affected)),
    )


def measure_facts(policy, facts):
    accepted = [r for r in facts if r.accepted_at is not None]
    affected = [r.facility_id for r in facts if r.accepted_at is None or r.delay_hours
                or (r.fields is not None and r.fields < policy.minimum_fields)]
    return measure(policy, len(facts), len(accepted), sum(r.delay_hours == 0 for r in accepted),
                   affected=affected, facts=facts)


def ledger_day(pipeline, day, cutoff):
    """A schedule slot counts once, including when several revisions are visible."""
    records = pipeline.revisions.get(day, ())
    accepted = latest_accepted(records, cutoff)
    received = {}
    for r in records:
        if r.received_at <= cutoff and (r.report_id not in received or
                                        received[r.report_id].revision < r.revision):
            received[r.report_id] = r
    grouped = defaultdict(list)
    for slot in pipeline.scheduled.get(day, ()):
        if slot.due_at > cutoff or day > cutoff.astimezone(IST).date():
            continue
        r = accepted.get(slot.report_id)
        seen = r or received.get(slot.report_id)
        if r:
            status = "nil" if r.is_nil else "partial" if r.coverage is not None and r.coverage < 1 else "accepted"
        else:
            status = "missing" if not seen else "rejected" if seen.acceptance_status == "rejected" else "pending"
        hours = ((r.accepted_at if r else cutoff) - slot.due_at).total_seconds() / 3600
        grouped[slot.district_id].append(Fact(
            report_id=slot.report_id, facility_id=slot.facility_id, event_date=day,
            due_at=slot.due_at, submitted_at=seen.submitted_at if seen else None,
            received_at=seen.received_at if seen else None,
            submission_delay_hours=max(0., (seen.submitted_at - slot.due_at).total_seconds()/3600)
            if seen else None,
            accepted_at=r.accepted_at if r else None, revision=seen.revision if seen else None,
            status=status, is_nil=r.is_nil if r else None, fields=r.coverage if r else None,
            presence=r.field_presence if r else None, delay_hours=max(0., hours) if r else None,
            overdue_hours=None if r else hours,
        ))
    return grouped
