// A disposable two-district browser exercise with real FastAPI inference.
// Pulse and Horizon models are fitted to synthetic fixtures for this process only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { json } from 'node:stream/consumers';
import { resolve } from 'node:path';
import bcrypt from 'bcrypt';
import pino from 'pino';
import { createServer } from '../../frontend/node_modules/vite/dist/node/index.js';
import { chromium } from '../../frontend/node_modules/playwright/index.mjs';
import { createApp } from '../app/api/app.js';
import { createClient } from '../app/clients/ml.js';
import { connect, migrate, transaction } from '../app/db/connect.js';
import db from '../app/models/index.js';
import { publish } from '../app/workers/replay.js';

const input = await json(process.stdin);
const {
  simulation_run_id,
  data_mode,
  inference_run_id,
  feature_version,
  config_version,
  snapshot_version,
} = input;
assert.equal(data_mode, 'mock');
const scope = { simulation_run_id, data_mode };
const pin = { simulation_run_id, inference_run_id };
const date = input.as_of_timestamp.slice(0, 10);
const as_of_timestamp = new Date(input.as_of_timestamp);
const versions = {
  feature_version,
  config_version,
  snapshot_version,
  graph_version: 'fictional-v1',
};
const district_ids = [...new Set(input.resources.map((row) => row.district_id))];
assert.equal(district_ids.length, 2);
const uri = process.env.TEST_MONGODB_URI;
assert.match(
  uri,
  /^mongodb:\/\/127\.0\.0\.1:\d+\/epiwatch_test\?replicaSet=demo[a-f0-9]+&directConnection=true$/,
);
const client = createClient({
  mlUrl: process.env.ML_URL,
  token: process.env.ML_TOKEN,
  httpMock: true,
  timeout: 60000,
});
assert.equal(await client.health(), 'ok');
const result = await client.invoke('infer', input);
for (const engine of ['pulse', 'echo', 'nexus', 'horizon', 'prism', 'shield']) {
  assert.notEqual(result.engine_statuses[engine].status, 'unavailable', engine);
  assert.ok(result.model_versions[engine], engine);
}
console.log('PASS FastAPI six-engine synthetic snapshot', result.model_versions);
const password = randomUUID(),
  email = 'state_admin@demo.invalid';
const port = Number(process.env.EPIWATCH_DEMO_PORT || 5193);
const origin = 'http://127.0.0.1:' + port;
let api, vite, browser;
await connect(uri);
try {
  await migrate();
  const password_hash = await bcrypt.hash(password, 12);
  await transaction(async () => {
    await db.users.create({
      role: 'state_admin',
      user_id: 'demo_state',
      email_normalized: email,
      password_hash,
      active: true,
      district_ids,
      facility_ids: [],
    });
    const run = await db.runs.create({
      ...scope,
      ...versions,
      start_date: date,
      end_date: date,
      interactive: true,
      district_ids,
      state_version: 0,
      pending_job: 'fixture',
    });
    const ref = { source_ref: 'synthetic-fixture', source_version: snapshot_version };
    for (const [kind, source_name] of [
      ['observations', 'Synthetic district observations'],
      ['resources', 'Synthetic resource capacity'],
    ]) {
      const rows = input[kind];
      const dates = rows.map(row => row.date ?? date).sort();
      await db.manifests.create({
        ...scope,
        manifest_id: ref.source_ref + '-' + kind,
        source_name,
        version: ref.source_version,
        path_or_uri: 'mock://synthetic-fixture/' + kind,
        checksum: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
        row_count: rows.length,
        date_range: { start_date: dates[0], end_date: dates.at(-1) },
        limitations: ['Two fictional districts for integration testing only'],
      });
    }
    await db.districts.insertMany(
      district_ids.map((district_id) => ({
        ...ref,
        district_id,
        name: 'Demo ' + district_id,
        state_id: 'DEMO',
        population: input.observations.find((o) => o.district_id === district_id).features
          .population,
        population_year: 2023,
        geometry: null,
      })),
    );
    await db.surveillance.insertMany(
      input.observations.map((o) => ({
        ...ref,
        ...scope,
        ...o,
        as_of_timestamp,
        reported_cases: o.features.cases_missing ? null : o.features.case_count_input,
        fever_cases: o.features.fever_missing ? null : o.features.fever_input,
        completeness: o.features.reporting_completeness,
      })),
    );
    await db.resources.insertMany(
      input.resources.map((r) => ({
        ...ref,
        ...scope,
        ...r,
        as_of_timestamp,
        facility_id: 'aggregate_' + r.district_id,
      })),
    );
    const job = await db.inferences.create({
      ...scope,
      ...versions,
      inference_run_id,
      as_of_timestamp,
      job_id: 'fixture',
      expected_state_version: 0,
      idempotency_key: 'fixture',
      lease_id: 'fixture',
      status: 'running',
    });
    await publish(run, job, result);
  });
  const app = createApp(
    { origin, secret: randomUUID(), secure: false },
    client,
    pino({ level: 'warn' }),
  );
  api = app.listen(0, '127.0.0.1');
  await once(api, 'listening');
  process.env.VITE_DATA_MODE = 'backend';
  vite = await createServer({
    root: resolve('../frontend'),
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      proxy: { '/api': { target: 'http://127.0.0.1:' + api.address().port, changeOrigin: false } },
    },
  });
  await vite.listen();
  if (process.argv[2] === 'fixture-serve') {
    console.log(
      'Two fictional districts, one snapshot. Temporary credentials:',
      origin,
      email,
      password,
    );
    await new Promise((done) => process.once('SIGINT', done));
  } else {
    browser = await chromium.launch({
      executablePath: process.env.EPIWATCH_CHROMIUM_PATH || undefined,
    });
    const page = await browser.newPage();
    const failures = [];
    page.on('dialog', (dialog) => dialog.accept());
    page.on('pageerror', (e) => failures.push(e.message));
    page.on('response', (r) => {
      if (r.url().startsWith(origin + '/api/') && r.status() >= 400 && r.status() !== 401)
        failures.push([new URL(r.url()).pathname, r.status()]);
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Officer email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'District intelligence' }).waitFor();
    const get = async (path, params = pin) => {
      const response = await page.request.get(origin + '/api/' + path, { params });
      assert.equal(response.status(), 200, path);
      return (await response.json()).data;
    };
    const id = district_ids[0];
    const quality = await get('data-quality');
    assert.deepEqual(quality.sources.map(s => s.source_name).sort(),
      ['Synthetic district observations', 'Synthetic resource capacity']);
    assert.equal((await get('overview')).districts.length, 2);
    assert.equal((await get('forecast/' + id, { ...pin, horizon_days: 14 })).points.length, 14);
    assert.equal(
      (await get('risk/' + id)).risk_index,
      result.prism.find((row) => row.district_id === id).risk_index,
    );
    for (const [route, title] of [
      ['pulse', 'Candidate ranking'],
      ['echo', 'Reporting completeness'],
      ['nexus', 'Cluster evolution'],
      ['horizon', 'Daily trajectory'],
      ['prism', 'Investigation ranking'],
      ['data-trust', 'Synthetic district observations'],
      ['shield', 'What if staffing increases?'],
    ]) {
      await page
        .locator('a[href="/' + route + '"]')
        .first()
        .click();
      await page.getByText(title, { exact: true }).first().waitFor({ timeout: 15000 });
      console.log('PASS', route);
    }
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/simulate'),
      page.getByRole('button', { name: 'Compare scenario' }).click(),
    ]);
    const body = await response.json();
    assert.ok(response.ok(), JSON.stringify(body.error));
    assert.equal(
      body.data.result.staff_capacity,
      body.data.baseline.staff_capacity + body.data.assumptions.additional_staff,
    );
    const [allocation] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/allocate'),
      page.getByRole('button', { name: 'Submit for review' }).click(),
    ]);
    const plan = await allocation.json();
    assert.ok(allocation.ok(), JSON.stringify(plan.error));
    assert.equal(plan.data.status, 'proposed');
    const { available_units, minimum_reserve } = plan.data.constraints;
    assert.ok(
      plan.data.allocations.reduce((sum, r) => sum + r.allocated_units, 0) <=
        available_units - minimum_reserve,
    );
    console.log('PASS live Shield allocation and reserve');
    assert.deepEqual(failures, []);
    console.log('PASS browser, Express, MongoDB, 14-day forecast, risk and live Shield scenario');
  }
} finally {
  await browser?.close();
  await vite?.close();
  api?.close();
  await db.runs.db.close();
}
