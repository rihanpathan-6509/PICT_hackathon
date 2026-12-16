"""Causal district-day assembly. Each call reconstructs a single immutable cutoff."""
from collections import defaultdict, deque
from datetime import date, timedelta
from math import cos, sin, tau
from statistics import fmean, pstdev

from ml.common.core import DataError, Settings
from ml.common.inputs import (
    MAX_DAYS, Features, InferenceRequest, Observation, Reporting, Resources, Snapshot,
)
from .sources import load_table, read_manifest


def unique(rows, key, *, allow_retries=False):
    result = {}
    for row in rows:
        k = key(row)
        if k in result:
            if allow_retries and result[k] == row:
                continue
            raise DataError("duplicate source key")
        result[k] = row
    return result


def latest_accepted(revisions, cutoff):
    """Preserve NIL. Missing report IDs have no visible accepted revision."""
    latest = {}
    for row in unique(revisions, lambda r: (r.report_id, r.revision)).values():
        if row.accepted_at is None or row.accepted_at > cutoff:
            continue
        old = latest.get(row.report_id)
        if old is None or old.revision < row.revision:
            latest[row.report_id] = row
    return latest


def _reporting(schedule, accepted, snapshot):
    due = defaultdict(list)
    for row in schedule:
        if row.eligible and row.due_at <= snapshot.as_of_timestamp and row.date <= snapshot.origin:
            due[row.key].append(row)
    result = {}
    for key, expected in due.items():
        missing = [r for r in expected if r.report_id not in accepted]
        on_time = sum(accepted[r.report_id].accepted_at <= r.due_at
                      for r in expected if r.report_id in accepted)
        result[key] = Reporting(
            district_id=key[0], date=key[1], expected_reports=len(expected),
            received_reports=len(expected) - len(missing), on_time_reports=on_time,
            backlog=len(missing), affected_facility_ids=tuple(sorted({r.facility_id for r in missing})),
        )
    return result


def _window(values, district, day, days):
    return [values.get((district, day - timedelta(days=n))) for n in range(1, days + 1)]


def _mean(values):
    return fmean(values) if values and None not in values else None


def _features(key, pop, neighbors, cases, rain, burden, fever, lab, weather, report):
    district, day = key
    history = _window(cases, district, day, 28)
    previous_rain = _window(rain, district, day, 14)
    count = cases.get(key)
    recent, previous = _mean(history[:7]), _mean(history[7:14])
    growth = None if recent is None or previous is None else (recent - previous) / (previous + 1)
    baseline = _mean(history)
    std = pstdev(history) if baseline is not None else None
    positive = (lab.positive_tests / lab.valid_tests
                if lab and lab.valid_tests and lab.positive_tests is not None else None)
    coverage = report.received_reports / report.expected_reports if report and report.expected_reports else None
    adjacent = [burden[(n, day)] for n in sorted(neighbors) if (n, day) in burden]
    angle = tau * (day.timetuple().tm_yday - 1) / day.replace(month=12, day=31).timetuple().tm_yday
    return Features(
        case_count_input=count, fever_input=fever, positivity_input=positive,
        cases_missing=int(count is None), fever_missing=int(fever is None), lab_missing=int(positive is None),
        reporting_completeness=coverage, cases_lag_1=history[0], cases_lag_7=history[6],
        cases_mean_7=recent, cases_mean_28=baseline, cases_std_28=std,
        case_growth_smoothed=growth,
        seasonal_deviation_z=(count - baseline) / std if count is not None and std else None,
        cases_per_100k=burden.get(key), rainfall_mm=rain.get(key),
        temperature_c=weather.temperature_c if weather else None,
        humidity_pct=weather.humidity_pct if weather else None,
        rainfall_prior_14_mean=_mean(previous_rain), rainfall_lag_14=previous_rain[-1],
        season_sin=sin(angle), season_cos=cos(angle), neighbor_mean_cases_per_100k=_mean(adjacent),
        population=pop,
    )


FEATURE_VERSION = "district-day-v2"
LOOKBACK = 28
DAY = timedelta(days=1)


class FeaturePipeline:
    """Replay one versioned run. Each source release enters the visible state once.

    Use origin_rows for training or one incremental step. request also supplies
    historical context, revised only through the requested cutoff.
    """

    def __init__(self, manifest_path, settings: Settings | None = None):
        self.settings = settings or Settings.load()
        if self.settings.feature_version != FEATURE_VERSION:
            raise DataError("unsupported feature definition")
        self.manifest = read_manifest(manifest_path)
        self.cutoff = None

        def rows(name):
            spec = self.manifest.tables[name]
            for row in load_table(manifest_path.parent, name, spec):
                if hasattr(row, "simulation_run_id") and (
                    row.simulation_run_id != self.manifest.simulation_run_id
                    or row.data_mode != self.manifest.data_mode
                ):
                    raise DataError(f"{name}: mixed run or mode")
                if name != "districts" and hasattr(row, "district_id") and row.district_id not in self.districts:
                    raise DataError(f"{name}: unknown district")
                yield row

        self.districts = unique(rows("districts"), lambda r: r.district_id)
        if not 1 <= len(self.districts) <= 36:
            raise DataError("invalid district master")
        facilities = unique(rows("facilities"), lambda r: r.facility_id)
        self.adjacency = tuple(unique(rows("adjacency"), lambda r: r).values())
        self.neighbors = defaultdict(set)
        for edge in self.adjacency:
            if edge.neighbor_district_id not in self.districts:
                raise DataError("unknown neighbor")
            self.neighbors[edge.district_id].add(edge.neighbor_district_id)
            self.neighbors[edge.neighbor_district_id].add(edge.district_id)

        schedule = unique(rows("schedule"), lambda r: r.report_id, allow_retries=True)
        self.scheduled = defaultdict(list)
        for r in schedule.values():
            if r.facility_id not in facilities or facilities[r.facility_id].district_id != r.district_id:
                raise DataError("facility outside district")
            if r.eligible and facilities[r.facility_id].active(r.date):
                self.scheduled[r.date].append(r)
        self.revisions = defaultdict(list)
        for r in unique(rows("revisions"), lambda r: (r.report_id, r.revision), allow_retries=True).values():
            if r.report_id not in schedule:
                raise DataError("unscheduled report")
            self.revisions[schedule[r.report_id].date].append(r)

        self.pending = {}
        self.visible = {}
        for name in ("surveillance", "weather", "lab", "resources"):
            releases = unique(rows(name), lambda r: (r.key, r.available_at))
            self.pending[name] = deque(sorted(releases.values(), key=lambda r: r.available_at))
            self.visible[name] = {}
        self.cases, self.rain, self.burden = {}, {}, {}
        self.by_day = defaultdict(set)

    def snapshot(self, cutoff, inference_run_id):
        return Snapshot(simulation_run_id=self.manifest.simulation_run_id,
                        data_mode=self.manifest.data_mode, feature_version=FEATURE_VERSION,
                        as_of_timestamp=cutoff, inference_run_id=inference_run_id)

    def _advance(self, snapshot):
        if snapshot != self.snapshot(snapshot.as_of_timestamp, snapshot.inference_run_id):
            raise DataError("snapshot does not match run, mode or feature version")
        if not 2016 <= snapshot.origin.year <= 2025:
            raise DataError("outside prototype scope")
        if self.cutoff and snapshot.as_of_timestamp < self.cutoff:
            raise DataError("cutoffs must be nondecreasing, open a fresh replay for earlier dates")
        self.cutoff = snapshot.as_of_timestamp
        # Keep enough warm-up dates for the oldest row of a full inference request.
        earliest = snapshot.origin - (MAX_DAYS - 1 + LOOKBACK) * DAY
        for old in list(self.by_day):
            if old < earliest:
                for key in self.by_day.pop(old):
                    for index in (*self.visible.values(), self.cases, self.rain, self.burden):
                        index.pop(key, None)
        for name, pending in self.pending.items():
            while pending and pending[0].available_at <= self.cutoff:
                row = pending.popleft()
                if row.date < earliest:
                    continue
                self.visible[name][row.key] = row
                self.by_day[row.date].add(row.key)
                if name == "surveillance":
                    self.cases[row.key] = row.reported_cases
                    pop = self.districts[row.district_id].population
                    if pop and row.reported_cases is not None:
                        self.burden[row.key] = row.reported_cases * 100000 / pop
                    else:
                        self.burden.pop(row.key, None)
                elif name == "weather":
                    self.rain[row.key] = row.rainfall_mm

    def _reports(self, day, snapshot):
        accepted = latest_accepted(self.revisions.get(day, ()), snapshot.as_of_timestamp)
        return _reporting(self.scheduled.get(day, ()), accepted, snapshot)

    def _observation(self, key, report):
        district, _ = key
        surveillance = self.visible["surveillance"].get(key)
        features = _features(
            key, self.districts[district].population, self.neighbors[district],
            self.cases, self.rain, self.burden, surveillance.fever_cases if surveillance else None,
            self.visible["lab"].get(key), self.visible["weather"].get(key), report,
        )
        flags = []
        if features.cases_missing or features.fever_missing or features.lab_missing:
            flags.append("MISSING_INPUTS")
        if features.reporting_completeness is None or features.reporting_completeness < 1:
            flags.append("INCOMPLETE_REPORTING")
        if features.cases_mean_28 is None:
            flags.append("INSUFFICIENT_HISTORY")
        if features.rainfall_prior_14_mean is None:
            flags.append("INCOMPLETE_RAIN_HISTORY")
        return Observation(district_id=district, date=key[1], features=features, quality_flags=flags)

    def origin_rows(self, snapshot: Snapshot):
        """One immutable observation per district for the cutoff's local calendar day."""
        self._advance(snapshot)
        reports = self._reports(snapshot.origin, snapshot)
        return tuple(self._observation((d, snapshot.origin), reports.get((d, snapshot.origin)))
                     for d in sorted(self.districts))

    def model_inputs(self, snapshot: Snapshot, max_age_days=1):
        """Optional model-only carry-forward. Never feeds the operational history."""
        if not 1 <= max_age_days <= LOOKBACK:
            raise DataError("imputation lookback must be between 1 and 28 days")
        output = []
        for row in self.origin_rows(snapshot):
            values = row.features.model_dump()
            missing = {field for field in ("case_count_input", "fever_input", "positivity_input")
                       if values[field] is None}
            flags = list(row.quality_flags)
            for lag in range(1, max_age_days + 1):
                if not missing or row.date - lag * DAY < date(2016, 1, 1):
                    break
                prior = self._observation((row.district_id, row.date - lag * DAY), None).features
                for field in sorted(missing):
                    value = getattr(prior, field)
                    if value is not None:
                        values[field] = value
                        missing.remove(field)
                        flags.append(f"IMPUTED_{field.upper()}")
            output.append(Observation(district_id=row.district_id, date=row.date,
                                      features=Features(**values), quality_flags=flags))
        return tuple(output)

    def request(self, snapshot: Snapshot, snapshot_version: str, horizon_days=7, history_days=MAX_DAYS):
        if not 1 <= history_days <= MAX_DAYS:
            raise DataError("history_days must be between 1 and 366")
        self._advance(snapshot)
        start = max(date(2016, 1, 1), snapshot.origin - (history_days - 1) * DAY)
        reports = {}
        for offset in range((snapshot.origin - start).days + 1):
            reports.update(self._reports(start + offset * DAY, snapshot))
        # A future-only release must never reveal the start of a district's series.
        first = {d: snapshot.origin for d in self.districts}
        for table in (*self.visible.values(), reports):
            for district, day in table:
                first[district] = min(first[district], max(day, start))
        observations = []
        for district in sorted(first):
            for offset in range((snapshot.origin - first[district]).days + 1):
                key = district, first[district] + offset * DAY
                observations.append(self._observation(key, reports.get(key)))
        capacity = self.visible["resources"]
        return InferenceRequest(
            **snapshot.model_dump(), snapshot_version=snapshot_version,
            config_version=self.settings.config_version, horizon_days=horizon_days,
            observations=observations, adjacency=self.adjacency,
            reporting=[reports[k] for k in sorted(reports)],
            resources=[Resources(**capacity[k].model_dump(include=set(Resources.model_fields)))
                       for k in sorted(capacity) if k[1] >= start],
        )


def build_request(manifest_path, snapshot: Snapshot, snapshot_version: str,
                  horizon_days=7, settings: Settings | None = None) -> InferenceRequest:
    """Backward-compatible one-shot adapter. Reuse FeaturePipeline for repeated cutoffs."""
    return FeaturePipeline(manifest_path, settings).request(snapshot, snapshot_version, horizon_days)
