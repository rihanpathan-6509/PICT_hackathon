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
export function aggregateBeds(rows) {
  const total = (k) =>
    rows.length && rows.every((r) => r[k] != null) ? rows.reduce((n, r) => n + r[k], 0) : null;
  return { staffed_beds: total('staffed_beds'), occupied_beds: total('occupied_beds') };
}
