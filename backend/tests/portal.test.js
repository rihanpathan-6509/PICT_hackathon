import { validationCsv } from '../docs/validationResults.js';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import pino from 'pino';
import db from '../app/models/index.js';
import { connect, migrate } from '../app/db/connect.js';
import { seed } from '../app/seed.js';
import { createApp } from '../app/api/app.js';
import { workOnce } from '../app/workers/replay.js';
import { header } from '../app/services/portal.js';
import { buildRequest } from '../app/services/observations.js';
import { inferenceRequest } from '../app/validators/ml.js';

const password = randomUUID(),
  origin = 'http://localhost:5173';
const app = createApp({ secret: randomUUID(), origin, secure: false }, {}, pino({ level: 'silent' }));
const dbName = 'epiwatch_portal_' + randomUUID().replaceAll('-', '');
const run = { simulation_run_id: 'run_portal' },
  district_id = 'DEMO-D01';
const today = '2023-09-18',
  yesterday = '2023-09-17',
  tomorrow = '2023-09-19';
const payloads = {
  hospital: {
    fever_visits: 145,
    suspected_dengue_visits: 46,
    admissions: 15,
    discharges: 9,
    dengue_admissions: 8,
    outpatient_visits: 330,
    emergency_visits: 22,
    referrals: 2,
  },
  lab: {
    test_type: 'mixed',
    ns1_tests: 20,
    igm_tests: 10,
    elisa_tests: 4,
    rt_pcr_tests: 2,
    test_order_id: 'ORD-01',
    confirmation_event_id: 'EVT-01',
    valid_tests: 30,
    positive_tests: 9,
    negative_tests: 21,
    invalid_tests: 1,
    inconclusive_tests: 1,
    tests_ordered: 36,
    tests_completed: 32,
    pending_tests: 4,
  },
  resources: {
    staffed_beds: 90,
    occupied_beds: 95,
    dengue_occupied_beds: 12,
    stock_units: 120,
    physical_beds: 120,
    operational_beds: 100,
    available_staff: 18,
    diagnostic_kits: 60,
  },
};
function report(channel, date = today, revision = 1, patch = {}) {
  const facility_id = channel === 'lab' ? 'DEMO-L01' : 'DEMO-F01';
  return {
    ...run,
    facility_id,
    report_id: [facility_id, channel, date].join('_'),
    channel,
    period_start: date,
    period_end: date,
    submitted_at: date + 'T16:00:00Z',
    revision,
    is_nil: false,
    payload: { ...payloads[channel], ...patch },
  };
}
async function login(role, email = role + '@demo.invalid') {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/login').send({ email, password }).expect(200);
  expect(response.body.data.role).toBe(role);
  const post = (route, body, key = randomUUID()) =>
    agent
      .post('/api/' + route)
      .set({ 'Idempotency-Key': key, 'X-CSRF-Token': response.body.data.csrf_token, Origin: origin })
      .send(body);
  const get = (route, q = run) => agent.get('/api/' + route).query(q);
  return { post, get, agent };
}
let hospital, lab, admin, officer, analyst;
beforeAll(async () => {
  if (!process.env.TEST_MONGODB_URI) throw Error('A disposable replica set is required');
  await connect(process.env.TEST_MONGODB_URI, { dbName });
  expect(db.runs.db.name).toBe(dbName);
  await migrate();
  await seed(password);
  await seed(password);
  [hospital, lab, admin, officer, analyst] = await Promise.all(
    ['hospital_reporter', 'laboratory_reporter', 'state_admin', 'district_officer', 'analyst'].map(
      (role) => login(role),
    ),
  );
}, 30000);
afterAll(async () => {
  if (db.runs.db.name === dbName) await db.runs.db.dropDatabase();
  await db.runs.db.close();
});
function csv(channel, ...reports) {
  const keys = header(channel);
  return {
    ...run,
    channel,
    filename: 'upload.csv',
    csv: [
      keys.join(','),
      ...reports.map((r) => keys.map((k) => ({ ...r, ...r.payload })[k] ?? '').join(',')),
    ].join('\n'),
  };
}
const preview = (user, body) => user.post('reports/import/preview', body);
const confirm = (user, batch_id, key) =>
  user.post('reports/import/confirm', { ...run, batch_id, confirm: true }, key);
it('scopes hospital, laboratory and district profiles and blocks other portal access', async () => {
  for (const [user, ids] of [
    [hospital, ['DEMO-F01']],
    [lab, ['DEMO-L01']],
    [admin, ['DEMO-F01', 'DEMO-L01']],
  ]) {
    const profile = await user.get('facilities', { ...run, district_id }).expect(200);
    expect(profile.body.data.map((f) => f.facility_id)).toEqual(ids);
  }
  await lab.get('overview').expect(403);
  await lab.get('reports/history', { ...run, facility_id: 'DEMO-F01' }).expect(403);
  await hospital.get('reports/schedules', { ...run, district_id: 'DEMO-D02' }).expect(403);
  await officer.get('reporting/accounts').expect(403);
  await analyst.get('reports/history').expect(403);
  for (const user of [officer, admin, analyst, lab])
    await user.post('reports/hospital', report('hospital')).expect(403);
  await hospital.post('reports/lab', report('lab')).expect(403);
  await lab.post('reports/hospital', { ...report('hospital'), facility_id: 'DEMO-L01' }).expect(403);
  await hospital.post('reports/hospital', report('hospital', today, 1, { deaths: 1 })).expect(403);
  await hospital.post('reports/hospital', { ...report('hospital'), district_id }).expect(422);
  await hospital.post('reports/hospital', report('hospital', tomorrow)).expect(422);
  await lab.agent.post('/api/reports/lab').send(report('lab')).expect(403);
});
it('exposes downloadable templates and distinguishes due, upcoming and overdue schedules', async () => {
  for (const channel of Object.keys(payloads)) {
    const res = await hospital.get('reports/template', { channel }).expect(200);
    expect(res.headers['content-disposition']).toContain(channel + '.csv');
    expect(res.text.trim()).toBe(header(channel).join(','));
    expect(res.text.trim()).toBe((await readFile('templates/' + channel + '.csv', 'utf8')).trim());
  }
  await lab.get('reports/template', { channel: 'hospital' }).expect(403);
  const { body } = await lab.get('reports/schedules', { ...run, limit: 3 }).expect(200);
  expect(body.data.map((s) => s.status)).toEqual(['overdue', 'due', 'upcoming']);
  expect(body.data[1]).toMatchObject({
    missing: true,
    clock: today + 'T16:00:00Z',
    can_submit: true,
    next_revision: 1,
  });
  expect(body.meta.total).toBe(5);
});
it('rejects inconsistent test counts and missing references without creating events', async () => {
  for (const bad of [
    { tests_completed: 31 },
    { pending_tests: 7 },
    { positive_tests: 31 },
    { negative_tests: 20 },
    { test_order_id: null },
    { confirmation_event_id: null },
    { ns1_tests: -1 },
    { invalid_tests: 2.5 },
  ]) {
    const response = await lab.post('reports/lab', report('lab', today, 1, bad)).expect(422);
    expect(response.body.error.details.length).toBeGreaterThan(0);
  }
  expect(await db.events.countDocuments(run)).toBe(0);
  const attempts = (await lab.get('reports/history', { ...run, outcome: 'rejected' }).expect(200)).body;
  expect(attempts.meta.total).toBe(8);
  expect(attempts.data[0]).toMatchObject({ acceptance_status: 'rejected', revision: 1 });
  expect(attempts.data[0]).not.toHaveProperty('payload');
  expect(
    (
      await hospital.get('reports/history', {
        ...run,
        outcome: 'rejected',
        report_id: report('lab').report_id,
      })
    ).body.data,
  ).toHaveLength(0);
});
it('requires explicit zeros for NIL and distinguishes a late correction with missing counts', async () => {
  const nil = {
    ...report('lab', yesterday),
    is_nil: true,
    payload: { test_order_id: null, confirmation_event_id: null, positive_tests: 0, valid_tests: 0 },
  };
  await lab
    .post('reports/lab', { ...nil, payload: { ...nil.payload, positive_tests: null } })
    .expect(422);
  const res = await lab.post('reports/lab', nil).expect(200);
  expect(res.body.data).toMatchObject({
    late: true,
    positivity: null,
    is_nil: true,
    accepted_at: today + 'T16:00:00Z',
  });
  const query = { ...run, report_id: nil.report_id };
  expect((await lab.get('reports/schedules', query)).body.data[0].status).toBe('nil');
  await lab
    .post('reports/lab', {
      ...nil,
      revision: 2,
      is_nil: false,
      payload: { ...nil.payload, positive_tests: null, valid_tests: null },
    })
    .expect(200);
  expect((await lab.get('reports/schedules', query)).body.data[0]).toMatchObject({
    status: 'partial',
    missing: false,
    next_revision: 3,
  });
  const history = (await lab.get('reports/history', { ...query, limit: 1, page: 2 }).expect(200)).body;
  expect(history.meta.total).toBe(2);
  expect(history.data[0]).toMatchObject({ revision: 1, is_nil: true });
  expect(history.data[0]).not.toHaveProperty('payload_ref');
});
it('rejects bad CSV types, limits, formulas, invalid counts, duplicate and out-of-scope rows', async () => {
  const base = report('hospital');
  const data = csv('hospital', base);
  for (const bad of [
    { filename: 'data.xlsx' },
    { csv: 'wrong\n123' },
    { csv: 'a'.repeat(32769) },
    csv('hospital', ...Array(51).fill(base)),
  ]) {
    await preview(hospital, { ...data, ...bad }).expect(422);
  }
  const invalid = csv(
    'hospital',
    base,
    base,
    { ...base, report_id: '=DANGER' },
    report('hospital', yesterday, 1, { fever_visits: -2 }),
    { ...base, report_id: 'foreign', facility_id: 'DEMO-F02' },
  );
  const result = (await preview(hospital, invalid).expect(200)).body.data;
  expect(result).toMatchObject({
    total_rows: 5,
    valid_rows: 1,
    invalid_rows: 4,
    duplicate_rows: 1,
    rejected_rows: 5,
    accepted_rows: 0,
    status: 'rejected',
  });
  expect(JSON.stringify(result)).not.toContain('DANGER');
  await confirm(hospital, result.batch_id).expect(409);
  expect(await db.events.countDocuments({ ...run, report_id: base.report_id })).toBe(0);
});
it('rolls back earlier rows if a later report changes after preview', async () => {
  const first = report('hospital', yesterday),
    second = report('hospital');
  const { batch_id } = (await preview(hospital, csv('hospital', first, second)).expect(200)).body.data;
  await confirm(lab, batch_id).expect(404);
  await hospital.post('reports/hospital', second, 'clinical').expect(200);
  await hospital.post('reports/hospital', second, 'clinical').expect(200);
  await hospital.post('reports/hospital', second).expect(409);
  await confirm(hospital, batch_id).expect(409);
  expect(await db.events.countDocuments({ ...run, report_id: first.report_id })).toBe(0);
  expect(await db.audit.countDocuments({ resource_id: first.report_id, result: 'accepted' })).toBe(0);
});
it('confirms laboratory CSV once, deduplicates diagnostic references and rechecks ownership', async () => {
  const b = report('lab');
  const { batch_id } = (await preview(lab, csv('lab', b)).expect(200)).body.data;
  expect(await db.events.countDocuments({ ...run, report_id: b.report_id })).toBe(0);
  await lab.post('reports/import/confirm', { ...run, batch_id, confirm: false }).expect(422);
  const accepted = await confirm(lab, batch_id, 'lab-import').expect(200);
  expect(accepted.body.data.reports[0]).toMatchObject({ source: 'csv', positivity: 0.3 });
  expect((await confirm(lab, batch_id, 'lab-import').expect(200)).body.data).toEqual(accepted.body.data);
  await confirm(lab, batch_id).expect(409);
  await confirm(hospital, batch_id).expect(404);
  for (const change of [{ test_order_id: 'ORD-02' }, { confirmation_event_id: 'EVT-02' }])
    await lab.post('reports/lab', report('lab', yesterday, 3, change)).expect(409);
  await lab.post('reports/lab', report('lab', today, 2)).expect(200);
  expect(await db.reportIdentifiers.countDocuments(run)).toBe(2);
});
it('flags real capacity pressure and rejects impossible subsets', async () => {
  await hospital
    .post('reports/resources', report('resources', today, 1, { dengue_occupied_beds: 96 }))
    .expect(422);
  const data = (await hospital.post('reports/resources', report('resources')).expect(200)).body.data;
  expect(data.warnings).toContain('OCCUPANCY_EXCEEDS_STAFFED');
  expect(data.district_id).toBe(district_id);
});
let firstPin;
const advance = async (target_date, expected_state_version) => {
  const queued = await admin
    .post('replay/day', { ...run, target_date, expected_state_version })
    .expect(202);
  await workOnce({
    invoke() {
      throw Error('Unexpected model call');
    },
  });
  const job = await admin.get('jobs/' + queued.body.data.job_id, run).expect(200);
  expect(job.body.data.status).toBe('partial');
  return { ...run, inference_run_id: job.body.data.inference_run_id };
};
it('publishes only observed counts and reporting coverage then opens a human investigation', async () => {
  await admin
    .post('replay/day', { ...run, target_date: tomorrow, expected_state_version: 1 })
    .expect(409);
  const staged = await preview(hospital, csv('hospital', report('hospital', yesterday))).expect(200);
  expect(staged.body.data.status).toBe('ready');
  firstPin = await advance(today, 1);
  await confirm(hospital, staged.body.data.batch_id).expect(409);
  const rows = (await officer.get('surveillance/' + district_id, firstPin).expect(200)).body.data;
  expect(rows.at(-1)).toMatchObject({
    reported_cases: null,
    fever_cases: 145,
    suspected_dengue_visits: 46,
    dengue_admissions: 8,
    valid_tests: 30,
    positive_tests: 9,
    positivity: 0.3,
    reporting_completeness: 1,
  });
  const metrics = (await officer.get('reporting/' + district_id, firstPin).expect(200)).body;
  expect(metrics.data).toMatchObject({ completeness: 1, timeliness: 1, blind_spot: null });
  expect((await officer.get('alerts', firstPin)).body).toMatchObject({
    meta: { status: 'unavailable' },
    data: [],
  });
  expect((await officer.get('risk/' + district_id, firstPin)).body.data.risk_index).toBeNull();
  const input = await buildRequest(
    await db.runs.findOne(run).lean(),
    await db.inferences.findOne(firstPin).lean(),
  );
  inferenceRequest.parse(input);
  expect(input.observations.at(-1).features).toMatchObject({
    cases_missing: 1,
    fever_input: 145,
    positivity_input: 0.3,
  });
  expect(JSON.stringify(input)).not.toMatch(/ORD-01|EVT-01|payload_ref/);
  expect(input.resources.at(-1).occupied_beds).toBe(95);
  await officer
    .post('investigation/plan', {
      ...firstPin,
      district_id,
      alert_id: null,
      assigned_user_id: 'demo_district_officer',
      notes: 'Check reporting evidence',
    })
    .expect(200);
});
it('serializes competing late revisions and preserves the prior published snapshot', async () => {
  const correction = report('hospital', today, 2, { fever_visits: 155 });
  const results = await Promise.all([1, 2].map(() => hospital.post('reports/hospital', correction)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(results.find((r) => r.status === 200).body.data.late).toBe(true);
  const pin = await advance(tomorrow, 2);
  for (const [scope, expected] of [
    [firstPin, 145],
    [pin, 155],
  ]) {
    const rows = (
      await officer.get('surveillance/' + district_id, { ...scope, from: today, to: today }).expect(200)
    ).body.data;
    expect(rows[0].fever_cases).toBe(expected);
  }
  const baseline = (
    await officer.get('reporting/' + district_id, { ...run, inference_run_id: 'inf_portal_initial' })
  ).body.data;
  expect(baseline.received_reports).toBe(0);
  await admin.post('replay/day', { ...run, target_date: today, expected_state_version: 3 }).expect(409);
});
it('creates scoped reporting accounts, rejects escalation and revokes reassigned sessions', async () => {
  const email = 'newlab@demo.invalid';
  const body = { ...run, email, password, role: 'laboratory_reporter', facility_ids: ['DEMO-L01'] };
  await officer.post('reporting/accounts/save', body).expect(403);
  await admin.post('reporting/accounts/save', { ...body, role: 'state_admin' }).expect(422);
  await admin.post('reporting/accounts/save', { ...body, role: 'hospital_reporter' }).expect(422);
  const saved = (await admin.post('reporting/accounts/save', body).expect(200)).body.data;
  expect(saved).not.toHaveProperty('password_hash');
  const member = await login(body.role, email);
  const update = {
    ...run,
    user_id: saved.user_id,
    active: true,
    expected_version: 1,
    facility_ids: ['DEMO-F01'],
  };
  await admin.post('reporting/accounts/save', update).expect(200);
  await admin.post('reporting/accounts/save', update).expect(409);
  await member.get('reports/history').expect(401);
  const reassigned = await login(body.role, email);
  await reassigned.get('reports/history', { ...run, facility_id: 'DEMO-L01' }).expect(403);
  await admin
    .post('reporting/accounts/save', { ...update, active: false, expected_version: 2 })
    .expect(200);
  await reassigned.get('reports/schedules').expect(401);
}, 15000);

it('prevents stale or expired CSV confirmation from changing the ledger', async () => {
  const proposal = report('hospital', tomorrow);
  const body = csv('hospital', proposal);
  const ready = (await preview(hospital, body).expect(200)).body.data;
  const query = { batch_id: ready.batch_id };
  await db.imports.updateOne(query, { $set: { expires_at: new Date(0) } });
  const result = await confirm(hospital, ready.batch_id);
  expect([404, 409]).toContain(result.status);
  expect(await db.events.countDocuments({ ...run, report_id: proposal.report_id })).toBe(0);
});
it('preserves an accepted NIL through a blank CSV correction without converting unknowns to zeros', async () => {
  const entry = report('resources', tomorrow);
  entry.is_nil = true;
  entry.payload = { staffed_beds: 0, occupied_beds: 0, dengue_occupied_beds: 0, stock_units: 0 };
  const nil = await preview(hospital, csv('resources', entry)).expect(200);
  await confirm(hospital, nil.body.data.batch_id).expect(200);
  const correction = {
    ...entry,
    revision: 2,
    is_nil: false,
    payload: { ...entry.payload, occupied_beds: null },
  };
  const result = await preview(hospital, csv('resources', correction)).expect(200);
  await confirm(hospital, result.body.data.batch_id).expect(200);
  const rows = (
    await hospital.get('reports/history', { ...run, report_id: entry.report_id }).expect(200)
  ).body.data;
  expect(rows[0]).toMatchObject({ partial: true, is_nil: false, payload: { occupied_beds: null } });
  expect(rows[1]).toMatchObject({ partial: false, is_nil: true, payload: { occupied_beds: 0 } });
});
it('quotes and neutralizes exported validation cells and omits payloads', () => {
  const exported = validationCsv({
    rows: [
      {
        row: 2,
        status: 'invalid',
        report_id: '-1',
        errors: [' =1+2'],
        warnings: ['a,"b"'],
        payload: 'private',
      },
    ],
  });
  expect(exported).toContain("' =1+2");
  expect(exported).toContain("'-1");
  expect(exported).toContain('a,""b""');
  expect(exported).not.toContain('private');
});
