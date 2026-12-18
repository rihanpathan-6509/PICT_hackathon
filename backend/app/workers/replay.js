import { interactive } from '../services/reports.js';
import { stageReportingSnapshot } from '../services/reportSnapshots.js';
import db from '../models/index.js';
import { check, ApiError, hash, id, cutoff, localDay, shift, engines } from '../core/utils.js';
import { transaction } from '../db/connect.js';
import { runKey, engineStatus } from '../repositories/context.js';
import { buildRequest } from '../services/observations.js';

export async function enqueue(run, body, key) {
  const { target_date, expected_state_version } = body;
  check(target_date >= run.start_date && target_date <= run.end_date, 422, 'Date outside run');
  if (interactive(run))
    check(
      target_date === shift(localDay(run.current_as_of_timestamp), 1),
      409,
      'Advance exactly one reporting day',
    );
  const job_id = id('job'),
    inference_run_id = id('inf');
  const result = await db.runs.updateOne(
    { ...runKey(run), state_version: expected_state_version, pending_job: null },
    { $set: { pending_job: job_id } },
  );
  check(result.modifiedCount, 409, 'Replay busy or stale state version');
  await db.inferences.create({
    ...runKey(run),
    job_id,
    inference_run_id,
    idempotency_key: key,
    status: 'queued',
    expected_state_version,
    as_of_timestamp: cutoff(target_date),
    feature_version: run.feature_version,
    snapshot_version: run.snapshot_version,
    config_version: run.config_version,
    graph_version: run.graph_version,
  });
  return { job_id, inference_run_id, status: 'queued' };
}
export async function publish(run, job, result) {
  const snap = { ...runKey(run), inference_run_id: job.inference_run_id };
  const date = localDay(job.as_of_timestamp);
  const valid = (d) => run.district_ids.includes(d);
  const status = (name) => engineStatus(result, name);
  check(
    Object.keys(snap).every((k) => result[k] === snap[k]) &&
      result.feature_version === job.feature_version &&
      Date.parse(result.as_of_timestamp) === +job.as_of_timestamp,
    503,
    'Snapshot mismatch',
  );
  check(
    engines.some((e) => status(e) !== 'unavailable'),
    503,
    'No engine available',
  );
  const docs = { alerts: [], reporting: [], clusters: [], cases: [], demands: [], risks: [] };
  function add(collection, engine, row) {
    check(status(engine) !== 'unavailable' && (!row.district_id || valid(row.district_id)));
    if (row.date) check(row.date <= date);
    if (row.target_date) check(row.target_date > date && row.target_date <= shift(date, 14));
    if (row.evidence)
      check(row.evidence.every((e) => Date.parse(e.observed_at) <= +job.as_of_timestamp));
    docs[collection].push({
      ...row,
      ...snap,
      status: status(engine),
      model_version: row.model_version ?? result.model_versions[engine] ?? null,
    });
  }
  for (const r of result.pulse) add('alerts', 'pulse', r);
  // Store Echo history without inferring unreported counts or flags from ratios.
  const dates = new Map();
  for (const { history, ...r } of result.echo) {
    const { expected_reports: expected, received_reports: received, completeness } = r;
    if (expected != null && received != null) check(received <= expected);
    if (completeness != null)
      check(expected && received != null && Math.abs(completeness - received / expected) < 1e-6);
    check(received || r.timeliness === null);
    for (const p of history) {
      check(p.date <= r.date);
      const k = r.district_id + '/' + p.date;
      const prev = dates.get(k);
      if (prev) check(prev.completeness === p.completeness);
      else
        dates.set(k, {
          ...p,
          district_id: r.district_id,
          expected_reports: null,
          received_reports: null,
          timeliness: null,
          blind_spot: null,
          affected_facility_ids: [],
        });
    }
    const k = r.district_id + '/' + r.date;
    if (dates.has(k)) check(dates.get(k).completeness === r.completeness);
    dates.set(k, r);
  }
  for (const r of dates.values()) add('reporting', 'echo', r);
  for (const r of result.nexus) {
    check(
      [...r.district_ids, ...r.watch_district_ids].every(valid) &&
        r.start_date <= r.end_date &&
        r.end_date <= date,
    );
    add('clusters', 'nexus', r);
  }
  for (const f of result.horizon.case_forecasts) {
    for (const p of f.points)
      add('cases', 'horizon', {
        ...p,
        district_id: f.district_id,
        horizon_days: (Date.parse(p.target_date) - Date.parse(date)) / 86400000,
        model_version: f.model_version,
        target_definition: f.target_definition,
      });
  }
  for (const f of result.horizon.resource_forecasts)
    for (const p of f.forecasts) add('demands', 'horizon', { ...p, district_id: f.district_id });
  for (const r of result.prism) add('risks', 'prism', { ...r, date });
  for (const [name, rows] of Object.entries(docs))
    if (rows.length) await db[name].insertMany(rows, { ordered: true });
  const state = engines.every((e) => status(e) === 'ok') ? 'succeeded' : 'partial';
  const published = await db.inferences.updateOne(
    { ...snap, status: 'running', lease_id: job.lease_id },
    {
      $set: {
        status: state,
        quality_flags: result.quality_flags,
        engine_statuses: result.engine_statuses,
        model_versions: result.model_versions,
      },
    },
  );
  check(published.modifiedCount, 409, 'Worker lease lost');
  const moved = await db.runs.updateOne(
    {
      ...runKey(run),
      feature_version: run.feature_version,
      snapshot_version: run.snapshot_version,
      config_version: run.config_version,
      graph_version: run.graph_version,
      pending_job: job.job_id,
      state_version: job.expected_state_version,
    },
    {
      $set: {
        pending_job: null,
        current_inference_run_id: snap.inference_run_id,
        current_as_of_timestamp: job.as_of_timestamp,
      },
      $inc: { state_version: 1 },
    },
  );
  check(moved.modifiedCount, 409, 'Run changed');
}
export async function workOnce(client, logger, prepareSimulation) {
  const job = await db.inferences
    .findOneAndUpdate(
      { $or: [{ status: 'queued' }, { status: 'running', lease_until: { $lt: new Date() } }] },
      { $set: { status: 'running', lease_id: id('lease'), lease_until: new Date(Date.now() + 300000) } },
      { returnDocument: 'after', sort: { created_at: 1 } },
    )
    .lean();
  if (!job) return false;
  try {
    const run = await db.runs.findOne({ ...runKey(job), pending_job: job.job_id }).lean();
    check(
      run &&
        ['feature_version', 'snapshot_version', 'config_version', 'graph_version'].every(
          (k) => job[k] === run[k],
        ),
      409,
      'Replay versions changed',
    );
    if (interactive(run) && run.data_mode === 'mock') {
      await transaction(async () => publish(run, job, await stageReportingSnapshot(run, job)));
      return true;
    }
    const prepared = interactive(run) ? await prepareSimulation(run, job) : null;
    const input = prepared ? prepared.input : await buildRequest(run, job);
    const input_hash = hash(JSON.stringify(input));
    const locked = await db.inferences.updateOne(
      {
        job_id: job.job_id,
        lease_id: job.lease_id,
        status: 'running',
        $or: [{ input_hash: null }, { input_hash }],
      },
      { $set: { input_hash } },
    );
    check(locked.matchedCount, 409, 'Replay inputs changed or lease lost');
    const result = await client.invoke('infer', input);
    await transaction(async () => {
      if (prepared) await prepared.persist();
      await publish(run, job, result);
    });
  } catch (err) {
    logger?.error({ job_id: job.job_id, type: err.name }, 'Replay failed');
    await transaction(async () => {
      const changed = await db.inferences.updateOne(
        { job_id: job.job_id, lease_id: job.lease_id, status: 'running' },
        {
          $set: {
            status: 'failed',
            ...err.engines,
            error_summary: err instanceof ApiError ? err.message : 'Snapshot could not be published',
          },
        },
      );
      if (changed.modifiedCount)
        await db.runs.updateOne(
          { ...runKey(job), pending_job: job.job_id },
          { $set: { pending_job: null } },
        );
    });
  }
  return true;
}
