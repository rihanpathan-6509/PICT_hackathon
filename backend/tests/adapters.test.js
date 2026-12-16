import { it, expect } from 'vitest';
import { z } from 'zod';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { parquetWriteFile } from 'hyparquet-writer';
import { createClient } from '../app/clients/ml.js';
import { importPartition, canonicalId } from '../app/services/imports.js';
import { shift, engines, features } from '../app/core/utils.js';
import { key } from '../app/validators/public.js';
import { feasible } from '../app/services/bridge.js';
import { normalizeResult, inferenceRequest } from '../app/validators/ml.js';
const input = {
  simulation_run_id: 'test',
  inference_run_id: 'inf_test',
  as_of_timestamp: '2023-09-17T18:29:59Z',
  data_mode: 'simulation',
  horizon_days: 7,
  config_version: 'foundation-v1',
  snapshot_version: 'v1',
  feature_version: 'district-day-v2',
  observations: [
    {
      district_id: 'D1',
      date: '2023-09-17',
      features: Object.fromEntries(features.map((k) => [k, k.endsWith('_missing') ? 1 : null])),
      quality_flags: [],
    },
  ],
  adjacency: [],
  resources: [],
  reporting: [],
};
it('times out without falling back to mock inference', async () => {
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = createClient({
      mlUrl: 'http://127.0.0.1:' + server.address().port,
      token: randomUUID(),
      timeout: 80,
    });
    await expect(client.invoke('infer', input)).rejects.toThrow('timed out');
    expect(await client.health()).toBe('unavailable');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
it('sends the internal token and fails closed on bad responses and outages', async () => {
  const token = randomUUID(),
    seen = [];
  const server = createServer((req, res) => {
    seen.push([req.url, req.headers['x-internal-token']]);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/health'))
      return res.end(
        JSON.stringify({
          ready: true,
          engine_statuses: Object.fromEntries(engines.map((e) => [e, { status: 'ok', reason: null }])),
          model_versions: Object.fromEntries(engines.map((e) => [e, 'v1'])),
        }),
      );
    if (req.url.endsWith('/simulate'))
      return res.end('{"baseline":{"gap":1},"result":{"gap":0},"assumptions":{},"limitations":[]}');
    if (req.url.endsWith('/allocate')) res.writeHead(503);
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = createClient({
    mlUrl: 'http://127.0.0.1:' + server.address().port,
    token,
    timeout: 2000,
  });

  try {
    expect(await client.health()).toBe('ok');
    expect((await client.invoke('simulate', input)).result.gap).toBe(0);
    await expect(client.invoke('infer', input)).rejects.toMatchObject({ status: 503 });
    await expect(client.invoke('allocate', input)).rejects.toMatchObject({ status: 503 });
    expect(seen).toEqual(
      ['health', 'simulate', 'infer', 'allocate'].map((path) => ['/internal/v1/' + path, token]),
    );
  } finally {
    server.close();
  }
  await expect(createClient({}).invoke('infer', input)).rejects.toMatchObject({ status: 503 });
});
it('rejects recommendations consuming reserves', () => {
  expect(() =>
    feasible({
      constraints: { available_units: 4, minimum_reserve: 1 },
      allocations: [{ district_id: 'A', requested_units: 5, allocated_units: 4, unmet_units: 1 }],
      unmet_demand: 1,
    }),
  ).toThrow();
});
it('validates, maps, deduplicates and stages CSV, Parquet and GeoJSON', async () => {
  const dir = await mkdtemp('tests/adapter-');
  const mapping = new Map([
    ['A', 'DEMO-D01'],
    ['B', 'DEMO-D02'],
  ]);
  const schema = z.strictObject({ district_id: key });
  const rows = ['A', 'A', 'B'];
  try {
    await writeFile(dir + '/csv', 'name\n' + rows.join('\n'));
    await writeFile(
      dir + '/geojson',
      JSON.stringify({
        type: 'FeatureCollection',
        features: rows.map((name) => ({ type: 'Feature', properties: { name }, geometry: null })),
      }),
    );
    await parquetWriteFile({
      filename: dir + '/parquet',
      columnData: [{ name: 'name', type: 'STRING', data: rows }],
    });
    for (const format of ['csv', 'parquet', 'geojson']) {
      const staged = [];
      const manifest = await importPartition({
        file: dir + '/' + format,
        format,
        source: 'demo',
        version: 'v1',
        schema,
        batchSize: 1,
        adapt: (r) => ({ district_id: canonicalId((r.properties ?? r).name, mapping) }),
        identity: (r) => r.district_id,
        stage: (batch) => staged.push(...batch),
      });
      expect(staged).toEqual([{ district_id: 'DEMO-D01' }, { district_id: 'DEMO-D02' }]);
      expect(manifest).toMatchObject({
        row_count: 2,
        duplicates: 1,
        checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    }
    expect(() => canonicalId('unknown', mapping)).toThrow();
  } finally {
    await rm(dir, { recursive: true });
  }
});

it('accepts the full 36-district Echo window and keeps undefined ratios null', async () => {
  const reporting = Array.from({ length: 36 * 29 }, (_, i) => ({
    district_id: 'DEMO-' + Math.floor(i / 29),
    date: shift('2023-09-17', -(i % 29)),
    expected_reports: 0,
    received_reports: 0,
    on_time_reports: 0,
    affected_facility_ids: [],
  }));
  const result = await createClient({}).invoke('infer', {
    simulation_run_id: 'test',
    inference_run_id: 'echo_window',
    data_mode: 'mock',
    feature_version: 'mock-v1',
    as_of_timestamp: '2023-09-17T18:29:59Z',
    reporting,
    observations: [],
    resources: [],
  });
  expect(result.echo).toHaveLength(1044);
  expect(result.echo[1043]).toMatchObject({ completeness: null, timeliness: null });
});

const unavailable = {
  model_versions: Object.fromEntries(engines.map((e) => [e, null])),
  engine_statuses: Object.fromEntries(
    engines.map((e) => [e, { status: 'unavailable', reason: 'NOT_REGISTERED' }]),
  ),
};
it('retains six engine failures from a matching 503 response and excludes raw details', async () => {
  const server = createServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: { code: 'MODELS_UNAVAILABLE', details: [{ ...input, ...unavailable, secret: 'hidden' }] },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = createClient({
      mlUrl: 'http://127.0.0.1:' + server.address().port,
      token: randomUUID(),
    });
    const error = await client.invoke('infer', input).catch((err) => err);
    expect(error.status).toBe(503);
    expect(error.engines).toEqual(unavailable);
  } finally {
    server.close();
  }
});
it('validates partial engine metadata, source keys, geography and pinned model versions', () => {
  const partial = {
    ...input,
    ...unavailable,
    engine_statuses: { ...unavailable.engine_statuses, pulse: { status: 'ok', reason: null } },
    model_versions: { ...unavailable.model_versions, pulse: 'example-v1' },
    pulse: [
      {
        alert_id: null,
        district_id: 'D1',
        date: '2023-09-17',
        model_version: 'example-v1',
        anomaly_score: null,
        candidate: false,
        level: 'none',
        evidence: [],
      },
    ],
    echo: [],
    nexus: [],
    horizon: { case_forecasts: [], resource_forecasts: [] },
    prism: [],
    shield: [],
    quality_flags: [],
  };
  expect(normalizeResult(partial, input).pulse[0].alert_id).toMatch(/^alert_/);
  for (const patch of [
    { feature_version: 'old' },
    { as_of_timestamp: '2023-09-18T00:00:00Z' },
    { model_versions: { ...partial.model_versions, pulse: 'other' } },
    { pulse: [{ ...partial.pulse[0], district_id: 'other' }] },
    { engine_statuses: unavailable.engine_statuses },
    { quality_flags: ['ILLUSTRATIVE_MOCK_DATA'] },
  ]) {
    expect(() => normalizeResult({ ...partial, ...patch }, input)).toThrow();
  }
  expect(
    inferenceRequest.safeParse({ ...input, observations: input.observations.concat(input.observations) })
      .success,
  ).toBe(false);
  expect(inferenceRequest.safeParse({ ...input, labels: [] }).success).toBe(false);
});
