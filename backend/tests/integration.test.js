import { it, expect, describe, afterEach } from 'vitest';
import { readFile, writeFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parquetWriteFile } from 'hyparquet-writer';
import { specification } from '../app/api/openapi.js';
import { commands, login, queries } from '../app/validators/public.js';
import collection from '../postman/EpiWatch.postman_collection.json' with { type: 'json' };
import { stageFacilities } from '../app/services/facilities.js';
import config from './fixtures/facility-map.json' with { type: 'json' };
import examples from '../docs/workspaces.json' with { type: 'json' };
import { responses } from '../app/validators/dto.js';

it('covers every OpenAPI operation and required header with the Postman demo', () => {
  const { paths } = specification();
  const exercised = new Set();
  const requests = collection.item.flatMap((group) => group.item);
  for (const { request } of requests) {
    const [path, params] = request.url.replace('{{base_url}}', '').split('?');
    const url = path
      .replace('/DEMO-D01', '/{district_id}')
      .replace('/DEMO-D02', '/{district_id}')
      .replace('{{case_id}}', '{id}')
      .replace('{{job_id}}', '{job_id}');
    const method = request.method.toLowerCase();
    const operation = paths[url]?.[method];
    expect(operation, url).toBeDefined();
    const query = new URLSearchParams(params);
    for (const param of operation.parameters.filter((p) => p.required)) {
      if (param.in === 'header')
        expect(
          request.header.some((h) => h.key === param.name),
          url + ' ' + param.name,
        ).toBe(true);
      if (param.in === 'query') expect(query.has(param.name), url + ' ' + param.name).toBe(true);
    }
    exercised.add(method + ' ' + url);
    if (operation.requestBody) {
      const schema = path === '/api/auth/login' ? login : commands[path.slice(5)];
      const body = request.body.raw
        .replace('{{state_version}}', '1')
        .replace('{{target_date}}', '2023-09-18')
        .replace(/\{\{\w+\}\}/g, 'demo');
      expect(schema.safeParse(JSON.parse(body)).success, path).toBe(true);
    }
  }
  expect([...exercised].sort()).toEqual(
    Object.entries(paths)
      .flatMap(([url, ops]) => Object.keys(ops).map((m) => m + ' ' + url))
      .sort(),
  );
  expect(collection.variable.find((v) => v.key === 'demo_password').value).toBe('');
});

describe('Facility staging', () => {
  const sample = 'tests/fixtures/facilities.csv';
  const mapPath = 'tests/fixtures/facility-map.json';
  const cli = (...args) =>
    promisify(execFile)(process.execPath, ['scripts/stage-facilities.js', ...args]);
  let dir;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });
  it('maps source keys, removes an exact repeat and leaves existing exports untouched', async () => {
    dir = await mkdtemp('tests/facilities-');
    const filename = dir + '/result.jsonl';
    const { stdout } = await cli(sample, mapPath, filename);
    const rows = (await readFile(filename, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(rows.pop().manifest).toEqual(JSON.parse(stdout));
    expect(JSON.parse(stdout)).toMatchObject({ row_count: 2, duplicates: 1 });
    expect(rows.map((r) => r.facility_id)).toEqual(['DEMO-F01', 'DEMO-F02']);
    await expect(cli(sample, mapPath, filename)).rejects.toMatchObject({ code: 1 });
    expect(await readdir(dir)).toEqual(['result.jsonl']);
  });
  it('fails closed on conflicting rows, unknown regions and wrong coordinates', async () => {
    dir = await mkdtemp('tests/facilities-');
    const file = dir + '/source.csv';
    const csv = await readFile(sample, 'utf8');
    for (const input of [
      csv.replace('hospital A', 'changed'),
      csv.replace('001,A', '001,B'),
      csv.replace('001,A', '001,C'),
      csv.replace('resources,,', 'resources,190,22'),
      csv.replace('region,title', 'region,region'),
      csv.replace('2023-09-17,,', '2023-09-17,2023-09-01,'),
    ]) {
      await writeFile(file, input);
      await expect(
        stageFacilities({ file, format: 'csv', config, stage: async () => {}, batchSize: 1 }),
      ).rejects.toThrow();
    }
    await writeFile(file, csv.replace('hospital A', 'other'));
    await expect(cli(file, mapPath, dir + '/incomplete.jsonl')).rejects.toMatchObject({ code: 1 });
    expect(await readdir(dir)).toEqual(['source.csv']);
  });
  it('normalizes the same fictional site from GeoJSON and Parquet without extra source columns', async () => {
    dir = await mkdtemp('tests/facilities-');
    const properties = {
      site: '001',
      region: 'A',
      title: 'Demo',
      category: 'hospital',
      synthetic: 'true',
      opened: '2023-09-17',
      closed: '',
      channels: 'hospital|lab',
      unused: 'ignore',
    };
    const point = { type: 'Point', coordinates: [73.5, 19] };
    await writeFile(
      dir + '/geojson',
      JSON.stringify({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: point, properties }],
      }),
    );
    await parquetWriteFile({
      filename: dir + '/parquet',
      columnData: Object.entries({ ...properties, lon: '73.5', lat: '19' }).map(([name, value]) => ({
        name,
        data: [value],
        type: 'STRING',
      })),
    });
    const staged = [];
    for (const format of ['parquet', 'geojson'])
      await stageFacilities({
        file: dir + '/' + format,
        format,
        config,
        stage: async (batch) => staged.push(...batch),
      });
    expect(staged).toHaveLength(2);
    expect(staged[0]).toEqual(staged[1]);
    expect(staged[0].location).toEqual(point);
    expect(staged[0]).not.toHaveProperty('unused');
  });
});

it('validates all nine frontend examples against the public request and response schemas', () => {
  expect(Object.keys(examples)).toHaveLength(9);
  for (const { url, method, query, body, response } of Object.values(examples)) {
    const route = url
      .slice(5)
      .replace('/inv_demo', '/:id')
      .replace(/\/DEMO-D0[12]/, '/:district_id');
    if (method === 'GET') queries[route].parse(query);
    else commands[route].parse(body);
    expect(responses[route].parse(response.data)).toEqual(response.data);
    expect(response.meta).toMatchObject({
      simulation_run_id: 'run_demo',
      inference_run_id: 'inf_demo_001',
      data_mode: 'mock',
    });
  }
});
