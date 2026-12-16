import db from '../models/index.js';
import { check, pick, iso, scope, localDay } from '../core/utils.js';
export const runKey = (r) => pick(r, 'simulation_run_id data_mode');
export const engineStatus = (snap, name) =>
  snap.engine_statuses[name]?.status ?? snap.engine_statuses[name];
export async function getRun(user, simulation_run_id) {
  const run = check(await db.runs.findOne({ simulation_run_id }).lean(), 404, 'Run not found');
  check(
    run.district_ids.some((d) => scope(user, d)),
    403,
    'Run outside scope',
  );
  return run;
}
export async function context(run, pin) {
  const inference_run_id = pin ?? run.current_inference_run_id;
  const filter = { ...runKey(run), inference_run_id };
  const snap =
    inference_run_id &&
    (await db.inferences.findOne({ ...filter, status: { $in: ['succeeded', 'partial'] } }).lean());
  check(snap, pin ? 404 : 503, 'No published snapshot');
  const date = localDay(snap.as_of_timestamp);
  const meta = {
    ...filter,
    as_of_timestamp: iso(snap.as_of_timestamp),
    status: snap.status === 'partial' ? 'partial' : 'ok',
    quality_flags: snap.quality_flags,
  };
  return {
    run,
    snap,
    filter,
    meta,
    date,
    observed: { ...runKey(run), as_of_timestamp: snap.as_of_timestamp },
  };
}
export function districtFilter(user, run, district) {
  if (district) {
    check(scope(user, district), 403, 'District outside scope');
    check(run.district_ids.includes(district), 404, 'District not found');
    return district;
  }
  return { $in: run.district_ids.filter((d) => scope(user, d)) };
}
export const read = (model, query, sort = { _id: 1 }, limit = 1000) =>
  model.find(query).sort(sort).limit(limit).lean();
// Resource rows use district-day totals. An unknown count at any facility
// makes that district total unknown, independently for each measure.
export async function districtResources(match) {
  const group = { _id: { district_id: '$district_id', date: '$date' } };
  const project = { _id: 0, district_id: '$_id.district_id', date: '$_id.date' };
  for (const field of [
    'staffed_beds',
    'occupied_beds',
    'dengue_occupied_beds',
    'available_staff',
    'stock_units',
  ]) {
    group[field] = { $sum: '$' + field };
    group[field + '_known'] = { $min: { $isNumber: '$' + field } };
    project[field] = { $cond: ['$' + field + '_known', '$' + field, null] };
  }
  return db.resources.aggregate([
    { $match: match },
    { $group: group },
    { $project: project },
    { $sort: { date: 1, district_id: 1 } },
  ]);
}
