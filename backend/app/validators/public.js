import { z } from 'zod';
export const key = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
export const day = z.iso.date();
export const count = z.int().nonnegative();
export const ratio = z.number().min(0).max(1).nullable();
export const level = z.enum(['none', 'watch', 'high', 'critical']);
export const priority = z.enum(['low', 'medium', 'high', 'urgent']);
export const horizon = z.union([z.literal(7), z.literal(14)]);
export const login = z.strictObject({
  email: z.email().max(254),
  password: z
    .string()
    .min(1)
    .refine((v) => Buffer.byteLength(v) <= 72),
});
export const run = { simulation_run_id: key };
export const pinned = { ...run, inference_run_id: key };
export const district = { district_id: key };
const common = { ...run, inference_run_id: key.optional() };
const paged = {
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};
const filter = { ...common, district_id: key.optional() };
const range = { from: day.optional(), to: day.optional() };
const forecast = z.strictObject({ ...common, horizon_days: z.coerce.number().pipe(horizon).default(7) });
export const reportChannel = z.enum(['hospital', 'lab', 'resources']);
export const reporterRole = z.enum(['hospital_reporter', 'laboratory_reporter']);
const reportFilter = {
  ...run,
  ...paged,
  ...range,
  facility_id: key.optional(),
  district_id: key.optional(),
  channel: reportChannel.optional(),
  report_id: key.optional(),
};
export const scheduleStatus = z.enum(['upcoming', 'due', 'overdue', 'completed', 'partial', 'nil']);
export const queries = {
  'reports/schedules': z.strictObject({ ...reportFilter, status: scheduleStatus.optional() }),
  'reports/history': z.strictObject({
    ...reportFilter,
    outcome: z.enum(['accepted', 'rejected']).default('accepted'),
  }),
  'reports/template': z.strictObject({ channel: reportChannel }),
  'reporting/accounts': z.strictObject({ ...run, ...paged }),
  'bridge/progress': z.strictObject({ ...common, target_id: key }),
  'bridge/audit': z.strictObject({
    ...common,
    ...paged,
    target_type: z.enum(['investigation', 'allocation_plan']),
    target_id: key,
  }),
  'simulation-runs': z.strictObject({}),
  'replay/snapshot': z.strictObject({ ...run, date: day }),
  districts: z.strictObject({ ...filter, geometry: z.enum(['true', 'false']).optional() }),
  facilities: z.strictObject({ ...common, ...district, ...paged }),
  overview: z.strictObject(filter),
  dashboard: z.strictObject({ ...pinned, district_id: key.optional(), page: paged.page }),
  'surveillance/:district_id': z.strictObject({ ...common, ...range }),
  alerts: z.strictObject({ ...filter, ...paged, ...range, level: level.optional() }),
  'reporting/:district_id': z.strictObject({ ...common, ...range }),
  clusters: z.strictObject(filter),
  'forecast/:district_id': forecast,
  'resources/:district_id': forecast,
  'risk/:district_id': z.strictObject(common),
  'data-quality': z.strictObject(common),
  investigations: z.strictObject({
    ...filter,
    ...paged,
    status: z
      .enum(['open', 'investigating', 'confirmed', 'rejected', 'insufficient_evidence'])
      .optional(),
  }),
  'investigations/:id': z.strictObject(common),
  'jobs/:job_id': z.strictObject({ simulation_run_id: key.optional() }),
};
const fields = (names) => Object.fromEntries(names.split(' ').map((k) => [k, count.nullable()]));
const optionalFields = (names) =>
  Object.fromEntries(Object.entries(fields(names)).map(([k, v]) => [k, v.optional()]));
export const payloads = {
  hospital: z.strictObject({
    ...fields('fever_visits suspected_dengue_visits admissions discharges'),
    ...optionalFields('outpatient_visits emergency_visits dengue_admissions referrals deaths'),
  }),
  lab: z.strictObject({
    test_order_id: key.nullable(),
    confirmation_event_id: key.nullable(),
    ...fields('valid_tests positive_tests'),
    test_type: z.enum(['NS1', 'IgM', 'ELISA', 'RT-PCR', 'mixed', 'other']).nullable().optional(),
    ...optionalFields(
      'ns1_tests igm_tests elisa_tests rt_pcr_tests tests_ordered tests_completed negative_tests pending_tests invalid_tests inconclusive_tests',
    ),
  }),
  resources: z.strictObject({
    ...fields('staffed_beds occupied_beds dengue_occupied_beds stock_units'),
    ...optionalFields('physical_beds operational_beds available_staff diagnostic_kits'),
  }),
};
function report(channel) {
  return z
    .strictObject({
      ...run,
      report_id: key,
      revision: count.min(1),
      facility_id: key,
      channel: z.literal(channel),
      period_start: day,
      period_end: day,
      submitted_at: z.iso.datetime(),
      is_nil: z.boolean(),
      payload: payloads[channel],
    })
    .superRefine((b, ctx) => {
      const p = b.payload;
      const issue = (field, message) =>
        ctx.addIssue({
          code: 'custom',
          path: field === 'period_end' ? [field] : ['payload', field],
          message,
        });
      if (b.period_start > b.period_end) issue('period_end', 'Period ends before it starts');
      if (b.is_nil)
        for (const [k, v] of Object.entries(p)) {
          if (k === 'test_type') continue;
          if (k.endsWith('_id') ? v !== null : v !== 0)
            issue(k, 'NIL requires explicit zero counts and no identifiers');
        }
      for (const [a, c] of [
        ['dengue_admissions', 'admissions'],
        ['dengue_occupied_beds', 'occupied_beds'],
        ['staffed_beds', 'operational_beds'],
        ['operational_beds', 'physical_beds'],
        ['staffed_beds', 'physical_beds'],
        ['positive_tests', 'valid_tests'],
        ['negative_tests', 'valid_tests'],
        ['valid_tests', 'tests_completed'],
        ['tests_completed', 'tests_ordered'],
        ['pending_tests', 'tests_ordered'],
        ['valid_tests', 'tests_ordered'],
      ]) {
        if (p[a] != null && p[c] != null && p[a] > p[c]) issue(a, 'Exceeds ' + c);
      }
      if (channel !== 'lab') return;
      if (
        (p.valid_tests ||
          p.tests_ordered ||
          p.tests_completed ||
          p.pending_tests ||
          p.positive_tests ||
          p.negative_tests ||
          p.invalid_tests ||
          p.inconclusive_tests ||
          p.ns1_tests ||
          p.igm_tests ||
          p.elisa_tests ||
          p.rt_pcr_tests) &&
        !p.test_order_id
      )
        issue('test_order_id', 'Order reference required');
      if (p.positive_tests && !p.confirmation_event_id)
        issue('confirmation_event_id', 'Confirmation reference required');
      if (p.confirmation_event_id && !p.positive_tests)
        issue('confirmation_event_id', 'Positive result required');
      const balance = (total, parts) => {
        if (p[total] == null) return;
        const values = parts.map((k) => p[k]);
        const sum = values.reduce((n, v) => n + (v ?? 0), 0);
        if (sum > p[total] || (values.every((v) => v != null) && sum !== p[total]))
          issue(total, 'Inconsistent with ' + parts.join(' + '));
      };
      const validLower = p.valid_tests ?? (p.positive_tests ?? 0) + (p.negative_tests ?? 0);
      const completedLower = validLower + (p.invalid_tests ?? 0) + (p.inconclusive_tests ?? 0);
      if (p.tests_completed != null && completedLower > p.tests_completed)
        issue('tests_completed', 'Results exceed completions');
      if (p.tests_ordered != null && completedLower + (p.pending_tests ?? 0) > p.tests_ordered)
        issue('tests_ordered', 'Results and pending exceed orders');
      balance('valid_tests', ['positive_tests', 'negative_tests']);
      balance('tests_completed', ['valid_tests', 'invalid_tests', 'inconclusive_tests']);
      balance('tests_ordered', ['tests_completed', 'pending_tests']);
      if (p.negative_tests != null && p.positive_tests != null && p.valid_tests == null)
        issue('valid_tests', 'Supply the sum of positive and negative results');
      for (const k of ['ns1_tests', 'igm_tests', 'elisa_tests', 'rt_pcr_tests'])
        if (p[k] != null && p.tests_ordered != null && p[k] > p.tests_ordered)
          issue(k, 'Exceeds orders');
    });
}
const assumptions = z
  .record(
    z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .refine((k) => !['constructor', 'prototype'].includes(k)),
    z.number().nonnegative(),
  )
  .refine((o) => Object.keys(o).length <= 24);
const change = {
  ...pinned,
  target_id: key,
  expected_version: count.min(1),
  reason: z.string().trim().min(1).max(2000),
};
const movement = z.strictObject({ ...change, ...district, units: count.min(1) });
const assignments = z
  .array(key)
  .min(1)
  .max(50)
  .refine((v) => new Set(v).size === v.length);
export const commands = {
  'reporting/accounts/save': z.union([
    z.strictObject({
      ...run,
      email: login.shape.email,
      password: login.shape.password.min(12),
      role: reporterRole,
      facility_ids: assignments,
    }),
    z.strictObject({
      ...run,
      user_id: key,
      expected_version: count.positive(),
      active: z.boolean(),
      facility_ids: assignments,
    }),
  ]),
  'reports/import/preview': z.strictObject({
    ...run,
    channel: reportChannel,
    filename: z
      .string()
      .max(128)
      .regex(/^[a-z0-9_-]+[.]csv$/i),
    csv: z
      .string()
      .min(1)
      .max(32768)
      .refine((s) => Buffer.byteLength(s) <= 32768),
  }),
  'reports/import/confirm': z.strictObject({ ...run, batch_id: key, confirm: z.literal(true) }),
  'bridge/reassign': z.strictObject({ ...change, assigned_user_id: key }),
  'bridge/revise': z.strictObject({
    ...change,
    allocations: z
      .array(z.strictObject({ ...district, allocated_units: count }))
      .min(1)
      .max(36),
  }),
  'bridge/dispatch': movement,
  'bridge/receive': movement,
  'reports/hospital': report('hospital'),
  'reports/resources': report('resources'),
  'reports/lab': report('lab'),
  'replay/day': z.strictObject({ ...run, target_date: day, expected_state_version: count }),
  simulate: z.strictObject({ ...pinned, ...district, horizon_days: horizon, assumptions }),
  allocate: z
    .strictObject({ ...pinned, resource_type: key, available_units: count, minimum_reserve: count })
    .refine((b) => b.minimum_reserve <= b.available_units),
  'investigation/plan': z.strictObject({
    ...pinned,
    ...district,
    alert_id: key.nullable(),
    assigned_user_id: key,
    notes: z.string().max(2000),
  }),
  reviews: z.strictObject({
    ...run,
    inference_run_id: key.optional(),
    target_type: z.enum(['investigation', 'allocation_plan']),
    target_id: key,
    decision: z.enum([
      'investigate',
      'confirm',
      'reject',
      'request_information',
      'reopen',
      'approve',
      'note',
    ]),
    reason: z.string().trim().min(1).max(2000),
    expected_version: count.min(1),
  }),
};
