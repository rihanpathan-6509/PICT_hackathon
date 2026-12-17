import { stageReportingSnapshot } from './services/reportSnapshots.js';
import bcrypt from 'bcrypt';
import { pathToFileURL } from 'node:url';
import db from './models/index.js';
import { connect, migrate, transaction } from './db/connect.js';
import { features, cutoff, shift, roles, check, hash } from './core/utils.js';
import { createClient } from './clients/ml.js';
import { buildRequest } from './services/observations.js';
import { publish } from './workers/replay.js';
const run = { simulation_run_id: 'run_demo', data_mode: 'mock' };
const ref = { source_ref: 'demo-observations', source_version: 'mock-v1' };
const start_date = '2023-09-17',
  end_date = '2023-09-19';
const district_ids = ['DEMO-D01', 'DEMO-D02'];
const version = { feature_version: 'mock-v1', snapshot_version: 'mock-v1' };
export async function seed(password) {
  check(
    password && Buffer.byteLength(password) >= 12 && Buffer.byteLength(password) <= 72,
    422,
    'Set DEMO_PASSWORD to 12–72 bytes',
  );
  if (await db.runs.exists(run)) {
    if (!(await db.runs.exists({ simulation_run_id: 'run_portal' }))) {
      const existing = await db.users
        .findOne({ user_id: 'demo_hospital_reporter' })
        .select('+password_hash')
        .lean();
      check(
        existing && (await bcrypt.compare(password, existing.password_hash)),
        403,
        'Use the existing demo password',
      );
      await transaction(() => seedPortal(existing.password_hash));
    }
    return;
  }
  const password_hash = await bcrypt.hash(password, 12);
  await transaction(async () => {
    const demo = await db.runs.create({
      ...run,
      ...version,
      start_date,
      end_date,
      district_ids,
      config_version: 'mock-v1',
      graph_version: 'mock-v1',
      state_version: 0,
      pending_job: 'job_demo',
    });
    for (const role of roles.filter((r) => r !== 'laboratory_reporter'))
      await db.users.create({
        role,
        user_id: 'demo_' + role,
        email_normalized: role + '@demo.invalid',
        active: true,
        password_hash,
        district_ids: role === 'analyst' ? district_ids : [district_ids[0]],
        facility_ids: role === 'hospital_reporter' ? ['DEMO-F01'] : [],
      });
    const observations = [],
      resources = [],
      schedules = [],
      events = [],
      payloads = [];
    for (const [i, district_id] of district_ids.entries()) {
      const a = i === 0,
        population = a ? 100000 : 75000,
        reported_cases = a ? 40 : 6,
        fever_cases = a ? 90 : 18;
      await db.districts.create({
        ...ref,
        district_id,
        name: 'Demo district ' + (a ? 'A' : 'B'),
        state_id: 'DEMO',
        population,
        population_year: 2023,
        geometry: null,
      });
      for (const n of a ? [1] : [2, 3]) {
        const facility_id = 'DEMO-F0' + n;
        await db.facilities.create({
          ...ref,
          district_id,
          facility_id,
          name: 'Demo hospital ' + n,
          facility_type: 'hospital',
          ownership: 'demo',
          location: null,
          synthetic: true,
          capabilities: ['hospital', 'lab', 'resources'],
          operational_from: start_date,
        });
        for (let date = start_date; date <= end_date; date = shift(date, 1)) {
          const due_at = cutoff(date);
          for (const channel of date === start_date ? ['hospital'] : ['hospital', 'lab', 'resources']) {
            const report_id = [facility_id, channel, date].join('_');
            schedules.push({
              ...run,
              district_id,
              facility_id,
              channel,
              report_id,
              period_start: date,
              period_end: date,
              eligible: true,
              due_at,
            });
            if (n === 3 || channel !== 'hospital') continue;
            const payload_ref = 'payload_' + report_id;
            payloads.push({
              ...run,
              payload_ref,
              channel,
              payload: {
                fever_visits: fever_cases,
                suspected_dengue_visits: reported_cases,
                admissions: 2,
                discharges: 1,
              },
            });
            events.push({
              ...run,
              report_id,
              revision: 1,
              submitted_at: due_at,
              received_at: due_at,
              accepted_at: due_at,
              acceptance_status: 'accepted',
              is_nil: false,
              payload_ref,
              field_completeness: 1,
            });
          }
        }
      }
      for (let origin = start_date; origin <= end_date; origin = shift(origin, 1)) {
        for (let date = start_date; date <= origin; date = shift(date, 1)) {
          const common = { ...ref, ...run, district_id, date, as_of_timestamp: cutoff(origin) };
          const cases = reported_cases + (Date.parse(date) - Date.parse(start_date)) / 86400000;
          const completeness = (a ? 1 : 0.5) / (date === start_date ? 1 : 3);
          observations.push({
            ...common,
            reported_cases: cases,
            fever_cases,
            valid_tests: 100,
            positive_tests: cases,
            completeness,
            quality_flags: ['ILLUSTRATIVE_MOCK_DATA'],
            features: {
              ...Object.fromEntries(features.map((f) => [f, null])),
              case_count_input: cases,
              fever_input: fever_cases,
              positivity_input: cases / 100,
              cases_missing: 0,
              fever_missing: 0,
              lab_missing: 0,
              reporting_completeness: completeness,
              population,
            },
          });
          resources.push({
            ...common,
            facility_id: 'DEMO-F0' + (i + 1),
            staffed_beds: 100,
            occupied_beds: a ? 90 : 60,
            dengue_occupied_beds: 12,
            available_staff: 10,
            stock_units: 120,
          });
        }
      }
    }
    for (const [name, rows] of Object.entries({
      surveillance: observations,
      resources,
      schedules,
      events,
      payloads,
    }))
      await db[name].insertMany(rows);
    await db.manifests.create({
      ...run,
      manifest_id: 'demo_manifest',
      source_name: 'Fictional district observations',
      version: ref.source_version,
      path_or_uri: 'mock://observations',
      checksum: hash(JSON.stringify(observations)),
      license: 'demo',
      row_count: observations.length,
      date_range: { start_date, end_date },
      limitations: ['Illustrative mock data only'],
    });
    const job = await db.inferences.create({
      ...run,
      ...version,
      inference_run_id: 'inf_demo_001',
      as_of_timestamp: cutoff(start_date),
      job_id: 'job_demo',
      expected_state_version: 0,
      idempotency_key: 'seed',
      lease_id: 'seed',
      status: 'running',
    });
    const input = await buildRequest(demo, job);
    await publish(demo, job, await createClient({}).invoke('infer', input));
    await db.investigations.create({
      ...run,
      inference_run_id: job.inference_run_id,
      investigation_id: 'inv_demo',
      assigned_user_id: 'demo_district_officer',
      status: 'open',
      district_id: district_ids[0],
      alert_id: 'alert_inf_demo_001',
      evidence_refs: ['alert_inf_demo_001'],
      notes: 'Illustrative mock review',
    });
    await seedPortal(password_hash);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.NODE_ENV === 'production') throw Error('Demo seed disabled in production');
    await connect(process.env.MONGODB_URI);
    await migrate();
    await seed(process.env.DEMO_PASSWORD);
  } finally {
    await db.runs.db.close();
  }
}

async function seedPortal(password_hash) {
  const scope = { simulation_run_id: 'run_portal', data_mode: 'mock' };
  const district_id = 'DEMO-D01',
    end = '2023-09-21';
  await db.users.create({
    user_id: 'demo_laboratory_reporter',
    email_normalized: 'laboratory_reporter@demo.invalid',
    password_hash,
    active: true,
    role: 'laboratory_reporter',
    district_ids: [district_id],
    facility_ids: ['DEMO-L01'],
  });
  await db.facilities.create({
    ...ref,
    district_id,
    facility_id: 'DEMO-L01',
    name: 'Demo laboratory 1',
    facility_type: 'laboratory',
    location: null,
    operational_from: start_date,
    capabilities: ['lab'],
    synthetic: true,
  });
  const versions = {
    feature_version: 'district-day-v2',
    config_version: 'foundation-v1',
    graph_version: 'portal-v1',
    snapshot_version: 'portal-v1',
  };
  const job_id = 'job_portal_initial';
  const demo = await db.runs.create({
    ...scope,
    ...versions,
    start_date,
    end_date: end,
    interactive: true,
    district_ids: [district_id],
    state_version: 0,
    pending_job: job_id,
  });
  const schedules = [];
  for (let date = start_date; date <= end; date = shift(date, 1)) {
    for (const channel of ['hospital', 'resources', 'lab']) {
      const facility_id = channel === 'lab' ? 'DEMO-L01' : 'DEMO-F01';
      schedules.push({
        ...scope,
        report_id: [facility_id, channel, date].join('_'),
        district_id,
        facility_id,
        channel,
        period_start: date,
        period_end: date,
        eligible: true,
        due_at: new Date(date + 'T17:00:00Z'),
      });
    }
  }
  await db.schedules.insertMany(schedules);
  await db.manifests.create({
    ...scope,
    manifest_id: 'portal_manifest',
    source_name: 'Fictional reporting schedules',
    version: 'portal-v1',
    path_or_uri: 'mock://portal',
    checksum: hash(JSON.stringify(schedules)),
    row_count: schedules.length,
    limitations: ['Reporting metrics only', 'No confirmed episode totals'],
  });
  const job = await db.inferences.create({
    ...scope,
    ...versions,
    job_id,
    inference_run_id: 'inf_portal_initial',
    as_of_timestamp: cutoff(start_date),
    expected_state_version: 0,
    idempotency_key: 'seed',
    lease_id: 'seed',
    status: 'running',
  });
  await publish(demo, job, await stageReportingSnapshot(demo, job));
}
