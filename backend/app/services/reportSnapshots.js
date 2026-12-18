import db from '../models/index.js';
import { runKey } from '../repositories/context.js';
import { dueSchedules, summarizeReports } from './observations.js';
import { check, engines, features, hash, iso, localDay, pick, shift } from '../core/utils.js';
import { interactive } from './reports.js';

// A complete total requires a known value from every due facility for that channel.
function total(rows, field) {
  if (!rows?.length || rows.some((r) => r?.[field] == null)) return null;
  const value = rows.reduce((sum, row) => sum + row[field], 0);
  check(Number.isSafeInteger(value), 422, 'Count overflow');
  return value;
}
export async function aggregateReports(run, asOf, from) {
  const schedules = await dueSchedules(run, asOf, from);
  const scope = runKey(run);
  const refs = schedules.flatMap((s) => s.events.map((e) => e.payload_ref));
  const documents = await db.payloads.find({ ...scope, payload_ref: { $in: refs } }).lean();
  const index = new Map(documents.map((d) => [d.payload_ref, d]));
  const groups = new Map(),
    resources = [];
  const provenance = {
    ...scope,
    as_of_timestamp: asOf,
    source_ref: 'report-ledger',
    source_version: 'reports-v1',
  };
  const flags = new Set();
  for (const s of schedules) {
    const { district_id, period_end: date, facility_id, channel } = s;
    const event = s.events[0];
    const stored = event && index.get(event.payload_ref);
    if (event) check(stored?.channel === channel, 503, 'Missing or incompatible report payload');
    if (!event) flags.add('INCOMPLETE_REPORTING');
    if (event?.field_completeness < 1) flags.add('INCOMPLETE_FIELDS');
    for (const flag of event?.warnings ?? []) flags.add(flag);
    const k = district_id + '/' + date;
    if (!groups.has(k)) groups.set(k, { hospital: [], lab: [], resources: [] });
    groups.get(k)[channel].push(stored?.payload);
    if (channel === 'resources')
      resources.push({
        ...provenance,
        district_id,
        date,
        facility_id,
        ...pick(
          stored?.payload ?? {},
          'staffed_beds occupied_beds dengue_occupied_beds available_staff stock_units',
        ),
      });
  }
  const reporting = summarizeReports(schedules);
  const surveillance = reporting.map((r) => {
    const { district_id, date } = r;
    const { hospital, lab } = groups.get(district_id + '/' + date);
    const fever_cases = total(hospital, 'fever_visits'),
      valid_tests = total(lab, 'valid_tests'),
      positive_tests = total(lab, 'positive_tests');
    const positivity = valid_tests && positive_tests != null ? positive_tests / valid_tests : null;
    const completeness = r.received_reports / r.expected_reports;
    // Suspected visits and diagnostic results cannot establish unique disease episodes.
    return {
      ...provenance,
      district_id,
      date,
      reported_cases: null,
      fever_cases,
      valid_tests,
      positive_tests,
      completeness,
      suspected_dengue_visits: total(hospital, 'suspected_dengue_visits'),
      dengue_admissions: total(hospital, 'dengue_admissions'),
      quality_flags: ['EPISODE_LINKAGE_PENDING'],
      features: {
        ...Object.fromEntries(features.map((k) => [k, null])),
        cases_missing: 1,
        fever_input: fever_cases,
        fever_missing: Number(fever_cases == null),
        positivity_input: positivity,
        lab_missing: Number(positivity == null),
        reporting_completeness: completeness,
      },
    };
  });
  return {
    surveillance,
    resources,
    reporting,
    flags: [...flags],
    revisions: schedules.map((s) => [s.report_id, s.events[0]?.revision ?? null]),
  };
}

// This reporting-only publication is restricted to the isolated demo.
// No detector, forecast, risk or response recommendation is synthesized.
export async function stageReportingSnapshot(run, job) {
  check(interactive(run) && run.data_mode === 'mock', 409, 'Expected reporting demo');
  const scope = runKey(run);
  const cutoff = job.as_of_timestamp;
  const rows = await aggregateReports(run, cutoff, shift(localDay(cutoff), -28));
  const input_hash = hash(JSON.stringify(rows));
  const locked = await db.inferences.updateOne(
    {
      ...scope,
      job_id: job.job_id,
      lease_id: job.lease_id,
      status: 'running',
      $or: [{ input_hash: null }, { input_hash }],
    },
    { $set: { input_hash } },
  );
  check(locked.matchedCount, 409, 'Lost reporting lease');
  if (rows.surveillance.length) await db.surveillance.insertMany(rows.surveillance);
  if (rows.resources.length) await db.resources.insertMany(rows.resources);
  const metadata = (fn) => Object.fromEntries(engines.map((e) => [e, fn(e)]));
  return {
    ...scope,
    inference_run_id: job.inference_run_id,
    feature_version: job.feature_version,
    as_of_timestamp: iso(cutoff),
    quality_flags: [
      'ILLUSTRATIVE_MOCK_DATA',
      'EPISODE_LINKAGE_PENDING',
      'INFERENCE_PENDING',
      ...rows.flags,
    ],
    engine_statuses: metadata((e) =>
      e === 'echo'
        ? { status: 'partial', reason: 'REPORTING_METRICS_ONLY' }
        : { status: 'unavailable', reason: 'INFERENCE_PENDING' },
    ),
    model_versions: metadata((e) => (e === 'echo' ? 'reporting-metrics-v1' : null)),
    pulse: [],
    nexus: [],
    prism: [],
    shield: [],
    horizon: { case_forecasts: [], resource_forecasts: [] },
    echo: rows.reporting.map((r) => ({
      ...pick(r, 'district_id date received_reports expected_reports affected_facility_ids'),
      completeness: r.received_reports / r.expected_reports,
      timeliness: r.received_reports ? r.on_time_reports / r.received_reports : null,
      blind_spot: null,
      history: [],
    })),
  };
}
