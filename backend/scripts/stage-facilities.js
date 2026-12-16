import { stageDataset } from '../app/services/datasets.js';
import { readFile, open, link, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { z } from 'zod';
import { ApiError } from '../app/core/utils.js';
import { stageFacilities } from '../app/services/facilities.js';

// Validate by default. An optional output path publishes one complete JSONL
// file with the manifest as its last line. Never replace an existing file.
async function main([file, mapPath, output, ...extra]) {
  if (!file || !mapPath || extra.length)
    throw new ApiError(400, 'Usage: npm run stage:dataset -- SOURCE MAPPING.json [OUTPUT.jsonl]');
  const config = JSON.parse(await readFile(mapPath, 'utf8'));
  const format = extname(file).slice(1).toLowerCase();
  const temporary = output && output + '.' + randomUUID() + '.partial';
  const handle = temporary && (await open(temporary, 'wx', 0o600));
  try {
    const result = await (config.dataset ? stageDataset : stageFacilities)({
      file,
      format,
      config,
      stage: async (batch, provenance) => {
        if (handle)
          await handle.writeFile(
            batch.map((row) => JSON.stringify({ ...row, ...provenance }) + '\n').join(''),
          );
      },
    });
    if (handle) {
      await handle.writeFile(JSON.stringify({ manifest: result }) + '\n');
      await handle.close();
      await link(temporary, output);
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (handle) {
      await handle.close();
      await unlink(temporary);
    }
  }
}
main(process.argv.slice(2)).catch((err) => {
  const reason =
    err instanceof ApiError
      ? err.message
      : err instanceof z.ZodError
        ? 'Invalid fields: ' + err.issues.map((i) => i.path.join('.') || 'record').join(', ')
        : err.code === 'EEXIST'
          ? 'Output already exists'
          : (err.code ?? 'Check the input and mapping files');
  console.error(err.recordNumber ? 'Record ' + err.recordNumber + ' — ' + reason : reason);
  process.exitCode = 1;
});
