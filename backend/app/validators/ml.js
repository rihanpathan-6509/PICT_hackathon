import { z } from 'zod';
import { check, engines, features, hash, localDay, shift } from '../core/utils.js';
import { count, day, horizon, ratio } from './public.js';
import { inference } from './dto.js';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
const amount = z.number().nonnegative().nullable();
const featureType = (k) => {
  if (k.endsWith('_missing')) return z.union([z.literal(0), z.literal(1)]);
  if (['case_count_input', 'fever_input', 'cases_lag_1', 'cases_lag_7'].includes(k))
    return count.nullable();
  if (['positivity_input', 'reporting_completeness'].includes(k)) return ratio;
  if (k === 'humidity_pct') return z.number().min(0).max(100).nullable();
  if (k === 'population') return count.positive().nullable();
  if (k.startsWith('season_')) return z.number().min(-1).max(1).nullable();
  if (['temperature_c', 'seasonal_deviation_z', 'case_growth_smoothed'].includes(k))
    return z.number().nullable();
  return amount;
};
export const featureSchema = z
  .strictObject(Object.fromEntries(features.map((k) => [k, featureType(k)])))
  .refine(
    (f) =>
      (f.case_count_input != null || f.cases_missing === 1) &&
      (f.fever_input != null || f.fever_missing === 1) &&
      (f.positivity_input != null || f.lab_missing === 1),
  );
const eventDay = day.refine((d) => d >= '2016-01-01' && d <= '2025-12-31');
const districtDay = { district_id: identifier, date: eventDay };
const n = count.nullable();
const rows = (s) => z.array(s).max(36 * 366);
const report = z
  .strictObject({
    ...districtDay,
    expected_reports: n,
    received_reports: n,
    on_time_reports: n,
    backlog: n,
    affected_facility_ids: z.array(identifier).max(10000),
  })
  .refine((r) => {
    const known = [r.expected_reports, r.received_reports, r.on_time_reports].filter((v) => v !== null);
    return (
      known.every((v, i) => !i || known[i - 1] >= v) &&
      new Set(r.affected_facility_ids).size === r.affected_facility_ids.length
    );
  });
export const inferenceRequest = z
  .strictObject({
    simulation_run_id: identifier,
    inference_run_id: identifier,
    as_of_timestamp: z.iso.datetime(),
    data_mode: z.enum(['simulation', 'mock']),
    feature_version: version,
    config_version: version,
    snapshot_version: version,
    horizon_days: horizon,
    observations: rows(
      z.strictObject({
        ...districtDay,
        features: featureSchema,
        quality_flags: z.array(identifier).max(64),
      }),
    ).min(1),
    reporting: rows(report),
    resources: rows(
      z
        .strictObject({
          ...districtDay,
          staffed_beds: n,
          occupied_beds: n,
          dengue_occupied_beds: n,
          available_staff: n,
          stock_units: n,
        })
        .refine(
          (r) =>
            r.dengue_occupied_beds === null ||
            r.occupied_beds === null ||
            r.dengue_occupied_beds <= r.occupied_beds,
        ),
    ),
    adjacency: z
      .array(z.strictObject({ district_id: identifier, neighbor_district_id: identifier }))
      .max(36 * 35),
  })
  .refine((r) => {
    const end = localDay(r.as_of_timestamp),
      start = shift(end, -365);
    const districts = new Set(r.observations.map((o) => o.district_id));
    if (districts.size > 36 || !eventDay.safeParse(end).success) return false;
    for (const table of [r.observations, r.reporting, r.resources]) {
      const seen = new Set();
      for (const row of table) {
        const key = row.district_id + '/' + row.date;
        if (seen.has(key) || !districts.has(row.district_id) || row.date < start || row.date > end)
          return false;
        seen.add(key);
      }
    }
    const edges = new Set();
    for (const { district_id: a, neighbor_district_id: b } of r.adjacency) {
      if (a === b || !districts.has(a) || !districts.has(b) || edges.has(a + '/' + b)) return false;
      edges.add(a + '/' + b);
    }
    return true;
  });
const engineMap = (value) => z.strictObject(Object.fromEntries(engines.map((e) => [e, value])));
const state = z
  .strictObject({ status: z.enum(['ok', 'partial', 'unavailable']), reason: identifier.nullish() })
  .refine((s) => s.status === 'ok' || !!s.reason);
export const engineMetadata = z.object({
  engine_statuses: engineMap(state),
  model_versions: engineMap(version.nullable()),
});
export const readiness = engineMetadata.extend({ ready: z.boolean() });
export function normalizeResult(raw, input) {
  const fail = (condition) => check(condition, 503, 'Invalid ML snapshot or engine metadata');
  const metadata = engineMetadata.safeParse(raw);
  fail(metadata.success);
  for (const k of ['simulation_run_id', 'inference_run_id', 'data_mode', 'feature_version'])
    fail(raw[k] === input[k]);
  fail(Date.parse(raw.as_of_timestamp) === Date.parse(input.as_of_timestamp));
  const result = inference.safeParse(raw);
  fail(result.success);
  const r = result.data;
  const end = localDay(input.as_of_timestamp);
  const districts = new Set(input.observations.map((row) => row.district_id));
  const valid = (d) => districts.has(d);
  const affected = new Map();
  for (const row of input.reporting) {
    if (!affected.has(row.district_id)) affected.set(row.district_id, new Set());
    for (const id of row.affected_facility_ids) affected.get(row.district_id).add(id);
  }
  if (input.data_mode === 'mock') fail(r.quality_flags.includes('ILLUSTRATIVE_MOCK_DATA'));
  else fail(!r.quality_flags.includes('ILLUSTRATIVE_MOCK_DATA'));
  for (const name of engines) {
    const model = r.model_versions[name];
    const items =
      name === 'horizon' ? [...r.horizon.case_forecasts, ...r.horizon.resource_forecasts] : r[name];
    const missing = r.engine_statuses[name].status === 'unavailable';
    fail(missing ? items.length === 0 : !!model);
    for (const row of items) {
      if (row.district_id) fail(valid(row.district_id));
      if ('model_version' in row) fail(row.model_version === model);
      if (row.date) fail(row.date <= end);
      if (row.history) {
        fail(row.history.every((h) => h.date <= row.date));
        fail(row.affected_facility_ids.every((id) => affected.get(row.district_id)?.has(id)));
      }
      if (row.evidence)
        fail(row.evidence.every((e) => Date.parse(e.observed_at) <= Date.parse(r.as_of_timestamp)));
      if (row.allocations) fail(row.allocations.every((a) => valid(a.district_id)));
      const targets = new Set();
      for (const p of row.points ?? row.forecasts ?? []) {
        const id = p.target_date + '/' + (p.resource_type ?? '');
        fail(!targets.has(id) && p.target_date > end && p.target_date <= shift(end, input.horizon_days));
        targets.add(id);
      }
    }
  }
  // IDs may be omitted by Python. Include the snapshot to isolate repeated cutoffs.
  const stable = (prefix, keys) =>
    prefix + '_' + hash(JSON.stringify([input.inference_run_id, ...keys])).slice(0, 32);
  for (const a of r.pulse) a.alert_id ??= stable('alert', [a.district_id, a.date]);
  for (const c of r.nexus) {
    fail(
      c.district_ids.length &&
        c.start_date <= c.end_date &&
        c.end_date <= end &&
        c.district_ids.every(valid) &&
        c.watch_district_ids.every((d) => valid(d) && !c.district_ids.includes(d)),
    );
    c.cluster_id ??= stable('cluster', [c.start_date, c.end_date, ...[...c.district_ids].sort()]);
  }
  return r;
}
