import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import request from 'supertest';
import pino from 'pino';
import db from '../app/models/index.js';
import { connect, migrate } from '../app/db/connect.js';
import { seed } from '../app/seed.js';
import { createApp } from '../app/api/app.js';
import { createClient } from '../app/clients/ml.js';
import { buildRequest } from '../app/services/observations.js';
import { workOnce } from '../app/workers/replay.js';
import { normalizeResult, inferenceRequest } from '../app/validators/ml.js';
const sort = (rows) =>
  rows.toSorted((a, b) => (a.date + a.district_id).localeCompare(b.date + b.district_id));
const { input, schedule, revisions } = JSON.parse(readFileSync(0, 'utf8'));
const {
  simulation_run_id,
  data_mode,
  as_of_timestamp,
  config_version,
  feature_version,
  snapshot_version,
} = input;
const run = { simulation_run_id, data_mode };
const options = {
  mlUrl: process.env.ML_URL,
  token: process.env.ML_TOKEN,
  httpMock: true,
  timeout: 30000,
};
const client = createClient(options);
inferenceRequest.parse(input);
assert.equal(await client.health(), 'partial');
await assert.rejects(
  createClient({ ...options, token: randomUUID() }).invoke('infer', input),
  /authentication failed/,
);
await assert.rejects(client.invoke('infer', { ...input, config_version: 'wrong' }), /Incompatible/);
for (const action of ['simulate', 'allocate']) {
  await assert.rejects(
    client.invoke(action, {
      ...input,
      resource_type: 'staff',
      district_id: 'DEMO-D01',
      available_units: 5,
      minimum_reserve: 1,
      assumptions: { extra_staff: 1 },
      model_version: 'test-v1',
      evidence: [
        {
          district_id: 'DEMO-D01',
          target_date: '2023-02-17',
          gap: 1,
          unit: 'staff',
          resource_type: 'staff',
        },
      ],
    }),
    /Shield unavailable/,
  );
}
const reference = JSON.parse(readFileSync(process.env.NEXUS_REFERENCE, 'utf8'));
const validated = normalizeResult(reference, input);
assert.equal(validated.nexus.length, 1);
assert.ok(validated.pulse.every((row) => row.alert_id));
console.log('FastAPI health, auth, versions and both Shield contracts passed');
const dbName = 'epiwatch_live_' + randomUUID().replaceAll('-', '');
await connect(process.env.TEST_MONGODB_URI, { dbName });
try {
  assert.equal(db.runs.db.name, dbName);
  await migrate();
  const password = randomUUID();
  await seed(password);
  await db.runs.updateOne(run, {
    $set: { start_date: '2023-01-01', feature_version, config_version, snapshot_version },
  });
  const source = { source_ref: 'nexus-smoke', source_version: snapshot_version };
  await db.adjacency.insertMany(
    input.adjacency.map((r) => ({ ...r, ...source, graph_version: 'mock-v1', method: 'fixture' })),
  );
  await db.surveillance.insertMany(
    input.observations.map((r) => ({
      ...r,
      ...run,
      ...source,
      as_of_timestamp,
      reported_cases: r.features.case_count_input,
      fever_cases: r.features.fever_input,
      completeness: r.features.reporting_completeness,
    })),
  );
  await db.schedules.insertMany(
    schedule.map(({ date, ...r }) => ({
      ...r,
      channel: 'hospital',
      period_start: date,
      period_end: date,
    })),
  );
  await db.events.insertMany(revisions.map((r) => ({ ...r, payload_ref: r.report_id })));
  const origin = 'http://localhost:5173',
    logger = pino({ level: 'warn' });
  const app = createApp({ origin, secret: randomUUID(), secure: false }, client, logger);
  const agent = request.agent(app);
  const auth = await agent
    .post('/api/auth/login')
    .send({ email: 'state_admin@demo.invalid', password })
    .expect(200);
  const {
    body: { data: job },
  } = await agent
    .post('/api/replay/day')
    .set({ Origin: origin, 'X-CSRF-Token': auth.body.data.csrf_token, 'Idempotency-Key': randomUUID() })
    .send({ simulation_run_id, target_date: '2023-02-16', expected_state_version: 1 })
    .expect(202);
  let publishedRisk;
  await workOnce(
    {
      invoke: async (action, req) => {
        for (const table of ['observations', 'reporting', 'adjacency', 'resources'])
          assert.deepEqual(sort(req[table]), sort(input[table]), table);
        const output = await client.invoke(action, req); publishedRisk = output.prism.find(r => r.district_id === 'DEMO-D01')?.risk_index ?? null; return output;
      },
    },
    logger,
  );
  const result = await db.inferences.findOne({ job_id: job.job_id }).lean();
  assert.equal(result.status, 'partial', result.error_summary);
  const get = async (path, inference_run_id = job.inference_run_id) =>
    (
      await agent
        .get('/api/' + path)
        .query({ simulation_run_id, inference_run_id })
        .expect(200)
    ).body;
  assert.equal((await get('alerts')).data.length, 2);
  assert.equal((await get('clusters')).data.length, 1);
  assert.ok((await get('reporting/DEMO-D01')).data.history.length >= 28);
  assert.equal((await get('risk/DEMO-D01')).data.risk_index, publishedRisk);
  assert.equal((await get('forecast/DEMO-D01')).meta.status, 'unavailable');
  assert.equal((await get('overview', 'inf_demo_001')).data.summary.reported_cases, 46);
  console.log(
    'Express replay, Mongo publication, historical pin and partial reads passed',
    result.model_versions,
  );
  // Exercise the new aggregate contract independently of publication.
  const portal = { simulation_run_id: 'run_portal' };
  const collection = JSON.parse(readFileSync('postman/EpiWatch.postman_collection.json', 'utf8'));
  for (const [role, channel] of [
    ['hospital_reporter', 'hospital'],
    ['laboratory_reporter', 'lab'],
  ]) {
    const reporter = request.agent(app);
    const session = await reporter
      .post('/api/auth/login')
      .send({ email: role + '@demo.invalid', password })
      .expect(200);
    const body = collection.item
      .flatMap((group) => group.item)
      .filter((item) => item.request.url.endsWith('/reports/' + channel))
      .map((item) => JSON.parse(item.request.body.raw))
      .find((row) => row.simulation_run_id === portal.simulation_run_id);
    await reporter
      .post('/api/reports/' + channel)
      .set({
        Origin: origin,
        'X-CSRF-Token': session.body.data.csrf_token,
        'Idempotency-Key': randomUUID(),
      })
      .send(body)
      .expect(200);
  }
  const queued = await agent
    .post('/api/replay/day')
    .set({ Origin: origin, 'X-CSRF-Token': auth.body.data.csrf_token, 'Idempotency-Key': randomUUID() })
    .send({ ...portal, target_date: '2023-09-18', expected_state_version: 1 })
    .expect(202);

  await workOnce(client, logger);
  const portalJob = await db.inferences.findOne({ job_id: queued.body.data.job_id }).lean();
  assert.equal(portalJob.status, 'partial');
  const payload = await buildRequest(await db.runs.findOne(portal).lean(), portalJob);
  assert.equal(payload.observations.at(-1).features.positivity_input, 0.3);
  const echo = await createClient({ ...options, mlUrl: process.env.PORTAL_ML_URL }).invoke(
    'infer',
    payload,
  );
  assert.equal(echo.echo[0].completeness, 2 / 3);
  assert.equal(echo.engine_statuses.pulse.status, 'unavailable');
  console.log('Portal submissions and as-of aggregates accepted by real HTTP Echo, coverage 2/3');
} finally {
  if (db.runs.db.name === dbName) await db.runs.db.dropDatabase();
  await db.runs.db.close();
}
