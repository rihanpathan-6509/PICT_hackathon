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
    expect(Object.keys(spec.paths)).toHaveLength(41);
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

describe('Session and command boundaries', () => {
  it('revokes both cookies even when the logout URL ends in a slash', async () => {
    const session = await login();
    const logout = await session.post('auth/logout/', {}).expect(200);
    expect(logout.body.data).toEqual({ status: 'ok' });
    await session.agent.get('/api/auth/me').expect(401);
  });
  it('allows just one rotation of a refresh session under concurrent requests', async () => {
    const { csrf, response } = await login();
    const cookies = response.headers['set-cookie'].map((c) => c.split(';')[0]);
    const refresh = () =>
      request(app)
        .post('/api/auth/refresh')
        .set('Cookie', cookies)
        .set('Origin', config.origin)
        .set('X-CSRF-Token', csrf);
    const results = await Promise.all([refresh(), refresh()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    await request(app).get('/api/auth/me').set('Cookie', cookies).expect(401);
  });
  it('enforces idempotency and rejects commands without a key before any writes', async () => {
    const before = await db.plans.countDocuments();
    const res = await state.agent
      .post('/api/allocate')
      .set({ 'X-CSRF-Token': state.csrf, Origin: config.origin })
      .send(allocate)
      .expect(400);
    expect(res.body).toMatchObject({
      error: { code: 'BAD_REQUEST', details: [] },
      meta: { request_id: expect.any(String) },
    });
    expect(await db.plans.countDocuments()).toBe(before);
  });
  it('prevents an idempotency receipt from bypassing a later role change', async () => {
    const member = await login();
    const saved = await member.post('allocate', allocate, 'retained').expect(200);
    const account = { user_id: 'demo_state_admin' };
    try {
      await db.users.updateOne(account, { $set: { role: 'analyst' } });
      await member.post('allocate', allocate, 'retained').expect(403);
    } finally {
      await db.users.updateOne(account, { $set: { role: 'state_admin' } });
    }
    const again = await member.post('allocate', allocate, 'retained').expect(200);
    expect(again.body.data).toEqual(saved.body.data);
  });
  it('rejects ambiguous multi-value queries and returns bounded pagination', async () => {
    await state.get('alerts', { ...pin, limit: ['2', '3'] }).expect(422);
    const res = await state.get('alerts', { ...pin, limit: 1, page: 2 }).expect(200);
    expect(res.body.meta).toMatchObject({ limit: 1, page: 2, total: 1, ...pin });
    expect(res.body.data).toEqual([]);
  });
  it('never counts a missing lab denominator or a partial NIL report as zero', async () => {
    const body = {
      ...run,
      report_id: 'DEMO-F01_lab_2023-09-19',
      revision: 1,
      facility_id: 'DEMO-F01',
      channel: 'lab',
      period_start: '2023-09-19',
      period_end: '2023-09-19',
      submitted_at: cutoff('2023-09-19').toISOString(),
      is_nil: true,
      payload: {
        test_order_id: null,
        confirmation_event_id: null,
        valid_tests: null,
        positive_tests: 0,
      },
    };
    await reporter.post('reports/lab', body).expect(422);
    await reporter
      .post('reports/lab', {
        ...body,
        is_nil: false,
        payload: {
          ...body.payload,
          valid_tests: 1,
          positive_tests: 2,
          test_order_id: 'test1',
          confirmation_event_id: 'evt1',
        },
      })
      .expect(422);
    expect(await db.events.countDocuments({ report_id: body.report_id })).toBe(0);
  });
});

describe('Snapshot integrity', () => {
  it('includes all facilities in bed totals and propagates an unknown measure', async () => {
    const extra = {
      ...run,
      district_id,
      source_ref: 'test-extra',
      source_version: 'v1',
      data_mode: 'mock',
      date: '2023-09-17',
      as_of_timestamp: cutoff('2023-09-17'),
    };
    try {
      await db.resources.insertMany(
        Array.from({ length: 1001 }, (_, i) => ({
          ...extra,
          facility_id: 'extra-' + i,
          staffed_beds: 2,
          occupied_beds: i === 1000 ? null : 1,
        })),
      );
      const res = await state.get('resources/' + district_id).expect(200);
      expect(res.body.data.observed).toEqual({ staffed_beds: 2102, occupied_beds: null });
      const input = await buildRequest(await db.runs.findOne(run), await db.inferences.findOne(pin));
      const rows = input.resources.filter((r) => r.district_id === district_id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject(res.body.data.observed);
      expect(rows[0]).not.toHaveProperty('facility_id');
    } finally {
      await db.resources.deleteMany(extra);
    }
  });
  it('returns 503 for an unpublished simulation and prevents cross-run pinning', async () => {
    const simulation_run_id = 'unpublished-test';
    const demo = await db.runs.findOne(run).lean();
    await db.runs.create({
      ...demo,
      _id: undefined,
      simulation_run_id,
      data_mode: 'simulation',
      current_inference_run_id: null,
      current_as_of_timestamp: null,
    });
    try {
      const response = await state.get('overview', { simulation_run_id }).expect(503);
      expect(response.body.error.code).toBe('UNAVAILABLE');
      await state.get('overview', { ...pin, simulation_run_id }).expect(404);
      await state.post('allocate', { ...allocate, simulation_run_id }).expect(404);
    } finally {
      await db.runs.deleteOne({ simulation_run_id });
    }
  });
  it('rolls back partially inserted outputs when publication fails', async () => {
    const previous = await db.runs.findOne(run).lean();
    const reply = await state
      .post('replay/day', {
        ...run,
        expected_state_version: previous.state_version,
        target_date: '2023-09-19',
      })
      .expect(202);
    const { job_id, inference_run_id } = reply.body.data;
    await workOnce({
      invoke: async (action, input) => {
        const output = await client.invoke(action, input);
        output.prism.push(output.prism[0]);
        return output;
      },
    });
    expect((await state.get('jobs/' + job_id, {})).body.data.status).toBe('failed');
    expect(await db.alerts.countDocuments({ inference_run_id })).toBe(0);
    expect(await db.cases.countDocuments({ inference_run_id })).toBe(0);
    expect((await db.runs.findOne(run)).current_inference_run_id).toBe(
      previous.current_inference_run_id,
    );
    await state.get('overview', { ...run, inference_run_id }).expect(404);
  });
});

describe('Confirmed Bridge contract', () => {
  const change = (target_id, expected_version = 1) => ({
    ...pin,
    target_id,
    expected_version,
    reason: 'Review evidence',
  });
  const units = (a, b) => [
    { district_id, allocated_units: a },
    { district_id: 'DEMO-D02', allocated_units: b },
  ];
  const proposal = async () =>
    change((await state.post('allocate', allocate).expect(200)).body.data.plan_id);
  it('authorizes reassignment against case geography, active role and version', async () => {
    const create = async (d) =>
      change(
        (
          await state
            .post('investigation/plan', {
              ...plan,
              district_id: d,
              assigned_user_id: 'demo_state_admin',
              alert_id: null,
            })
            .expect(200)
        ).body.data.investigation_id,
      );
    const body = { ...(await create(district_id)), assigned_user_id: 'demo_district_officer' };
    const other = { ...(await create('DEMO-D02')), assigned_user_id: body.assigned_user_id };
    await officer.post('bridge/reassign', other).expect(403);
    await state.post('bridge/reassign', other).expect(422);
    await analyst.post('bridge/reassign', body).expect(403);
    await state.post('bridge/reassign', { ...body, assigned_user_id: 'demo_analyst' }).expect(422);
    await officer.post('bridge/reassign', body).expect(200);
    await officer.post('bridge/reassign', body).expect(409);
    const query = { ...pin, target_type: 'investigation', target_id: body.target_id };
    await officer.get('bridge/audit', { ...query, target_id: other.target_id }).expect(403);
    const logs = (await officer.get('bridge/audit', query).expect(200)).body.data;
    expect(logs[0]).toMatchObject({
      version: 2,
      previous_assignee: 'demo_state_admin',
      assigned_user_id: body.assigned_user_id,
    });
    expect(logs[0]).not.toHaveProperty('reason');
    const review = { ...query, reason: 'Check closed state' };
    await state.post('reviews', { ...review, expected_version: 2, decision: 'investigate' }).expect(200);
    await state.post('reviews', { ...review, expected_version: 3, decision: 'confirm' }).expect(200);
    await state.post('bridge/reassign', { ...body, expected_version: 4 }).expect(409);
  });
  it('rejects duplicate, missing, over-demand, unchanged and reserve-breaking replacements', async () => {
    const b = await proposal();
    const allocations = units(4, 1);
    await officer.post('bridge/revise', { ...b, allocations }).expect(403);
    for (const bad of [
      [allocations[0]],
      [allocations[0], allocations[0]],
      units(1, 3),
      units(5, 0),
      units(5, 1),
      units(-1, 0),
    ]) {
      await state.post('bridge/revise', { ...b, allocations: bad }).expect(422);
    }
    const movement = { ...b, district_id, units: 1 };
    await state.post('bridge/dispatch', movement).expect(409);
    await state.post('bridge/revise', { ...b, allocations }).expect(200);
    await state.post('bridge/revise', { ...b, allocations }).expect(409);
    const review = { ...b, target_type: 'allocation_plan', decision: 'reject' };
    await state.post('reviews', review).expect(409);
    await state.post('reviews', { ...review, expected_version: 2 }).expect(200);
    await state.post('bridge/dispatch', { ...movement, expected_version: 3 }).expect(409);
    const saved = await db.revisions.find({ plan_id: b.target_id }).sort({ version: 1 });
    expect(saved.map((r) => r.allocations[0].allocated_units)).toEqual([5, 4]);
  });
  it('serializes concurrent approvals and tracks district-scoped delivery exactly once', async () => {
    const b = await proposal();
    await state.post('bridge/revise', { ...b, allocations: units(4, 1) }).expect(200);
    const review = { ...b, expected_version: 2, target_type: 'allocation_plan', decision: 'approve' };
    await officer.post('reviews', review).expect(403);
    const race = await Promise.all([1, 2].map(() => state.post('reviews', review)));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const move = { ...b, expected_version: 3, district_id, units: 4 };
    await officer.post('bridge/dispatch', move).expect(403);
    await state.post('bridge/dispatch', { ...move, units: 5 }).expect(422);
    await state.post('bridge/dispatch', move, 'ship').expect(200);
    await state.post('bridge/dispatch', move, 'ship').expect(200);
    const receive = { ...move, expected_version: 4 };
    await state.post('bridge/receive', receive).expect(403);
    await officer.post('bridge/receive', { ...receive, district_id: 'DEMO-D02' }).expect(403);
    await officer.post('bridge/receive', { ...receive, units: 5 }).expect(422);
    await officer.post('bridge/receive', receive).expect(200);
    await state
      .post('bridge/dispatch', { ...move, district_id: 'DEMO-D02', expected_version: 5, units: 1 })
      .expect(200);
    const q = { ...pin, target_id: b.target_id };
    await reporter.get('bridge/progress', q).expect(403);
    const scoped = (await officer.get('bridge/progress', q).expect(200)).body.data;
    expect(scoped.progress).toBe('delivered');
    expect(scoped.allocations).toHaveLength(1);
    expect((await state.get('bridge/progress', q)).body.data.progress).toBe('partially_received');
    const logs = (
      await officer
        .get('bridge/audit', { ...q, target_type: 'allocation_plan', limit: 2, page: 1 })
        .expect(200)
    ).body;
    expect(logs.meta.total).toBe(5);
    const history = await officer
      .get('bridge/audit', { ...q, target_type: 'allocation_plan', limit: 2, page: 2 })
      .expect(200);
    const revision = history.body.data[1];
    expect(revision.version).toBe(2);
    expect(revision.allocations).toHaveLength(1);
    expect(revision.allocations[0].allocated_units).toBe(4);
    expect(logs.data.map((r) => r.action)).toEqual(['bridge/receive', 'bridge/dispatch']);
  });
  it('serializes competing proposal edits and writes only one new audit event', async () => {
    const b = await proposal();
    const revisions = await Promise.all(
      [units(4, 1), units(3, 2)].map((allocations) =>
        state.post('bridge/revise', { ...b, allocations }),
      ),
    );
    expect(revisions.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await db.revisions.countDocuments({ plan_id: b.target_id })).toBe(2);
    const q = { ...pin, target_id: b.target_id, target_type: 'allocation_plan' };
    const history = (await state.get('bridge/audit', q).expect(200)).body.data;
    expect(history.map((r) => r.version)).toEqual([2, 1]);
    const runState = await db.runs.findOne(run).lean();
    await state
      .get('bridge/audit', { ...q, inference_run_id: runState.current_inference_run_id })
      .expect(409);
  });
  it('rejects changed replay inputs on lease recovery without moving the pin', async () => {
    const before = await db.runs.findOne(run).lean();
    const { job_id } = (
      await state
        .post('replay/day', {
          ...run,
          target_date: '2023-09-19',
          expected_state_version: before.state_version,
        })
        .expect(202)
    ).body.data;
    await db.inferences.updateOne(
      { job_id },
      { $set: { status: 'running', lease_until: new Date(0), input_hash: 'changed' } },
    );
    await workOnce(client);
    expect((await db.inferences.findOne({ job_id })).status).toBe('failed');
    expect((await db.runs.findOne(run)).current_inference_run_id).toBe(before.current_inference_run_id);
  });
});
