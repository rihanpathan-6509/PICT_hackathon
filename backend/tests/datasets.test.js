import { it, expect, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { stageDataset } from '../app/services/datasets.js';
import { features } from '../app/core/utils.js';

let dir;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});
const as_of_timestamp = '2023-09-17T18:29:59Z';
const date = '2023-09-17';
const site = { district_id: 'A', facility_id: 'X' };
const canonical = { district_id: 'D1', facility_id: 'F1' };
const daily = { district_id: 'A', date, available_at: as_of_timestamp };
const config = {
  as_of_timestamp,
  source: 'fixture',
  version: 'test-v1',
  simulation_run_id: 'test',
  data_mode: 'mock',
  district_ids: { A: 'D1', B: 'D2' },
  facility_ids: { X: canonical },
  schedules: { R: canonical },
};
const rows = {
  visits: {
    ...daily,
    ...site,
    fever_visits: 4,
    suspected_dengue_visits: 1,
    admissions: 1,
    discharges: 0,
  },
  lab: { ...daily, ...site, valid_tests: 3, positive_tests: 0 },
  surveillance: {
    ...daily,
    reported_cases: 1,
    fever_cases: 2,
    valid_tests: 3,
    positive_tests: 1,
    completeness: 0.5,
  },
  resources: {
    ...daily,
    ...site,
    staffed_beds: 5,
    occupied_beds: 4,
    dengue_occupied_beds: 2,
    available_staff: 3,
    stock_units: 0,
  },
  schedules: {
    ...site,
    report_id: 'R',
    period_start: date,
    period_end: date,
    due_at: as_of_timestamp,
    channel: 'hospital',
    eligible: true,
  },
  events: {
    ...site,
    report_id: 'R',
    revision: 1,
    submitted_at: as_of_timestamp,
    received_at: as_of_timestamp,
    accepted_at: as_of_timestamp,
    acceptance_status: 'accepted',
    is_nil: false,
  },
  weather: { ...daily, rainfall_mm: 0, humidity_pct: 60, temperature_c: null },
  features: {
    district_id: 'A',
    date,
    as_of_timestamp,
    quality_flags: 'SHORT_HISTORY',
    ...Object.fromEntries(features.map((k) => [k, k.endsWith('_missing') ? 1 : null])),
  },
};
async function stage(dataset, extra = {}, change = {}) {
  dir ??= await mkdtemp('tests/dataset-');
  const file = dir + '/fixture.csv';
  const record = rows[dataset],
    fields = Object.keys(record);
  const columns = Object.fromEntries(fields.map((k) => [k, 'source_' + k]));
  const csv = (r) => fields.map((k) => r[k]).join(',') + ',private';
  await writeFile(
    file,
    [
      Object.values(columns).join(',') + ',truth',
      csv({ ...record, ...change }),
      csv({ ...record, ...change, ...extra }),
    ].join('\n'),
  );
  const results = [];
  const summary = await stageDataset({
    file,
    format: 'csv',
    config: { ...config, dataset, columns },
    batchSize: 1,
    stage: (batch, p) => results.push({ ...batch[0], ...p }),
  });
  return { summary, results };
}
it.each(Object.keys(rows))('maps and deduplicates %s with a versioned manifest', async (dataset) => {
  const { summary, results } = await stage(dataset);
  expect(summary).toMatchObject({
    duplicates: 1,
    row_count: 1,
    dataset,
    mapping_checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(results[0]).toMatchObject({
    district_id: 'D1',
    source_version: 'test-v1',
    checksum: summary.checksum,
  });
  expect(results[0]).not.toHaveProperty('truth');
  if (dataset === 'features') expect(results[0].features.cases_missing).toBe(1);
  if (dataset === 'weather') expect(results[0].temperature_c).toBeNull();
});
it('rejects conflicting batches and invalid cross-field or scope relationships', async () => {
  await expect(stage('weather', { humidity_pct: 90 })).rejects.toThrow('Conflicting duplicate');
  for (const [name, change] of [
    ['weather', { humidity_pct: 130 }],
    ['weather', { available_at: '2023-09-18T00:00:00Z' }],
    ['features', { lab_missing: 0 }],
    ['schedules', { period_end: '2023-09-16' }],
    ['events', { report_id: 'Other' }],
    ['events', { received_at: '2023-09-16T00:00:00Z' }],
    ['resources', { occupied_beds: 6 }],
    ['visits', { district_id: 'B' }],
    ['lab', { positive_tests: 5 }],
  ]) {
    await expect(stage(name, {}, change)).rejects.toThrow();
  }
});
it('validates closed geographic rings and strips unrelated properties', async () => {
  dir = await mkdtemp('tests/dataset-');
  const file = dir + '/map.geojson';
  async function check(last) {
    await writeFile(
      file,
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { region: 'A', other: 42 },
            geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], last]] },
          },
        ],
      }),
    );
    return stageDataset({
      file,
      format: 'geojson',
      config: { ...config, dataset: 'boundaries', columns: { district_id: 'region' } },
      stage: ([r]) => expect(Object.keys(r)).toEqual(['district_id', 'geometry']),
    });
  }
  expect((await check([0, 0])).row_count).toBe(1);
  await expect(check([0, 1])).rejects.toThrow();
});
