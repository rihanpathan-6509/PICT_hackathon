"""Reporting reliability, context and replayable alert transitions."""
from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from datetime import date, timedelta
from math import isclose

from ml.common.core import Contract, DataError, DistrictId, IST, Day, Ratio
from ml.common.inputs import Evidence
from ml.common.outputs import EngineStatus, History, ReportingResult, Severity
from ml.inference.registry import Outcome, unavailable
from .metrics import Fact, Metrics, Policy, ledger_day, measure, measure_facts

DAY = timedelta(days=1)
LEVELS = ("none", "watch", "high", "critical")


class Finding(Contract):
    district_id: DistrictId
    date: Day
    metrics: Metrics
    facilities: dict[str, Metrics]
    reports: tuple[Fact, ...]
    prior_completeness: Ratio | None
    blind_spot: bool | None
    severity: Severity
    backlog_spike: bool
    corroborated: bool
    lifecycle: str
    notification_key: str | None
    evidence: tuple[Evidence, ...]


@dataclass
class Episode:
    opened: date | None = None
    peak: int = 0
    clear: int = 0

    def step(self, day, blind, rank, recovery_days):
        if blind is None:
            self.clear = 0
            return "paused" if self.opened else "unknown"
        if not blind:
            if not self.opened:
                return "quiet"
            self.clear += 1
            if self.clear < recovery_days:
                return "recovering"
            self.opened, self.peak, self.clear = None, 0, 0
            return "resolved"
        self.clear = 0
        if not self.opened:
            self.opened, self.peak = day, rank
            return "opened"
        if rank > self.peak:
            self.peak = rank
            return "escalated"
        return "continuing"


def assess(policy, metrics, prior, f, released):
    """Only reporting failures trigger blind spots. Clinical context adds urgency."""
    m = metrics
    flags = []
    if m.completeness is not None and m.completeness < policy.minimum_completeness:
        flags.append("LOW_COVERAGE")
    if m.timeliness is not None and m.timeliness < policy.minimum_timeliness:
        flags.append("LATE")
    if m.field_completeness is not None and m.field_completeness < policy.minimum_fields:
        flags.append("PARTIAL_FIELDS")
    if prior is not None and m.completeness is not None and prior - m.completeness >= policy.drop - 1e-10:
        flags.append("HISTORICAL_DROP")
    if m.reliability is not None and m.reliability < policy.minimum_reliability:
        flags.append("LOW_RELIABILITY")
    elevated = bool(f and not f.cases_missing and f.seasonal_deviation_z is not None
                    and f.seasonal_deviation_z >= policy.case_z)
    positive = bool(f and not f.lab_missing and f.positivity_input is not None
                    and f.positivity_input >= policy.positivity)
    nearby = bool(f and f.neighbor_mean_cases_per_100k is not None
                  and f.neighbor_mean_cases_per_100k >= policy.neighbor_per_100k)
    late = m.timeliness is not None and 1 - m.timeliness >= policy.late_spike_fraction
    spike = elevated and (late or released > 0)
    if spike:
        flags.append("POSSIBLE_BACKLOG_SPIKE")
    blind = bool(flags) if m.reliability is not None else None
    rank = 0
    if blind:
        rank = 3 if m.reliability < policy.critical_below else 2 if m.reliability < policy.high_below else 1
        rank = min(3, rank + int(elevated or positive or nearby))
    return blind, rank, spike, elevated and positive and not spike, flags, (elevated, positive, nearby)


class Echo:
    """Stateless for a given snapshot. Optional ledger is read-only and server selected."""
    def __init__(self, policy=None, pipeline=None):
        self.policy = policy or Policy.load()
        self.pipeline = pipeline

    def analyze(self, request):
        p, ledger = self.policy, self.pipeline
        observed = {r.key: r.features for r in request.observations}
        reports = {r.key: r for r in request.reporting}
        districts = sorted({d for d, _ in observed})
        first = min(day for _, day in (*observed, *reports))
        if ledger:
            manifest = ledger.manifest
            if (manifest.simulation_run_id != request.simulation_run_id
                    or manifest.data_mode != request.data_mode or set(districts) - set(ledger.districts)):
                raise DataError("wrong Echo ledger context")
        states = defaultdict(Episode)
        prior_days = defaultdict(deque)
        released = Counter()
        findings, outputs = [], []
        for i in range((request.origin - first).days + 1):
            day = first + i * DAY
            grouped = ledger_day(ledger, day, request.as_of_timestamp) if ledger else {}
            for district in districts:
                key = district, day
                r, f = reports.get(key), observed.get(key)
                facts = grouped.get(district, ())
                facilities = {}
                if ledger:
                    by_facility = defaultdict(list)
                    for fact in facts:
                        by_facility[fact.facility_id].append(fact)
                        if fact.delay_hours:
                            arrival = fact.accepted_at.astimezone(IST).date()
                            if arrival > day:
                                released[district, arrival] += 1
                    facilities = {k: measure_facts(p, items) for k, items in by_facility.items()}
                    m = measure_facts(p, facts)
                    if (r is None and facts) or (r and (
                        (r.expected_reports, r.received_reports, r.on_time_reports) !=
                        (m.expected, m.received, m.on_time) or
                        (r.backlog is not None and r.backlog != m.backlog) or
                        set(r.affected_facility_ids) != {x.facility_id for x in facts if not x.accepted_at}
                    )):
                        raise DataError("ledger differs from submitted snapshot")
                elif r:
                    m = measure(p, r.expected_reports, r.received_reports, r.on_time_reports,
                                backlog=r.backlog, affected=r.affected_facility_ids)
                else:
                    m = measure(p, None, None, None)
                if f and f.reporting_completeness is not None and m.completeness is not None:
                    if not isclose(f.reporting_completeness, m.completeness, abs_tol=1e-6):
                        raise DataError("feature and reporting completeness differ")
                history = prior_days[district]
                while history and (day - history[0].date).days > p.history_days:
                    history.popleft()
                known = [h.completeness for h in history if h.completeness is not None]
                prior = sum(known) / len(known) if len(known) >= p.minimum_history else None
                blind, rank, spike, corroborated, reasons, context = assess(p, m, prior, f, released[key])
                state = states[district]
                transition = state.step(day, blind, rank, p.recovery_days)
                notice = None
                if transition in ("opened", "escalated"):
                    notice = f"echo/{request.data_mode}/{request.simulation_run_id}/{district}/{state.opened}/{rank}"
                signals = (
                    ("expected", m.expected, "reports"), ("accepted", m.received, "reports"),
                    ("backlog", m.backlog, "reports"), ("late_prior_releases", released[key] if ledger else None, "reports"),
                    ("completeness", m.completeness, "fraction"), ("timeliness", m.timeliness, "fraction"),
                    ("on_time_coverage", m.on_time_coverage, "fraction"),
                    ("field_completeness", m.field_completeness, "fraction"),
                    ("prior_completeness", prior, "fraction"), ("reliability", m.reliability, "index"),
                    ("elevated_cases", context[0], "flag"), ("high_positivity", context[1], "flag"),
                    ("nearby_burden", context[2], "flag"), ("reasons", ",".join(reasons) or None, "flags"),
                )
                evidence = tuple(Evidence(
                    engine="echo", metric=k, value=v, unit=u, model_version=p.version,
                    observed_at=request.as_of_timestamp,
                    source_ref=f"{request.simulation_run_id}/{request.inference_run_id}/{district}/{day}",
                ) for k, v, u in signals)
                findings.append(Finding(
                    district_id=district, date=day, metrics=m, facilities=facilities, reports=facts,
                    prior_completeness=prior, blind_spot=blind, severity=LEVELS[rank],
                    backlog_spike=spike, corroborated=corroborated, lifecycle=transition,
                    notification_key=notice, evidence=evidence,
                ))
                if day == request.origin:
                    outputs.append(ReportingResult(
                        district_id=district, date=day, expected_reports=m.expected,
                        received_reports=m.received, completeness=m.completeness,
                        timeliness=m.timeliness, blind_spot=blind,
                        affected_facility_ids=m.affected, history=tuple(history),
                    ))
                history.append(History(date=day, completeness=m.completeness))
        return tuple(outputs), tuple(findings)

    def __call__(self, request, upstream):
        try:
            data, context = self.analyze(request)
        except DataError:
            return unavailable("echo", "LEDGER_MISMATCH" if self.pipeline else "REPORTING_CONTEXT_MISMATCH")
        status = EngineStatus(status="ok")
        if any(row.expected_reports is None or (row.expected_reports and row.received_reports is None)
               for row in data):
            status = EngineStatus(status="partial", reason="MISSING_REPORTING_CONTEXT")
        return Outcome(data, status, context)


def unique_notifications(findings):
    seen = set()
    for finding in findings:
        key = finding.notification_key
        if key and key not in seen:
            seen.add(key)
            yield finding
