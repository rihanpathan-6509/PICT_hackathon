"""One as-of origin, one vector per eligible district, one batched prediction per lead."""
from ml.common.core import DataError, IST
from ml.common.outputs import EngineStatus, CaseForecast, ForecastPoint, Forecasts
from ml.inference.registry import Outcome, unavailable
from .model import DAY, TARGET, vector
from .resources import project, visible


class Horizon:
    def __init__(self, model, plans=(), capacity_error=False):
        self.model = model
        self.plans = plans
        self.capacity_error = capacity_error
        self.importance = {h: model.importance(h) for h in model.regressors}

    def __call__(self, request, upstream):
        m, day = self.model, request.origin
        if (request.simulation_run_id, request.data_mode, request.config_version, request.feature_version) != (
                m.run, m.mode, m.config_version, m.feature_version):
            return unavailable("horizon", "MODEL_CONTEXT_MISMATCH")
        if day <= m.validation_end:
            return unavailable("horizon", "MODEL_NOT_YET_AVAILABLE")
        if request.as_of_timestamp.astimezone(IST).time().isoformat()[:8] != "23:59:59":
            return unavailable("horizon", "DAY_CLOSE_REQUIRED")

        echo, nexus = upstream["echo"], upstream["nexus"]
        if echo.status.reason in {"LEDGER_MISMATCH", "REPORTING_CONTEXT_MISMATCH"}:
            return unavailable("horizon", "REPORTING_CONTEXT_MISMATCH")
        findings = {r.district_id: r for r in echo.context if r.date == day}
        census = {r.district_id: r for r in request.resources if r.date == day}
        today = {r.district_id: r.features for r in request.observations if r.date == day}
        ids, vectors, withheld = [], [], {}
        for district in sorted({r.district_id for r in request.observations}):
            x = vector(today.get(district), m.policy)
            if district not in m.districts:
                withheld[district] = "UNTRAINED_DISTRICT"
            elif x is None:
                withheld[district] = "INSUFFICIENT_OBSERVATIONS"
            else:
                ids.append(district)
                vectors.append(x)
        if not ids:
            return unavailable("horizon", "NO_ELIGIBLE_DISTRICTS")

        leads = range(1, request.horizon_days + 1)
        predictions = {h: m.predict(vectors, h) for h in leads}
        contributions = m.explain(vectors, leads)
        cases, resources, diagnostics = [], [], []
        issues = set()
        if withheld:
            issues.add("DISTRICTS_WITHHELD")
        if any(m.radii[h] is None for h in leads):
            issues.add("INTERVAL_UNAVAILABLE")
        for i, district in enumerate(ids):
            points = []
            for h in leads:
                value = predictions[h][i]
                lower, upper = m.interval(value, h)
                points.append(ForecastPoint(target_date=day+h*DAY, predicted_cases=value,
                                            lower=lower, upper=upper))
            series = CaseForecast(district_id=district, target_definition=TARGET,
                                  model_version=m.version, points=points)
            cases.append(series)
            finding = findings.get(district)
            reliability = finding.metrics.reliability if finding else None
            warnings = []
            if reliability is None or reliability < m.policy.low_reliability or (
                    finding and (finding.blind_spot or finding.backlog_spike)):
                warnings.append("REPORTING_CAUTION")
            clusters = [c for c in nexus.data if c.end_date == day and (
                district in c.district_ids or district in c.watch_district_ids)]
            detail = None
            a = m.policy.resources
            if a is None or a.mode != request.data_mode:
                warnings.append("RESOURCE_ASSUMPTIONS_UNAVAILABLE")
            elif self.capacity_error:
                warnings.append("INVALID_CAPACITY_CONFIGURATION")
            else:
                try:
                    row = census.get(district)
                    plan = visible(self.plans, request, district)
                    forecast, detail = project(series, row, plan, a)
                    resources.append(forecast)
                    if (not detail["census"] or not detail["ward_breakdown"]
                            or plan.tests_per_day is None or row.available_staff is None
                            or row.stock_units is None):
                        warnings.append("INCOMPLETE_CAPACITY")
                except DataError:
                    warnings.append("INVALID_CAPACITY")
            issues.update(warnings)
            diagnostics.append(dict(
                district_id=district, origin=day.isoformat(), warnings=warnings,
                inputs=dict(zip(m.columns, vectors[i], strict=True)),
                contributions=contributions[i],
                reliability=reliability, backlog_spike=finding.backlog_spike if finding else None,
                spatial_status=nexus.status.status,
                clusters=[dict(id=c.cluster_id, severity=c.severity,
                               role="member" if district in c.district_ids else "watch") for c in clusters],
                resources=detail))
        status = (EngineStatus(status="partial", reason=sorted(issues)[0]) if issues
                  else EngineStatus(status="ok"))
        evidence = dict(withheld=withheld, issues=sorted(issues), districts=diagnostics,
                        gain_by_lead={h: self.importance[h] for h in leads},
                        calibration={h: dict(n=m.counts[h][1], radius=m.radii[h]) for h in leads},
                        nominal_coverage=m.policy.coverage, trained_through=m.train_end.isoformat(),
                        calibrated_through=m.validation_end.isoformat())
        return Outcome(Forecasts(case_forecasts=cases, resource_forecasts=resources),
                       status, (evidence,))
