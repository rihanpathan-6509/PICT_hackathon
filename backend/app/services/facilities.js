import { z } from 'zod';
import { check } from '../core/utils.js';
import { key, day } from '../validators/public.js';
import { canonicalId, importPartition } from './imports.js';

const text = z.string().trim().min(1).max(256);
const mapping = z.strictObject({
  source: key,
  version: key,
  district_ids: z.record(text, key),
  facility_ids: z.record(
    text,
    z.strictObject({ facility_id: key, district_id: key, taluka_id: key.nullable().optional() }),
  ),
  columns: z
    .strictObject({
      facility_id: text,
      district_id: text,
      name: text,
      facility_type: text,
      synthetic: text,
      operational_from: text,
      operational_to: text.optional(),
      capabilities: text,
      ownership: text.optional(),
      longitude: text.optional(),
      latitude: text.optional(),
    })
    .refine(
      (c) =>
        Boolean(c.longitude) === Boolean(c.latitude) &&
        new Set(Object.values(c)).size === Object.keys(c).length,
    ),
});
const facility = z
  .strictObject({
    facility_id: key,
    district_id: key,
    taluka_id: key.nullable(),
    name: text,
    facility_type: text,
    ownership: text.nullable(),
    operational_from: day,
    operational_to: day.nullable(),
    synthetic: z.boolean(),
    capabilities: z.array(key).max(1000),
    location: z
      .strictObject({
        type: z.literal('Point'),
        coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
      })
      .nullable(),
  })
  .refine((r) => r.operational_to === null || r.operational_to >= r.operational_from);

function optional(value) {
  if (value == null) return null;
  return typeof value === 'string' ? value.trim() || null : value;
}
function coordinates(lon, lat) {
  if (lon === null && lat === null) return null;
  check(lon !== null && lat !== null, 422, 'Incomplete coordinate pair');
  const decimal = z
    .union([z.number(), z.string().regex(/^[+-]?(?:\d+\.?\d*|\.\d+)$/)])
    .transform(Number);
  return { type: 'Point', coordinates: [decimal.parse(lon), decimal.parse(lat)] };
}
const identifier = (value) => z.union([text, z.int(), z.bigint()]).parse(value).toString();

// Only explicitly mapped fields are exported. The master mapping owns district membership.
export async function stageFacilities({ file, format, config, stage, logger, batchSize }) {
  const { source, version, columns, district_ids, facility_ids } = mapping.parse(config);
  const districts = new Map(Object.entries(district_ids)),
    sites = new Map(Object.entries(facility_ids));
  let row = 0;
  try {
    const result = await importPartition({
      file,
      format,
      source,
      version,
      stage,
      logger,
      batchSize,
      schema: facility,
      identity: (r) => r.facility_id,
      adapt(raw) {
        row++;
        const fields = format === 'geojson' ? raw.properties : raw;
        const get = (name) => {
          if (!Object.hasOwn(columns, name)) return null;
          const field = columns[name];
          check(Object.hasOwn(fields, field), 422, 'Missing mapped column ' + name);
          return optional(fields[field]);
        };
        const district_id = canonicalId(identifier(get('district_id')), districts);
        const site = sites.get(identifier(get('facility_id')));
        check(site && site.district_id === district_id, 422, 'Unmapped facility or district mismatch');
        const channels = get('capabilities');
        const flag = get('synthetic');
        return {
          ...site,
          taluka_id: site.taluka_id ?? null,
          name: get('name'),
          facility_type: get('facility_type'),
          ownership: get('ownership'),
          operational_from: get('operational_from'),
          operational_to: get('operational_to'),
          synthetic: flag === 'true' ? true : flag === 'false' ? false : flag,
          capabilities:
            typeof channels === 'string' ? channels.split('|').map((c) => c.trim()) : channels,
          location: format === 'geojson' ? raw.geometry : coordinates(get('longitude'), get('latitude')),
        };
      },
    });
    check(result.row_count, 422, 'Empty facility partition');
    return result;
  } catch (error) {
    error.recordNumber = row;
    throw error;
  }
}
