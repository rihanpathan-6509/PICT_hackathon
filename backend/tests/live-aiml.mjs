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
  const agent = request.agent(
    createApp({ origin, secret: randomUUID(), secure: false }, client, logger),
  );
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
  await workOnce(
    {
      invoke: async (action, req) => {
        for (const table of ['observations', 'reporting', 'adjacency', 'resources'])
          assert.deepEqual(sort(req[table]), sort(input[table]), table);
        return client.invoke(action, req);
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
  assert.equal((await get('risk/DEMO-D01')).data.risk_index, null);
  assert.equal((await get('forecast/DEMO-D01')).meta.status, 'unavailable');
  assert.equal((await get('overview', 'inf_demo_001')).data.summary.reported_cases, 46);
  console.log(
    'Express replay, Mongo publication, historical pin and partial reads passed',
    result.model_versions,
  );
} finally {
  if (db.runs.db.name === dbName) await db.runs.db.dropDatabase();
  await db.runs.db.close();
}
