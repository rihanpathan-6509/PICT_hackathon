// Trusted offline adapters only. Source paths and column mappings never come from HTTP.
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parse } from 'csv-parse';
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { check, hash } from '../core/utils.js';
import { key } from '../validators/public.js';
export const canonicalId = (value, mapping) => key.parse(mapping.get(String(value).trim()));
async function* rows(file, format, batchSize) {
  if (format === 'csv') {
    yield* createReadStream(file).pipe(
      parse({
        columns: (headers) => {
          check(
            headers.every((name) => name.trim()) && new Set(headers).size === headers.length,
            422,
            'Empty or repeated CSV header',
          );
          return headers;
        },
        bom: true,
        skip_empty_lines: true,
        max_record_size: 1048576,
      }),
    );
  } else if (format === 'parquet') {
    const source = await asyncBufferFromFile(file);
    const metadata = await parquetMetadataAsync(source);
    const total = Number(metadata.num_rows);
    for (let rowStart = 0; rowStart < total; rowStart += batchSize) {
      yield* await parquetReadObjects({
        file: source,
        metadata,
        rowStart,
        rowEnd: Math.min(total, rowStart + batchSize),
      });
    }
  } else if (format === 'geojson') {
    check((await stat(file)).size <= 32 * 1024 * 1024, 422, 'Split large GeoJSON files first');
    const collection = JSON.parse(await readFile(file, 'utf8'));
    check(collection.type === 'FeatureCollection' && Array.isArray(collection.features));
    for (const item of collection.features) {
      check(item.type === 'Feature' && item.properties);
      yield item;
    }
  } else check(false, 422, 'Unsupported source format');
}
// Import small, versioned partitions into a caller-supplied staging sink. Only the
// completed manifest should be made visible. Keep full event history in Parquet.
export async function importPartition({
  file,
  format,
  source,
  version,
  schema,
  adapt,
  identity,
  stage,
  logger,
  batchSize = 500,
}) {
  check(Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 2000);
  key.parse(source);
  key.parse(version);
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(file)) checksum.update(chunk);
  const provenance = { source_ref: source, source_version: version, checksum: checksum.digest('hex') };
  const seen = new Map();
  let batch = [],
    duplicates = 0;
  async function flush() {
    await stage(batch, provenance);
    logger?.info({ source, version, count: batch.length }, 'Staged batch');
    batch = [];
  }
  try {
    for await (const row of rows(file, format, batchSize)) {
      const item = schema.parse(adapt(row));
      const id = key.parse(identity(item));
      const fingerprint = hash(JSON.stringify(item));
      if (seen.has(id)) {
        check(seen.get(id) === fingerprint, 409, 'Conflicting duplicate');
        duplicates++;
        continue;
      }
      check(seen.size < 100000, 422, 'Partition too large');
      seen.set(id, fingerprint);
      batch.push(item);
      if (batch.length === batchSize) await flush();
    }
    if (batch.length) await flush();
    const manifest = {
      source_name: source,
      version,
      checksum: provenance.checksum,
      row_count: seen.size,
      duplicates,
    };
    logger?.info(manifest, 'Import complete');
    return manifest;
  } catch (err) {
    logger?.error({ source, version, type: err.name }, 'Import failed');
    throw err;
  }
}
