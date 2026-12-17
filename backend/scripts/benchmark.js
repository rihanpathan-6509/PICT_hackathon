// Local only. Never use the configured application database for load fixtures.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import pino from 'pino';
import { createApp } from '../app/api/app.js';
import { createClient } from '../app/clients/ml.js';
import { workOnce } from '../app/workers/replay.js';
import { connect, migrate } from '../app/db/connect.js';
import db from '../app/models/index.js';
import { seed } from '../app/seed.js';

if (!process.argv[2]) throw Error('Pass the reference frontend/public/geography/maharashtra.json path');
const geography = JSON.parse(await readFile(process.argv[2], 'utf8'));
const names = [...new Set(geography.features.map((f) => f.properties.name))];
assert.equal(names.length, 36);
const run = { simulation_run_id: 'run_demo' };
const password = randomUUID();
const config = { origin: 'http://localhost:5173', secret: randomUUID(), secure: false };
const client = createClient(config);
const log = pino({ level: 'silent' });

async function expand() {
  const ref = { source_version: 'test-only', source_ref: 'benchmark' };
  const extra = names.slice(0, 34).map((name, i) => ({
    ...ref,
    district_id: 'LOAD-' + (i + 10),
    name,
    state_id: 'DEMO',
    geometry: null,
  }));
  await db.districts.insertMany(extra);
  await db.runs.updateOne(run, {
    $push: { district_ids: { $each: extra.map((d) => d.district_id) } },
  });
  await db.facilities.insertMany(
    Array.from({ length: 201 }, (_, i) => ({
      ...ref,
      district_id: 'DEMO-D01',
      facility_id: 'LOAD-F' + (100 + i),
      name: 'Test site ' + i,
      facility_type: 'hospital',
      synthetic: true,
      capabilities: ['hospital'],
      location: null,
      operational_from: '2023-09-17',
    })),
  );
}
async function plans() {
  const district_id = 'DEMO-D01',
    date = '2023-09-17';
  const { current_as_of_timestamp: as_of_timestamp } = await db.runs.findOne(run);
  const sites = db.facilities
    .find({
      district_id,
      operational_from: { $lte: date },
      $or: [{ operational_to: null }, { operational_to: { $gte: date } }],
    })
    .sort({ facility_id: 1 })
    .limit(200);
  const history = db.surveillance
    .find({
      ...run,
      data_mode: 'mock',
      district_id,
      as_of_timestamp,
      date: { $gte: '2023-08-19', $lte: date },
    })
    .sort({ date: 1 });
  for (const q of [sites, history]) {
    const { queryPlanner, executionStats: s } = await q.explain('executionStats');
    const plan = JSON.stringify(queryPlanner.winningPlan);
    console.log(q.model.collection.name, {
      returned: s.nReturned,
      docs: s.totalDocsExamined,
      keys: s.totalKeysExamined,
      sort: plan.includes('"SORT"'),
      index: plan.match(/"indexName":"([^"]+)"/)?.[1],
    });
  }
}
async function session(size, bulk) {
  const agent = request.agent(createApp(config, client, log));
  const auth = await agent
    .post('/api/auth/login')
    .send({ email: 'state_admin@demo.invalid', password })
    .expect(200);
  let count, bytes, errors;
  async function measure(label, fn) {
    count = bytes = 0;
    errors = {};
    const start = performance.now();
    await fn();
    console.log(size, bulk ? 'bulk' : 'legacy', label, {
      count,
      bytes,
      errors,
      ms: Math.round(performance.now() - start),
    });
  }
  async function record(req) {
    const r = await req;
    count++;
    bytes += Buffer.byteLength(r.text);
    if (r.status >= 400) {
      errors[r.status] = (errors[r.status] ?? 0) + 1;
      assert.equal(r.status, 429);
    }
    return r.body.data;
  }
  const get = (path, q) => record(agent.get('/api/' + path).query(q));
  async function load(pin, date) {
    const overview = await get('overview', pin);
    assert.equal(overview.districts.length, size);
    await Promise.all([
      get('alerts', { ...pin, from: date, to: date, limit: 200 }),
      get('clusters', pin),
      get('investigations', { ...pin, limit: 200 }),
      get('data-quality', pin),
    ]);
    if (bulk) {
      const result = await get('dashboard', pin);
      assert.equal(result.districts.length, size);
      if (size === 36)
        assert.ok(
          result.districts.filter((d) => d.district_id.startsWith('LOAD-')).every((d) => d.partial),
        );
      return;
    }
    const queue = [...overview.districts];
    async function worker() {
      while (queue.length) {
        const { district_id: id } = queue.shift();
        await Promise.all([
          ...['surveillance', 'reporting', 'risk'].map((route) => get(route + '/' + id, pin)),
          ...['forecast', 'resources'].map((route) =>
            get(route + '/' + id, { ...pin, horizon_days: 14 }),
          ),
          get('facilities', { ...pin, district_id: id, limit: 200 }),
        ]);
      }
    }
    await Promise.all([worker(), worker()]);
  }
  return {
    measure,
    load,
    async replay() {
      const target_date = '2023-09-18';
      const body = await record(
        agent
          .post('/api/replay/day')
          .set({
            Origin: config.origin,
            'X-CSRF-Token': auth.body.data.csrf_token,
            'Idempotency-Key': randomUUID(),
          })
          .send({ ...run, target_date, expected_state_version: 1 }),
      );
      await workOnce(client);
      const job = await get('jobs/' + body.job_id, run);
      assert.ok(['partial', 'succeeded'].includes(job.status));
      const pointer = (await get('simulation-runs', {})).find(
        (r) => r.simulation_run_id === run.simulation_run_id,
      );
      assert.equal(pointer.current_inference_run_id, job.inference_run_id);
      await load({ ...run, inference_run_id: job.inference_run_id }, target_date);
    },
  };
}
for (const size of [2, 36])
  for (const bulk of [false, true]) {
    const name = 'epiwatch_bench_' + randomUUID().replaceAll('-', '');
    try {
      await connect('mongodb://127.0.0.1:27027/' + name + '?replicaSet=rs0&directConnection=true');
      assert.equal(db.runs.db.name, name);
      await migrate();
      await seed(password);
      if (size === 36) await expand();
      if (!bulk) await plans();
      const { measure, load } = await session(size, bulk);
      for (const label of ['initial', 'repeat'])
        await measure(label, () => load({ ...run, inference_run_id: 'inf_demo_001' }, '2023-09-17'));
      // A separate limiter window isolates publication latency from the burst above.
      const next = await session(size, bulk);
      await next.measure('replay + load', next.replay);
    } finally {
      await db.runs.db.close();
    }
  }
