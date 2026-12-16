// Offline projection only. No raw source objects enter a document or the HTTP layer.
import { z } from 'zod';
import { check, hash, localDay, features } from '../core/utils.js';
import { day, key, count, ratio } from '../validators/public.js';
import { featureSchema } from '../validators/ml.js';
import { canonicalId, importPartition } from './imports.js';

const time = z.iso.datetime();
const date = day.refine((v) => v >= '2016-01-01' && v <= '2025-12-31');
const district = { district_id: key },
  site = { ...district, facility_id: key };
const daily = { ...district, date, available_at: time };
const facilityDay = { ...daily, ...site };
const counts = (names) => Object.fromEntries(names.split(' ').map((k) => [k, count.nullable()]));
const within = (a, b) => a == null || b == null || a <= b;
const tests = counts('valid_tests positive_tests');
const consistent = (r) => within(r.positive_tests, r.valid_tests);
const point = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const ring = z
  .array(point)
  .min(4)
  .refine(
    (r) => r[0].every((v, i) => v === r.at(-1)[i]) && new Set(r.map((p) => p.join(','))).size >= 3,
  );
const polygon = z.array(ring).min(1);
const geometry = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('Polygon'), coordinates: polygon }),
  z.strictObject({ type: z.literal('MultiPolygon'), coordinates: z.array(polygon).min(1) }),
]);
const schemas = {
  visits: z.strictObject({
    ...facilityDay,
    ...counts('fever_visits suspected_dengue_visits admissions discharges'),
  }),
  lab: z.strictObject({ ...facilityDay, ...tests }).refine(consistent),
  surveillance: z
    .strictObject({ ...daily, ...counts('reported_cases fever_cases'), ...tests, completeness: ratio })
    .refine(consistent),
  resources: z
    .strictObject({
      ...facilityDay,
      ...counts('staffed_beds occupied_beds dengue_occupied_beds available_staff stock_units'),
    })
    .refine(
      (r) => within(r.dengue_occupied_beds, r.occupied_beds) && within(r.occupied_beds, r.staffed_beds),
    ),
  schedules: z
    .strictObject({
      ...site,
      report_id: key,
      period_start: date,
      period_end: date,
      channel: z.enum(['hospital', 'resources', 'lab']),
      due_at: time,
      eligible: z.boolean(),
    })
    .refine((r) => r.period_start <= r.period_end && r.period_end <= localDay(r.due_at)),
  events: z
    .strictObject({
      ...site,
      report_id: key,
      revision: count.positive(),
      submitted_at: time,
      received_at: time,
      accepted_at: time.nullable(),
      acceptance_status: z.enum(['accepted', 'rejected', 'pending']),
      is_nil: z.boolean(),
    })
    .refine(
      (r) =>
        Date.parse(r.submitted_at) <= Date.parse(r.received_at) &&
        (r.acceptance_status === 'accepted'
          ? r.accepted_at != null && Date.parse(r.received_at) <= Date.parse(r.accepted_at)
          : r.accepted_at === null),
    ),
  weather: z.strictObject({
    ...daily,
    rainfall_mm: z.number().nonnegative().nullable(),
    temperature_c: z.number().nullable(),
    humidity_pct: z.number().min(0).max(100).nullable(),
  }),
  boundaries: z.strictObject({ ...district, geometry }),
  features: z.strictObject({
    ...district,
    date,
    as_of_timestamp: time,
    features: featureSchema,
    quality_flags: z.array(key).max(64),
  }),
};
const label = z.string().trim().min(1).max(256);
const mapping = z.strictObject({
  dataset: z.enum(Object.keys(schemas)),
  source: key,
  version: key,
  simulation_run_id: key,
  data_mode: z.enum(['mock', 'simulation']),
  as_of_timestamp: time,
  district_ids: z.record(label, key),
  facility_ids: z
    .record(label, z.strictObject({ ...site, taluka_id: key.nullable().optional() }))
    .default({}),
  schedules: z.record(key, z.strictObject(site)).default({}),
  columns: z.record(key, label),
});
const strings = new Set(
  'district_id facility_id date available_at report_id period_start period_end channel due_at submitted_at received_at accepted_at acceptance_status as_of_timestamp'.split(
    ' ',
  ),
);
function convert(name, value) {
  if (value instanceof Date)
    return ['period_start', 'period_end', 'date'].includes(name)
      ? value.toISOString().slice(0, 10)
      : value.toISOString();
  if (typeof value === 'string') value = value.trim();
  if (name === 'quality_flags')
    return typeof value === 'string' ? (value ? value.split('|') : []) : value;
  if (value === '' || value == null) return null;
  if (strings.has(name)) return String(value);
  if (['eligible', 'is_nil'].includes(name))
    return value === 'true' ? true : value === 'false' ? false : value;
  if (typeof value === 'bigint') {
    check(Number.isSafeInteger(Number(value)));
    return Number(value);
  }
  if (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value))
    return Number(value);
  return value;
}
export async function stageDataset({ file, format, config, stage, batchSize, logger }) {
  const c = mapping.parse(config);
  const { dataset, source, version, columns, as_of_timestamp, simulation_run_id, data_mode } = c;
  const schema = schemas[dataset],
    cutoff = Date.parse(as_of_timestamp);
  const fields = Object.keys(schema.shape).flatMap((k) =>
    k === 'features' ? features : k === 'geometry' ? [] : [k],
  );
  check(
    fields.length === Object.keys(columns).length &&
      fields.every((k) => Object.hasOwn(columns, k)) &&
      new Set(Object.values(columns)).size === fields.length,
    422,
    'Expected one mapping for each field',
  );
  check(dataset !== 'boundaries' || format === 'geojson', 422, 'Expected GeoJSON');
  const districts = new Map(Object.entries(c.district_ids)),
    sites = new Map(Object.entries(c.facility_ids));
  const scope = { simulation_run_id, data_mode };
  const provenance = { dataset, ...scope, as_of_timestamp, mapping_checksum: hash(JSON.stringify(c)) };
  let row = 0,
    min = null,
    max = null;
  try {
    const summary = await importPartition({
      file,
      format,
      source,
      version,
      schema,
      batchSize,
      logger,
      stage: (rows, ref) => stage(rows, { ...ref, ...provenance }),
      identity: (r) =>
        hash(
          JSON.stringify(
            r.report_id
              ? [r.report_id, r.revision]
              : [r.district_id, r.facility_id, r.date, r.available_at ?? r.as_of_timestamp],
          ),
        ),
      adapt(raw) {
        row++;
        const src = format === 'geojson' ? raw.properties : raw;
        for (const [k, v] of Object.entries(scope))
          if (Object.hasOwn(src, k)) check(src[k] === v, 422, 'Wrong run or mode');
        const r = Object.fromEntries(
          fields.map((k) => {
            check(Object.hasOwn(src, columns[k]), 422, 'Missing mapped column ' + k);
            return [k, convert(k, src[columns[k]])];
          }),
        );
        check(r.district_id != null);
        r.district_id = canonicalId(r.district_id, districts);
        if ('facility_id' in r) {
          const facility = sites.get(r.facility_id);
          check(facility && facility.district_id === r.district_id, 422, 'Facility outside district');
          r.facility_id = facility.facility_id;
        }
        if (dataset === 'events') {
          const expected = c.schedules[r.report_id];
          check(
            expected && expected.district_id === r.district_id && expected.facility_id === r.facility_id,
            422,
            'Unknown or inconsistent schedule',
          );
        }
        if (dataset === 'boundaries') r.geometry = raw.geometry;
        if (dataset === 'features') {
          check(Date.parse(r.as_of_timestamp) === cutoff, 422, 'Incorrect feature cutoff');
          r.features = Object.fromEntries(features.map((k) => [k, r[k]]));
          for (const k of features) delete r[k];
        }
        for (const at of [r.available_at, r.submitted_at, r.received_at, r.accepted_at, r.due_at])
          if (at != null) check(Date.parse(at) <= cutoff, 422, 'Record beyond cutoff');
        const d = r.date ?? r.period_end ?? (r.received_at && localDay(r.received_at));
        if (d) {
          check(
            d <= localDay(r.available_at ?? as_of_timestamp),
            422,
            'Observation beyond availability',
          );
          if (!min || d < min) min = d;
          if (!max || d > max) max = d;
        }
        return r;
      },
    });
    check(summary.row_count, 422, 'Empty partition');
    return { ...summary, ...provenance, date_range: min ? { from: min, to: max } : null };
  } catch (err) {
    err.recordNumber = row;
    throw err;
  }
}
