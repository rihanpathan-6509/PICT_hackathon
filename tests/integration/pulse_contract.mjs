// Node 24. Pass the integration checkout root, then an optional response path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, registerHooks } from 'node:module';
import { pulsePriority } from '../../frontend/src/services/pulsePriority.ts';

const root = resolve(process.argv[2] ?? '.');
const url = pathToFileURL(resolve(root, 'backend/app/validators/ml.js'));
try {
  createRequire(url).resolve('zod');
} catch {
  const zod = createRequire(resolve(root, 'frontend/package.json')).resolve('zod');
  console.log('Using frontend Zod', zod);
  registerHooks({resolve(name, context, next) {
    return name === 'zod' ? {url: pathToFileURL(zod).href, shortCircuit: true} : next(name, context);
  }});
}
const { inferenceRequest, normalizeResult } = await import(url);
const { inference } = await import(new URL('dto.js', url));
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const base = 'data/processed/sim_001_v2/';
const input = inferenceRequest.parse(read(process.argv[4] ?? base + 'example_request.json'));
const raw = read(process.argv[3] ?? base + 'example_response.json');
inference.parse(raw);
const result = normalizeResult(raw, input);
assert.equal(result.pulse.length, 36);
for (const [i, row] of result.pulse.entries()) {
  assert.ok(row.alert_id);
  assert.ok(raw.pulse[i].priority_tier);
  assert.equal(pulsePriority(row), raw.pulse[i].priority_tier);
}
for (const tier of ['high', 'watch', 'none', 'unscored']) {
  const row = {...result.pulse[0], candidate: ['high','watch'].includes(tier),
    priority_tier: undefined, anomaly_score: tier === 'unscored' ? null : .9};
  row.evidence = row.evidence.map(e => e.metric === 'priority_tier' ? {...e,value:tier} : e);
  assert.equal(pulsePriority(row), tier);
  assert.equal(pulsePriority({...row, evidence: []}), 'unknown');
  assert.equal(pulsePriority({...row, priority_tier: tier === 'high' ? 'watch' : 'high'}), 'unknown');
}
console.log('Validated request, normalized response, 36 alert IDs and priority tiers');
