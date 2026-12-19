import { z } from 'zod';
import {
  reportChannel,
  reporterRole,
  scheduleStatus,
  payloads,
  key,
  day,
  count,
  ratio,
  level,
  priority,
  district,
  pinned,
} from './public.js';
import { roles, engines } from '../core/utils.js';
const string = z.string(),
  boolean = z.boolean(),
  nullable = count.nullable(),
  amount = z.number().nonnegative().nullable();
const instant = z.iso.datetime();
const list = (schema) => z.array(schema).max(1000);
const ids = list(key);
const metric = z.union([z.number(), string, boolean, z.null()]);
const evidence = list(
  z.object({
    engine: key,
    metric: key,
    value: metric,
    unit: string.nullable(),
    source_ref: string,
    observed_at: instant,
    model_version: key.nullable(),
  }),
);
const model_version = key.nullable();
const score = {
  risk_index: z.number().min(0).max(100).nullable(),
  reliability: ratio,
  investigation_priority: priority.nullable(),
};
export const risk = z.object({ ...district, ...score, evidence, model_version });
export const alert = z.object({
  ...district,
  alert_id: key,
  date: day,
  anomaly_score: ratio,
  level,
  candidate: boolean,
  evidence,
  model_version,
});
export const cluster = z.object({
  cluster_id: key,
  district_ids: ids,
  watch_district_ids: ids,
  start_date: day,
  end_date: day,
  severity: level,
});
export const point = z
  .object({ target_date: day, predicted_cases: amount, lower: amount, upper: amount })
  .refine(
    (p) =>
      (p.lower === null && p.upper === null) ||
      (p.predicted_cases !== null &&
        p.lower !== null &&
        p.upper !== null &&
        p.lower <= p.predicted_cases &&
        p.predicted_cases <= p.upper),
  );
export const demand = z
  .object({
    target_date: day,
    resource_type: key,
    projected_demand: amount,
    available_capacity: amount,
    gap: amount,
    unit: string,
  })
  .refine((p) =>
    p.projected_demand == null || p.available_capacity == null
      ? p.gap === null
      : p.gap != null && Math.abs(p.gap - Math.max(0, p.projected_demand - p.available_capacity)) < 1e-6,
  );
export const forecast = z.object({
  ...district,
  target_definition: string.nullable(),
  model_version,
  points: list(point),
});
export const resources = z.object({
  ...district,
  observed: z.object({ staffed_beds: nullable, occupied_beds: nullable }),
  forecasts: list(demand),
});
export const reporting = z.object({
  expected_reports: nullable,
  received_reports: nullable,
  completeness: ratio,
  timeliness: ratio,
  blind_spot: boolean.nullable(),
  affected_facility_ids: z.array(key).max(10000),
  history: list(z.object({ date: day, completeness: ratio })),
});
const investigation = z.object({
  investigation_id: key,
  ...district,
  alert_id: key.nullable(),
  status: key,
  assigned_user_id: key,
  version: count,
  evidence_refs: ids,
});
const review = z.object({ review_id: key, target_id: key, status: key, version: count });
const history = z.object({
  review_id: key,
  reviewer_id: key,
  decision: key,
  reason: string,
  target_version: count,
  reviewed_at: instant,
});
const allocation = z.object({
  ...district,
  requested_units: count,
  allocated_units: count,
  unmet_units: count,
});
export const recommendation = z.object({
  status: z.literal('proposed'),
  allocations: list(allocation),
  unmet_demand: count,
  constraints: z.object({ available_units: count, minimum_reserve: count }),
});
export const scenario = z.object({
  baseline: z.record(key, metric),
  result: z.record(key, metric),
  assumptions: z.record(key, z.number()),
  limitations: list(string),
});
const user = z.object({
  user_id: key,
  email: z.email(),
  role: z.enum(roles),
  district_ids: ids,
  facility_ids: ids,
  csrf_token: string,
});
const reportScope = {
  report_id: key,
  facility_id: key,
  ...district,
  period_start: day,
  period_end: day,
  channel: reportChannel,
};
const report = z.object({
  ...reportScope,
  revision: count,
  acceptance_status: key,
  submitted_at: instant,
  received_at: instant,
  accepted_at: instant.nullable(),
  warnings: ids,
  is_nil: boolean,
  late: boolean,
  partial: boolean,
  positivity: ratio,
  source: key,
  batch_id: key.nullable(),
});
const historyRow = report.extend({ payload: z.union(Object.values(payloads)) });
const account = z.object({
  user_id: key,
  email: z.email(),
  role: reporterRole,
  facility_ids: ids,
  district_ids: ids,
  active: boolean,
  version: count,
});
const totals = {
  batch_id: key,
  total_rows: count,
  valid_rows: count,
  invalid_rows: count,
  duplicate_rows: count,
  accepted_rows: count,
  rejected_rows: count,
};

const job = z.object({ job_id: key, status: key, inference_run_id: key });
export const status = z.enum(['ok', 'partial', 'unavailable']);
export const statuses = z.object(
  Object.fromEntries(
    engines.map((e) => [e, z.union([status, z.object({ status, reason: string.nullish() })])]),
  ),
);
const mode = z.enum(['mock', 'simulation']);
export const inference = z.object({
  ...pinned,
  data_mode: mode,
  as_of_timestamp: instant,
  feature_version: key,
  model_versions: z.record(key, model_version),
  engine_statuses: statuses,
  quality_flags: ids,
  pulse: z.array(alert.extend({ alert_id: key.nullish() })).max(36 * 366),
  // A complete Maharashtra replay contains 36 districts x (28 prior days + origin).
  echo: z.array(reporting.extend({ ...district, date: day })).max(36 * 29),
  nexus: list(cluster.extend({ cluster_id: key.nullish() })),
  horizon: z.object({ case_forecasts: list(forecast), resource_forecasts: list(resources) }),
  prism: list(risk),
  shield: list(recommendation),
});
const change = z.object({ target_id: key, status: key, version: count });
const delivery = allocation.extend({
  dispatched_units: count,
  received_units: count,
  pending_dispatch: count,
  in_transit: count,
});
const movement = change.extend({ ...district, dispatched_units: count, received_units: count });
const surveillance = list(
  z.object({
    date: day,
    reported_cases: nullable,
    fever_cases: nullable,
    suspected_dengue_visits: nullable.optional(),
    dengue_admissions: nullable.optional(),
    valid_tests: nullable.optional(),
    positive_tests: nullable.optional(),
    positivity: ratio,
    reporting_completeness: ratio,
  }),
);
export const responses = {
  'reports/schedules': list(
    z.object({
      ...reportScope,
      due_at: instant,
      clock: instant,
      status: scheduleStatus,
      latest_revision: count,
      next_revision: count,
      missing: boolean,
      late: boolean,
      can_submit: boolean,
    }),
  ),
  'reports/history': list(
    z.union([
      historyRow,
      z.object({
        ...reportScope,
        acceptance_status: z.literal('rejected'),
        revision: nullable,
        recorded_at: instant,
        reason: string,
        request_id: key,
      }),
    ]),
  ),
  'reports/template': string,
  'reporting/accounts': list(account),
  'reporting/accounts/save': account,
  'reports/import/preview': z.object({
    ...totals,
    status: z.enum(['ready', 'rejected']),
    expires_at: instant,
    rows: list(
      z.object({
        row: count,
        status: z.enum(['valid', 'invalid', 'duplicate']),
        errors: list(string),
        warnings: ids,
        report_id: key.nullable(),
      }),
    ),
  }),
  'reports/import/confirm': z.object({
    ...totals,
    status: z.literal('confirmed'),
    reports: list(report),
  }),
  'bridge/reassign': change.extend({ assigned_user_id: key }),
  'bridge/revise': change.extend({ allocations: list(allocation), unmet_demand: count }),
  'bridge/dispatch': movement,
  'bridge/receive': movement,
  'bridge/progress': change.extend({
    resource_type: key,
    allocations: list(delivery),
    progress: z.enum([
      'proposed',
      'rejected',
      'awaiting_dispatch',
      'in_transit',
      'partially_received',
      'delivered',
      'no_units',
    ]),
  }),
  'bridge/audit': list(
    z.object({
      allocations: list(allocation).nullable(),
      audit_id: key,
      actor_id: key,
      action: string,
      created_at: instant,
      result: key,
      version: nullable,
      decision: key.nullable(),
      district_id: key.nullable(),
      units: nullable,
      previous_assignee: key.nullable(),
      assigned_user_id: key.nullable(),
    }),
  ),
  health: z.object({ status, db: status, ml_service: status }),
  'auth/login': user,
  'auth/refresh': user,
  'auth/logout': z.object({ status }),
  'auth/me': user,
  'replay/snapshot': z.object({ inference_run_id: key }),
  'simulation-runs': list(
    z.object({
      simulation_run_id: key,
      data_mode: mode,
      start_date: day,
      end_date: day,
      interactive: z.boolean().optional(),
      current_as_of_timestamp: instant.nullable(),
      current_inference_run_id: key.nullable(),
      state_version: count,
    }),
  ),
  districts: list(
    z.object({
      ...district,
      name: string,
      population: nullable,
      geometry: z.object({ type: key, coordinates: z.array(z.unknown()) }).nullable(),
    }),
  ),
  facilities: list(
    z.object({
      facility_id: key,
      ...district,
      name: string,
      facility_type: string,
      location: z.object({ type: key, coordinates: z.array(z.unknown()) }).nullable(),
      synthetic: boolean,
      capabilities: ids,
    }),
  ),
  overview: z.object({
    summary: z.object({
      reported_cases: nullable,
      active_candidate_alerts: nullable,
      blind_spot_districts: nullable,
      high_priority_districts: nullable,
    }),
    districts: list(
      z.object({
        ...district,
        ...score,
        name: string,
        reported_cases: nullable,
        alert_level: level.nullable(),
      }),
    ),
  }),
  'surveillance/:district_id': surveillance,
  dashboard: z.object({
    model_statuses: statuses,
    districts: z
      .array(
        z.object({
          ...district,
          partial: boolean,
          surveillance,
          reporting,
          forecast,
          resources,
          risk,
        }),
      )
      .max(36),
  }),
  alerts: list(alert),
  'reporting/:district_id': reporting,
  clusters: list(cluster),
  'forecast/:district_id': forecast,
  'resources/:district_id': resources,
  'risk/:district_id': risk,
  'data-quality': z.object({
    sources: list(z.object({ source_name: string, version: string, limitations: list(string) })),
    quality_flags: ids,
    coverage: z.object({ districts: count, observed: count }),
    model_statuses: statuses,
  }),
  investigations: list(investigation),
  'investigations/:id': investigation.extend({ reviews: list(history), notes: string }),
  'jobs/:job_id': job.extend({ error_summary: string.nullable() }),
  'reports/hospital': report,
  'reports/lab': report,
  'reports/resources': report,
  'replay/day': job,
  simulate: scenario.extend({ scenario_id: key }),
  allocate: recommendation.extend({ plan_id: key }),
  'investigation/plan': investigation,
  reviews: review,
};
