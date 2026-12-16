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
export const queries = {
  'bridge/progress': z.strictObject({ ...common, target_id: key }),
  'bridge/audit': z.strictObject({
    ...common,
    ...paged,
    target_type: z.enum(['investigation', 'allocation_plan']),
    target_id: key,
  }),
  'simulation-runs': z.strictObject({}),
  districts: z.strictObject({ ...filter, geometry: z.enum(['true', 'false']).optional() }),
  facilities: z.strictObject({ ...common, ...district, ...paged }),
  overview: z.strictObject(filter),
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
export const payloads = {
  hospital: z.strictObject(fields('fever_visits suspected_dengue_visits admissions discharges')),
  lab: z.strictObject({
    test_order_id: key.nullable(),
    confirmation_event_id: key.nullable(),
    ...fields('valid_tests positive_tests'),
  }),
  resources: z.strictObject(fields('staffed_beds occupied_beds dengue_occupied_beds stock_units')),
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
    .refine((b) => {
      const p = b.payload;
      const counts = Object.entries(p)
        .filter(([k]) => !k.endsWith('_id'))
        .map(([, v]) => v);
      const exceeds = (a, b) => a != null && b != null && a > b;
      return (
        b.period_start <= b.period_end &&
        (!b.is_nil || counts.every((n) => n === 0)) &&
        !exceeds(p.positive_tests, p.valid_tests) &&
        !exceeds(p.dengue_occupied_beds, p.occupied_beds) &&
        !exceeds(p.occupied_beds, p.staffed_beds) &&
        (channel !== 'lab' ||
          ((!p.valid_tests || p.test_order_id) && (!p.positive_tests || p.confirmation_event_id)))
      );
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
export const commands = {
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
