import { z } from 'zod';
import { features, check, shift, localDay, iso, pick } from '../core/utils.js';
import db from '../models/index.js';
import { runKey } from '../repositories/context.js';
const featureSchema = z.strictObject(
  Object.fromEntries(
    features.map((k) => [
      k,
      k.endsWith('_missing') ? z.union([z.literal(0), z.literal(1)]) : z.number().nullable(),
    ]),
  ),
);
export async function dueReports(run, asOf, from) {
  const scoped = runKey(run);
  const schedules = await db.schedules.aggregate([
    {
      $match: {
        ...scoped,
        eligible: true,
        district_id: { $in: run.district_ids },
        due_at: { $lte: asOf },
        period_end: { $gte: from, $lte: localDay(asOf) },
      },
    },
    {
      $lookup: {
        from: 'reporting_events',
        localField: 'report_id',
        foreignField: 'report_id',
        pipeline: [
          {
            $match: {
              ...scoped,
              acceptance_status: 'accepted',
              accepted_at: { $type: 'date', $lte: asOf },
              received_at: { $lte: asOf },
            },
          },
          { $sort: { revision: -1 } },
          { $limit: 1 },
          { $project: { accepted_at: 1 } },
        ],
        as: 'events',
      },
    },
    { $project: { district_id: 1, period_end: 1, facility_id: 1, due_at: 1, events: 1 } },
  ]);
  const groups = new Map();
  for (const { district_id, period_end: date, facility_id, due_at, events } of schedules) {
    const k = district_id + '/' + date;
    if (!groups.has(k))
      groups.set(k, {
        district_id,
        date,
        expected_reports: 0,
        received_reports: 0,
        on_time_reports: 0,
        backlog: 0,
        affected_facility_ids: [],
      });
    const row = groups.get(k);
    row.expected_reports++;
    if (events.length) {
      row.received_reports++;
      if (events[0].accepted_at <= due_at) row.on_time_reports++;
    } else {
      row.backlog++;
      if (!row.affected_facility_ids.includes(facility_id)) row.affected_facility_ids.push(facility_id);
    }
  }
  return [...groups.values()];
}
// Read only versioned, as-of aggregates. Never spread source records into ML requests.
export async function buildRequest(run, job) {
  const { as_of_timestamp, inference_run_id } = job;
  const end = localDay(as_of_timestamp),
    from = shift(end, -28);
  const district_id = { $in: run.district_ids };
  const window = { ...runKey(run), district_id, as_of_timestamp, date: { $gte: from, $lte: end } };
  const rows = await db.surveillance.find(window).sort({ date: 1, district_id: 1 }).lean();
  check(rows.length, 503, 'No snapshot inputs');
  const history = new Map();
  for (const r of rows) history.set(r.district_id, (history.get(r.district_id) ?? 0) + 1);
  const observations = rows.map((r) => ({
    ...pick(r, 'district_id date'),
    features: featureSchema.parse(r.features),
    quality_flags: [
      ...new Set([...r.quality_flags, ...(history.get(r.district_id) < 29 ? ['SHORT_HISTORY'] : [])]),
    ],
  }));
  const reporting = await dueReports(run, as_of_timestamp, from);
  const adjacency = (
    await db.adjacency
      .find({ district_id, neighbor_district_id: district_id, graph_version: run.graph_version })
      .lean()
  ).map((r) => pick(r, 'district_id neighbor_district_id'));
  const resources = (await db.resources.find(window).lean()).map((r) =>
    pick(
      r,
      'district_id date staffed_beds occupied_beds dengue_occupied_beds available_staff stock_units',
    ),
  );
  return {
    ...runKey(run),
    inference_run_id,
    as_of_timestamp: iso(as_of_timestamp),
    feature_version: job.feature_version,
    snapshot_version: job.snapshot_version,
    observations,
    reporting,
    adjacency,
    resources,
    config_version: run.config_version,
    horizon_days: 14,
  };
}
