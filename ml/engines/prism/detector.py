"""Fuse one pinned snapshot. No cached district state, labels or persistence writes."""
from datetime import timedelta
from statistics import fmean

from ml.common.inputs import Evidence
from ml.common.outputs import EngineStatus, Risk
from ml.engines.pulse.detector import normalize
from ml.inference.registry import Outcome, unavailable
from .scoring import CHANNELS, PRIORITIES, Policy, band, combine, review

DAY = timedelta(days=1)
SEVERITIES = ("none", "watch", "high", "critical")
CAPACITIES = {"total_beds", "general_beds", "icu_beds", "medical_staff", "diagnostics", "supply_stock"}


def unique(rows):
    by_id = {}
    for row in rows:
        if row.district_id in by_id:
            raise ValueError("ambiguous district result")
        by_id[row.district_id] = row
    return by_id


def preparedness(origin, features, series, resources):
    """Use a fixed seven-day window in both v1 response sizes."""
    future = {origin + h*DAY for h in range(1, 8)}
    growth = peak = None
    if series and features and features.cases_mean_7 is not None:
        values = [p.predicted_cases for p in series.points if p.target_date in future]
        if len(values) == 7 and None not in values:
            baseline = features.cases_mean_7
            growth = (fmean(values) - baseline) / (baseline + 1)
    if resources:
        gaps = [((p.gap / p.projected_demand) if p.projected_demand else 0.,
                 p.target_date, p.resource_type)
                for p in resources.forecasts if p.target_date in future
                and p.resource_type in CAPACITIES and p.gap is not None]
        if gaps:
            peak = min(gaps, key=lambda item: (-item[0], item[1], item[2]))
    return growth, peak


def spatial(district, clusters, properties, status, policy):
    if status == "unavailable" or properties.get("geography") == "missing":
        return None, "unknown", None
    links = []
    for cluster in clusters:
        member = district in cluster.district_ids
        if member or district in cluster.watch_district_ids:
            strength = policy.cluster_strength[SEVERITIES.index(cluster.severity)]
            if member and len(set(cluster.district_ids)) == 1:
                strength = 0.  # The district cannot corroborate itself.
            if not member:
                strength *= policy.watch_factor
            links.append((member, strength, cluster.cluster_id or ""))
    if links:
        member, strength, ref = max(links)
        return strength, "member" if member else "watch", ref or None
    if status != "ok" and (not properties or properties.get("uncertain", True)):
        return None, "unknown", None
    return 0., "outside", None


def local_channels(features, pulse, spatial_score, policy):
    clinical = lab = environment = None
    if features:
        if (not features.cases_missing and features.reporting_completeness
                and pulse and pulse.anomaly_score is not None):
            scores = [e.value for e in pulse.evidence
                      if e.metric in ("ewma_score", "window_score") and e.engine == "pulse"]
            if len(scores) == 1:
                clinical = scores[0]
        if not features.lab_missing and features.positivity_input is not None:
            lab = normalize(features.positivity_input, policy.positivity_bounds)
        if features.rainfall_prior_14_mean is not None and features.humidity_pct is not None:
            environment = (normalize(features.rainfall_prior_14_mean, policy.rain_bounds_mm)
                           + normalize(features.humidity_pct, policy.humidity_bounds_pct)) / 2
    return dict(clinical=clinical, laboratory=lab, spatial=spatial_score, environmental=environment)


class Prism:
    def __init__(self, policy=None):
        self.policy = policy or Policy.load()

    def __call__(self, request, upstream):
        day, policy = request.origin, self.policy
        echo, pulse, nexus, horizon = (upstream[k] for k in ("echo", "pulse", "nexus", "horizon"))
        if echo.status.reason in ("LEDGER_MISMATCH", "REPORTING_CONTEXT_MISMATCH"):
            return unavailable("prism", echo.status.reason)
        if pulse.status.status == "unavailable":
            return unavailable("prism", "PULSE_UNAVAILABLE")
        if any(row.date > day or any(e.observed_at > request.as_of_timestamp for e in row.evidence)
               for row in pulse.data) or any(c.end_date > day for c in nexus.data):
            return unavailable("prism", "FUTURE_EVIDENCE")
        alerts = unique(a for a in pulse.data if a.date == day)
        today = unique(o for o in request.observations if o.date == day)
        findings = unique(r for r in echo.context if r.date == day)
        cases = unique(horizon.data.case_forecasts)
        resources = unique(horizon.data.resource_forecasts)
        clusters = [c for c in nexus.data if c.end_date == day]
        geography = {}
        if nexus.context:
            document = nexus.context[0]
            meta = document["metadata"]
            if (meta["simulation_run_id"], meta["inference_run_id"], meta["data_mode"],
                    meta["snapshot_version"], meta["as_of_timestamp"]) != (
                    request.simulation_run_id, request.inference_run_id, request.data_mode,
                    request.snapshot_version, request.as_of_timestamp.isoformat()):
                return unavailable("prism", "SPATIAL_CONTEXT_MISMATCH")
            geography = {r["id"]: r["properties"] for r in document["features"]}

        rows, partial = [], False
        for district in sorted({o.district_id for o in request.observations}):
            f = today[district].features if district in today else None
            alert, finding = alerts.get(district), findings.get(district)
            ref = f"{request.simulation_run_id}/{request.inference_run_id}/{district}/{day}"
            for source in (alert, finding):
                if source and any(e.source_ref != ref or e.observed_at != request.as_of_timestamp
                                  for e in source.evidence):
                    return unavailable("prism", "EVIDENCE_CONTEXT_MISMATCH")
            reliability = finding.metrics.reliability if finding else None
            blind = finding.blind_spot if finding else None
            backlog = finding.backlog_spike if finding else None
            candidate = alert.candidate if alert and alert.anomaly_score is not None else None
            score, role, cluster_id = spatial(district, clusters, geography.get(district, {}),
                                              nexus.status.status, policy)
            values = local_channels(f, alert, score, policy)
            index, mass, points, missing = combine(values, policy)
            category = band(index, policy)
            forecast = cases.get(district)
            growth, peak = preparedness(day, f, forecast, resources.get(district))
            pressure = peak[0] if peak else None
            priority, reasons = review(policy, category, candidate=candidate, reliability=reliability,
                                       blind=blind, backlog=backlog, growth=growth,
                                       pressure=pressure, watch=role == "watch")
            if missing or None in (index, reliability, growth, pressure):
                partial = True

            evidence = []

            def add(metric, value, unit, *, engine="prism", version=policy.version):
                evidence.append(Evidence(engine=engine, metric=metric, value=value, unit=unit,
                                         observed_at=request.as_of_timestamp, source_ref=ref,
                                         model_version=version))

            add("risk_category", category, "band")
            add("evidence_coverage", mass, "fraction")
            add("missing_channels", ",".join(missing) or None, "channels")
            add("review_actions", ",".join(reasons), "suggested checks")
            for name, weight in zip(CHANNELS, policy.weights, strict=True):
                add(name + "_score", values[name], "index")
                add(name + "_weight", weight, "nominal fraction")
                add(name + "_contribution", points[name], "index points")
            if alert:
                add("pulse_candidate", candidate, "flag", engine="pulse", version=alert.model_version)
                add("pulse_anomaly", alert.anomaly_score, "index", engine="pulse", version=alert.model_version)
            add("observed_positivity", f.positivity_input if f and not f.lab_missing else None, "fraction")
            add("rainfall_prior_14_mean", f.rainfall_prior_14_mean if f else None, "mm/day")
            add("humidity_pct", f.humidity_pct if f else None, "percent")
            add("spatial_role", role, "role")
            add("cluster_id", cluster_id, "reference")
            add("blind_spot", blind, "flag")
            add("backlog_spike", backlog, "flag")
            add("reliability", reliability, "Echo index")
            add("growth_7d", growth, "smoothed relative change")
            add("peak_unmet_fraction", pressure, "fraction")
            add("bottleneck", peak[2] if pressure else None, "resource")
            add("bottleneck_date", peak[1].isoformat() if pressure else None, "target date")
            add("feature_version", request.feature_version, "version")
            add("config_version", request.config_version, "version")
            if forecast:
                add("forecast_version", forecast.model_version, "version")
            if finding and finding.reports:
                received = max((r.received_at for r in finding.reports if r.received_at), default=None)
                latest = max((r.accepted_at for r in finding.reports if r.accepted_at), default=None)
                if any(t and t > request.as_of_timestamp for t in (received, latest)):
                    return unavailable("prism", "FUTURE_EVIDENCE")
                add("last_received_at", received.isoformat() if received else None, "UTC")
                add("last_accepted_at", latest.isoformat() if latest else None, "UTC")
            rows.append(Risk(district_id=district, risk_index=index, reliability=reliability,
                             investigation_priority=priority, evidence=evidence, model_version=policy.version))

        rows.sort(key=lambda r: (-PRIORITIES.index(r.investigation_priority),
                                 -(r.risk_index if r.risk_index is not None else -1), r.district_id))
        status = (EngineStatus(status="partial", reason="INCOMPLETE_EVIDENCE") if partial
                  else EngineStatus(status="ok"))
        return Outcome(tuple(rows), status)
