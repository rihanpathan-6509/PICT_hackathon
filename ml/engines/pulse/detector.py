"""Causal replay within one observed snapshot. No mutable state across requests."""
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import date, timedelta
from math import sqrt
from statistics import pstdev

from ml.baselines.pulse import fixed, rolling
from ml.common.inputs import Evidence
from ml.common.outputs import Alert, EngineStatus
from ml.inference.registry import Outcome, unavailable
from .model import BLOCKING_FLAGS, PulseModel, vector

DAY = timedelta(days=1)
LEVELS = ("none", "watch", "high", "critical")


def normalize(value, bounds):
    lo, hi = bounds
    return min(1., max(0., (value - lo) / (hi - lo)))


def ewma(history, alpha):
    """History must be chronological and end strictly before the scoring day."""
    mean = float(history[0])
    for value in history[1:]:
        mean += alpha * (value - mean)
    return mean


def quality(row, report, policy, echo=None):
    if row is None or row.features.cases_missing:
        return "MISSING_CASES"
    f = row.features
    if BLOCKING_FLAGS.intersection(row.quality_flags):
        return "BACKLOG_OR_DELAY"
    if f.reporting_completeness is None or f.reporting_completeness < policy.min_completeness:
        return "LOW_COVERAGE"
    if report:
        if not report.expected_reports or not report.received_reports:
            return "NO_ACCEPTED_REPORTS"
        if report.received_reports / report.expected_reports < policy.min_completeness:
            return "LOW_COVERAGE"
        if report.backlog is not None and report.backlog / report.expected_reports > policy.max_backlog_fraction:
            return "BACKLOG"
        if report.on_time_reports is not None and report.on_time_reports / report.received_reports < policy.min_timeliness:
            return "LATE_REPORTS"
    if echo and echo.backlog_spike:
        return "POSSIBLE_BACKLOG_SPIKE"
    return None


@dataclass
class Episode:
    """Replayable episode state, scoped to one run and district."""
    streak: int = 0
    clear: int = 0
    opened: date | None = None
    peak: int = 0

    def step(self, day, score, z, policy):
        if score is None:
            self.streak = self.clear = 0
            return "none", False, "paused" if self.opened else "unscored"
        if z < policy.min_z or score < policy.watch:
            self.streak = 0
            if not self.opened:
                return "none", False, "quiet"
            self.clear += 1
            if self.clear < policy.clear_days:
                return "none", False, "cooling"
            self.opened, self.peak, self.clear = None, 0, 0
            return "none", False, "resolved"
        self.clear = 0
        self.streak += 1
        rank = 3 if score >= policy.critical else 2 if score >= policy.high else 1
        if not self.opened and self.streak < policy.persistence_days and z < policy.immediate_z:
            return "watch", False, "pending"
        if not self.opened:
            self.opened, transition = day, "opened"
        else:
            transition = "escalated" if rank > self.peak else "continuing"
        self.peak = max(self.peak, rank)
        return LEVELS[rank], True, transition


@dataclass(frozen=True)
class DailySignal:
    district_id: str
    date: date
    anomaly_score: float | None
    level: str
    candidate: bool
    priority_tier: str | None = None


def priority_tier(candidate, score, cases, positive_days):
    """Triage an existing candidate independently of episode severity."""
    if score is None:
        return "unscored"
    if not candidate:
        return "none"
    if score >= .8 and cases is not None and cases >= 1 and positive_days >= 5:
        return "high"
    return "watch"


def _district(model, district, rows, reports, echo, request):
    policy = model.policy
    forest = model.forests.get(district)
    reasons = {day: quality(row, reports.get(day), policy, echo.get(day))
               for day, row in rows.items()}
    # A corroborated observed excess can be screened even when coverage is low.
    # Do not treat such a day as a reliable baseline or scale up its count.
    qualified = set()
    for day, finding in echo.items():
        report = reports.get(day)
        if (reasons.get(day) in ("LOW_COVERAGE", "BACKLOG") and finding.corroborated
                and report and report.received_reports and finding.metrics.timeliness is not None
                and finding.metrics.timeliness >= policy.min_timeliness):
            qualified.add(day)
            reasons[day] = None
    # Batch independent per-row IF evaluations without fitting or ranking this request.
    matrix = {}
    for day, row in sorted(rows.items()):
        if day > model.train_end and not reasons[day]:
            values = vector(row.features)
            if values is not None:
                matrix[day] = values
    raw = {}
    if forest is not None and matrix:
        raw = dict(zip(matrix, -forest.score_samples(list(matrix.values())), strict=True))

    history = deque()
    episode = Episode()
    positive_dates = deque()
    signals_by_day = []
    first = min(rows)
    for offset in range((request.origin - first).days + 1):
        day = first + offset * DAY
        while history and (day - history[0][0]).days > policy.history_days:
            history.popleft()
        row = rows.get(day)
        while positive_dates and (day - positive_dates[0]).days >= 7:
            positive_dates.popleft()
        if row and not row.features.lab_missing and (row.features.positivity_input or 0) > 0:
            positive_dates.append(day)
        reason = reasons.get(day, "MISSING_DAY")
        count = None if reason else row.features.case_count_input
        prior = [value for _, value in history]
        ready = len(prior) >= policy.min_history and (day - history[-1][0]).days <= policy.max_gap_days
        if day > model.train_end:
            mean = ewma(prior, policy.alpha) if ready else None
            scale = max(policy.scale_floor, sqrt(mean), pstdev(prior)) if ready else None
            z = (count - mean) / scale if ready and count is not None else None
            stat = normalize(z, policy.ewma_bounds) if z is not None else None
            isolation = normalize(raw[day], policy.forest_bounds) if day in raw else None
            # Optional sustained count signal. Keep the reference period disjoint.
            window = getattr(policy, "count_window", 0)
            window_used = False
            if window and ready and count is not None:
                recent = [v for d, v in history if (day-d).days < window] + [count]
                reference = [v for d, v in history if (day-d).days >= window]
                if len(recent) >= max(2, window-1) and len(reference) >= policy.min_history:
                    mean = sum(reference) / len(reference)
                    scale = max(policy.scale_floor, sqrt(mean), pstdev(reference))
                    z = (sum(recent) - mean*len(recent)) / (scale*sqrt(len(recent)))
                    stat = normalize(z, policy.ewma_bounds)
                    window_used = True
            score = None
            if not reason:
                if forest is None:
                    reason = "NO_DISTRICT_MODEL"
                elif not ready:
                    reason = "INSUFFICIENT_HISTORY"
                elif isolation is None and window_used:
                    score = stat
                elif isolation is None:
                    reason = "MISSING_FOREST_INPUT"
                else:
                    score = ((policy.ewma_weight * stat + policy.forest_weight * isolation)
                             / (policy.ewma_weight + policy.forest_weight))
            level, candidate, transition = episode.step(day, score, z, policy)
            tier = priority_tier(candidate, score, count, len(positive_dates))
            if day < request.origin:
                signals_by_day.append(DailySignal(district, day, score, level, candidate, tier))
        # Only the next day is allowed to see today's observed count.
        if day == request.origin:
            break
        if count is not None and day not in qualified:
            history.append((day, count))

    f = row.features if row else None
    report = reports.get(day)
    finding = echo.get(day)
    # Keep a stable key across repeated snapshots. Express owns persistent delivery.
    notify = transition in ("opened", "escalated")
    notice_key = (f"{request.data_mode}/{request.simulation_run_id}/{district}/"
                  f"{episode.opened}/{transition}/{level}" if notify else None)
    signals = (
        ("reported_cases", f.case_count_input if f and not f.cases_missing else None, "cases/day"),
        ("fever", f.fever_input if f and not f.fever_missing else None, "cases/day"),
        ("positivity", f.positivity_input if f and not f.lab_missing else None, "fraction"),
        ("positive_lab_days_7d", len(positive_dates), "days"),
        ("priority_tier", tier, "category"),
        ("reporting_completeness", f.reporting_completeness if f else None, "fraction"),
        ("backlog", report.backlog if report else None, "reports"),
        ("quality", reason or ("CORROBORATED_LOW_COVERAGE" if day in qualified else "ELIGIBLE"), "status"),
        ("echo_reliability", finding.metrics.reliability if finding else None, "index"),
        ("echo_blind_spot", finding.blind_spot if finding else None, "flag"),
        ("echo_backlog_spike", finding.backlog_spike if finding else None, "flag"),
        ("echo_severity", finding.severity if finding else None, "reporting severity"),
        ("history_days", len(prior), "days"),
        ("window_prior" if window_used else "ewma_prior", mean, "cases/day"), ("scale", scale, "cases/day"),
        ("count_window_days", window if window_used else 0, "days"),
        ("window_z" if window_used else "ewma_z", z, "standardized excess"),
        ("window_score" if window_used else "ewma_score", stat, "index"),
        ("forest_raw", raw.get(day), "isolation"), ("forest_score", isolation, "index"),
        ("fixed_baseline", fixed(count, policy), "flag"),
        ("rolling_baseline", rolling(count, prior, policy) if ready else None, "flag"),
        ("consecutive_days", episode.streak, "days"), ("lifecycle", transition, "state"),
        ("episode_start", episode.opened.isoformat() if episode.opened else None, "local date"),
        ("notify", notify, "flag"), ("notification_key", notice_key, "key"),
    )
    evidence = tuple(Evidence(
        engine="pulse", metric=key, value=value, unit=unit, observed_at=request.as_of_timestamp,
        source_ref=f"{request.simulation_run_id}/{request.inference_run_id}/{district}/{day}",
        model_version=model.version,
    ) for key, value, unit in signals)
    return Alert(district_id=district, date=day, anomaly_score=score, level=level,
                 candidate=candidate, priority_tier=tier, evidence=evidence, model_version=model.version), signals_by_day


def unique_notifications(results):
    """Yield the first opening or escalation per stable key in a replay stream."""
    seen = set()
    for result in results:
        for alert in result.pulse:
            key = next((e.value for e in alert.evidence if e.metric == "notification_key"), None)
            if key and key not in seen:
                seen.add(key)
                yield key, alert


class Pulse:
    def __init__(self, model: PulseModel):
        self.model = model

    def __call__(self, request, upstream):
        model = self.model
        if (request.simulation_run_id, request.data_mode, request.feature_version, request.config_version) != (
            model.run, model.mode, model.feature_version, model.config_version
        ):
            return unavailable("pulse", "MODEL_CONTEXT_MISMATCH")
        if request.origin <= model.train_end:
            return unavailable("pulse", "TRAINING_OVERLAP")
        rows, reports, echo = defaultdict(dict), defaultdict(dict), defaultdict(dict)
        for row in request.observations:
            rows[row.district_id][row.date] = row
        for report in request.reporting:
            reports[report.district_id][report.date] = report
        context = upstream.get("echo")
        if context and context.status.reason == "LEDGER_MISMATCH":
            return unavailable("pulse", "LEDGER_MISMATCH")
        if context:
            for result in context.context:
                echo[result.district_id][result.date] = result
        if not set(rows).intersection(model.forests):
            return unavailable("pulse", "NO_DISTRICT_MODEL")
        alerts, history = zip(*(_district(model, d, rows[d], reports[d], echo[d], request)
                                for d in sorted(rows)), strict=True)
        if any(a.anomaly_score is None for a in alerts):
            status = EngineStatus(status="partial", reason="UNSCORED_DISTRICT")
        elif not context or context.status.status == "unavailable":
            status = EngineStatus(status="partial", reason="ECHO_UNAVAILABLE")
        elif context.status.status == "partial":
            status = EngineStatus(status="partial", reason="ECHO_PARTIAL")
        else:
            status = EngineStatus(status="ok")
        return Outcome(alerts, status, tuple(s for series in history for s in series))
