import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import Parser from '@apidevtools/swagger-parser';
import db from '../app/models/index.js';
import { connect, migrate } from '../app/db/connect.js';
import { seed } from '../app/seed.js';
import { createApp } from '../app/api/app.js';
import { createClient } from '../app/clients/ml.js';
import { workOnce } from '../app/workers/replay.js';
import overview from './mock_overview.json' with { type: 'json' };
import { buildRequest, dueReports } from '../app/services/observations.js';
import { cutoff, features } from '../app/core/utils.js';
const config = { origin: 'http://localhost:5173', secret: randomUUID(), secure: false };
const password = randomUUID(),
  client = createClient(config);
const app = createApp(config, client, pino({ level: 'silent' }));
const run = { simulation_run_id: 'run_demo' },
  pin = { ...run, inference_run_id: 'inf_demo_001' },
  district_id = 'DEMO-D01';
const admin = 'state_admin';
const login = async (role = admin) => {
  const agent = request.agent(app);
  const response = await agent
    .post('/api/auth/login')
    .send({ email: role + '@demo.invalid', password })
    .expect(200);
  const csrf = response.body.data.csrf_token;
  const post = (route, body, key = randomUUID()) =>
    agent
      .post('/api/' + route)
      .set({ 'X-CSRF-Token': csrf, Origin: config.origin, 'Idempotency-Key': key })
      .send(body);
  const get = (route, query = pin) => agent.get('/api/' + route).query(query);
  return { agent, csrf, post, get, response };
};
let state, officer, reporter, analyst;
const testDb = 'epiwatch_test_' + randomUUID().replaceAll('-', '');
beforeAll(async () => {
  const uri = process.env.TEST_MONGODB_URI;
  if (!uri) throw Error('Set TEST_MONGODB_URI to a disposable replica set');
  await connect(uri, { dbName: testDb });
  expect(db.runs.db.name).toBe(testDb);
  await migrate();
  await seed(password);
  [state, officer, reporter, analyst] = await Promise.all(
    [admin, 'district_officer', 'hospital_reporter', 'analyst'].map(login),
  );
}, 30000);
afterAll(async () => {
  if (db.runs.db.name === testDb) await db.runs.db.dropDatabase();
  await db.runs.db.close();
});
const plan = {
  ...pin,
  ...{ district_id },
  alert_id: 'alert_inf_demo_001',
  assigned_user_id: 'demo_district_officer',
  notes: 'Check evidence',
};
const allocate = { ...pin, resource_type: 'staff', available_units: 7, minimum_reserve: 2 };
describe('EpiWatch', () => {
  it('validates OpenAPI, health and protected reads', async () => {
    await request(app).get('/health').expect(200);
    await request(app).get('/api/overview').expect(401);
    const spec = (await state.agent.get('/api/openapi.json').expect(200)).body;
    expect(Object.keys(spec.paths)).toHaveLength(28);
    await Parser.validate(spec);
    await state.agent.get('/api/auth/me').expect(200);
    await state.post('auth/register', { role: admin }).expect(404);
  });
  it('rotates cookies and rejects reuse, CSRF and logout replay', async () => {
    const { agent, csrf, response, post } = await login();
    const cookies = response.headers['set-cookie'];
    expect(cookies.every((c) => c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true);
    await agent.post('/api/allocate').set('Origin', config.origin).send(allocate).expect(403);
    await agent
      .post('/api/allocate')
      .set('X-CSRF-Token', csrf)
      .set('Origin', 'https://invalid.example')
      .send(allocate)
      .expect(403);
    const next = await post('auth/refresh', {}).expect(200);
    expect(next.body.data.csrf_token).not.toEqual(csrf);
    await request(app)
      .post('/api/auth/refresh')
      .set(
        'Cookie',
        cookies.map((c) => c.split(';')[0]),
      )
      .set('Origin', config.origin)
      .set('X-CSRF-Token', csrf)
      .expect(401);
    await agent
      .post('/api/auth/logout')
      .set('Origin', config.origin)
      .set('X-CSRF-Token', next.body.data.csrf_token)
      .expect(200);
    await agent.get('/api/auth/me').expect(401);
  });
  it('rejects invalid credentials, overlong passwords and malformed input', async () => {
    const email = admin + '@demo.invalid';
    await request(app).post('/api/auth/login').send({ email, password: randomUUID() }).expect(401);
    await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'é'.repeat(37) })
      .expect(422);
    await request(app).post('/api/auth/login').type('json').send('{').expect(400);
    await state.get('overview', {}).expect(422);
    await state.get('alerts', { ...pin, limit: 201 }).expect(422);
    await state.get('forecast/' + district_id, { ...pin, horizon_days: 8 }).expect(422);
    await state.get('reporting/' + district_id, { ...pin, from: '2020-01-01' }).expect(400);
    await state.get('overview', { ...pin, inference_run_id: 'unknown' }).expect(404);
  });
  it('matches the supplied overview and runs the investigation smoke flow', async () => {
    const result = await state.get('overview').expect(200);
    expect(result.body).toEqual({
      ...overview,
      meta: { ...overview.meta, request_id: expect.any(String) },
    });
    const alerts = await state.get('alerts', { ...pin, level: 'high' }).expect(200);
    expect(alerts.body.data[0].alert_id).toBe(plan.alert_id);
    expect(alerts.body.meta.total).toBe(1);
    const forecast = await state.get('forecast/' + district_id).expect(200);
    expect(forecast.body.data.points).toHaveLength(7);
    expect(forecast.body.data.points[0].target_date).toBe('2023-09-18');
    const scenario = await state
      .post('simulate', { ...pin, district_id, horizon_days: 14, assumptions: { additional_staff: 2 } })
      .expect(200);
    expect(scenario.body.data.result.staff_gap).toBe(4);
    const created = await officer.post('investigation/plan', plan, 'same').expect(200);
    const again = await officer.post('investigation/plan', plan, 'same').expect(200);
    expect(again.body.data).toEqual(created.body.data);
    await officer.post('investigation/plan', { ...plan, notes: 'different' }, 'same').expect(409);
    const target_id = created.body.data.investigation_id;
    const review = {
      ...pin,
      target_type: 'investigation',
      target_id,
      decision: 'investigate',
      reason: 'review',
      expected_version: 1,
    };
    await officer.post('reviews', review).expect(200);
    await officer.post('reviews', review).expect(409);
    const reviews = await Promise.all(
      ['confirm', 'reject'].map((decision) =>
        officer.post('reviews', { ...review, decision, expected_version: 2 }),
      ),
    );
    expect(reviews.map((r) => r.status).sort()).toEqual([200, 409]);
    const detail = await officer.get('investigations/' + target_id).expect(200);
    expect(detail.body.data.reviews).toHaveLength(2);
    expect(await db.audit.countDocuments({ resource_id: target_id })).toBe(3);
  });
  it('scopes roles, districts, assignments and facilities', async () => {
    expect((await officer.get('overview')).body.data.districts).toHaveLength(1);
    await officer.get('risk/DEMO-D02').expect(403);
    await officer.post('investigation/plan', { ...plan, assigned_user_id: 'demo_analyst' }).expect(422);
    await analyst.post('investigation/plan', plan).expect(403);
    await reporter.get('overview').expect(403);
    await reporter.get('facilities', { ...pin, district_id: 'DEMO-D02' }).expect(403);
    expect((await reporter.get('facilities', { ...pin, district_id })).body.data).toHaveLength(1);
    await officer.post('allocate', allocate).expect(403);
  });
  it('reads the other contract views without exposing storage fields', async () => {
    for (const path of [
      'simulation-runs',
      'districts',
      'surveillance/' + district_id,
      'reporting/' + district_id,
      'clusters',
      'resources/' + district_id,
      'risk/' + district_id,
      'data-quality',
      'investigations',
    ]) {
      const response = await state.get(path, path === 'simulation-runs' ? {} : pin).expect(200);
      expect(JSON.stringify(response.body)).not.toMatch(/"_id"|password_hash|token_hash|payload_ref/);
    }
  });
  it('bounds recommendations and requires explicit approval', async () => {
    await state.post('allocate', { ...allocate, resource_type: 'beds' }).expect(422);
    await state.post('allocate', { ...allocate, minimum_reserve: 8 }).expect(422);
    const replies = await Promise.all([1, 2].map(() => state.post('allocate', allocate, 'shared')));
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    expect(replies[0].body.data).toEqual(replies[1].body.data);
    const { plan_id, status, allocations } = replies[0].body.data;
    expect(status).toBe('proposed');
    expect(allocations.reduce((s, r) => s + r.allocated_units, 0)).toBe(5);
    const body = {
      ...pin,
      target_type: 'allocation_plan',
      target_id: plan_id,
      expected_version: 1,
      decision: 'approve',
      reason: 'verified',
    };
    await officer.post('reviews', body).expect(403);
    await state.post('reviews', body).expect(200);
    await state.post('reviews', body).expect(409);
  });
  it('validates NIL, revisions and deadlines for all three channels', async () => {
    const date = '2023-09-18';
    const report = {
      ...run,
      report_id: 'DEMO-F01_lab_' + date,
      revision: 1,
      facility_id: 'DEMO-F01',
      channel: 'lab',
      period_start: date,
      period_end: date,
      submitted_at: cutoff(date).toISOString(),
      is_nil: true,
      payload: { test_order_id: null, confirmation_event_id: null, valid_tests: 0, positive_tests: 0 },
    };
    await reporter.post('reports/lab', { ...report, facility_id: 'DEMO-F02' }).expect(403);
    await reporter
      .post('reports/lab', { ...report, payload: { ...report.payload, valid_tests: null } })
      .expect(422);
    await reporter.post('reports/lab', report).expect(200);
    await reporter.post('reports/lab', report).expect(409);
    await reporter
      .post('reports/lab', {
        ...report,
        is_nil: false,
        revision: 2,
        payload: { ...report.payload, valid_tests: null },
      })
      .expect(200);
    await reporter
      .post('reports/hospital', {
        ...report,
        revision: 2,
        channel: 'hospital',
        report_id: 'DEMO-F01_hospital_' + date,
        payload: { fever_visits: 0, suspected_dengue_visits: 0, admissions: 0, discharges: 0 },
      })
      .expect(200);
    await reporter
      .post('reports/resources', {
        ...report,
        channel: 'resources',
        report_id: 'DEMO-F01_resources_' + date,
        payload: { staffed_beds: 0, occupied_beds: 0, dengue_occupied_beds: 0, stock_units: 0 },
      })
      .expect(200);
    const demo = await db.runs.findOne(run);
    const counts = async (time) =>
      (await dueReports(demo, time, date)).find((r) => r.district_id === district_id && r.date === date);
    expect((await counts(cutoff(date))).received_reports).toBe(1);
    expect((await counts(new Date())).received_reports).toBe(3);
  });
  it('pins inference, advances once, rejects stale state and preserves the pointer on failure', async () => {
    const body = { ...run, target_date: '2023-09-18', expected_state_version: 1 };
    const accepted = await state.post('replay/day', body, 'step').expect(202);
    await state.post('replay/day', body).expect(409);
    const job = accepted.body.data;
    const input = await buildRequest(
      await db.runs.findOne(run),
      await db.inferences.findOne({ job_id: job.job_id }),
    );
    expect(Object.keys(input.observations[0].features)).toEqual(features);
    expect(input.observations.every((o) => o.date <= body.target_date)).toBe(true);
    expect(await workOnce(client)).toBe(true);
    const done = await state.get('jobs/' + job.job_id, {}).expect(200);
    expect(done.body.data.status).toBe('partial');
    expect((await state.get('overview', run)).body.meta.inference_run_id).toBe(job.inference_run_id);
    expect((await state.get('overview')).body.data).toEqual(overview.data);
    await state.post('replay/day', body).expect(409);
    const queued = await state
      .post('replay/day', { ...body, expected_state_version: 2, target_date: '2023-09-19' })
      .expect(202);
    await workOnce({
      invoke: async () => {
        throw Error('unavailable');
      },
    });
    expect((await state.get('jobs/' + queued.body.data.job_id, {})).body.data.status).toBe('failed');
    expect((await state.get('overview', run)).body.meta.inference_run_id).toBe(job.inference_run_id);
  });
});
