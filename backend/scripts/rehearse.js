// Each private label owns one random database on the local rehearsal replica set.
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { parseEnv } from 'node:util';
import { connect, migrate } from '../app/db/connect.js';
import { seed } from '../app/seed.js';
import db from '../app/models/index.js';

const [label, port = '4000'] = process.argv.slice(2);
if (!/^[a-z][a-z0-9_]{0,15}$/.test(label ?? '') || !/^\d+$/.test(port) || +port < 1024 || +port > 65535)
  throw Error('Use npm run rehearsal -- <lowercase_label> [port 1024-65535]');
const host = '127.0.0.1';
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', () =>
    reject(Error('API port busy. Choose another port or stop the previous API.')),
  );
  probe.listen(+port, host, () => probe.close(resolve));
});
const file = '.env.rehearsal-' + label;
const database = 'epiwatch_rehearsal_' + label + '_';
try {
  await writeFile(
    file,
    [
      'REHEARSAL_DATABASE=' + database + randomBytes(8).toString('hex'),
      'DEMO_PASSWORD=' + randomBytes(20).toString('hex'),
      'JWT_SECRET=' + randomBytes(48).toString('hex'),
      '',
    ].join('\n'),
    { flag: 'wx', mode: 0o600 },
  );
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const { REHEARSAL_DATABASE: name, JWT_SECRET, DEMO_PASSWORD } = parseEnv(await readFile(file, 'utf8'));
if (
  !new RegExp('^' + database + '[a-f0-9]{16}$').test(name) ||
  !/^[a-f0-9]{96}$/.test(JWT_SECRET) ||
  !/^[a-f0-9]{40}$/.test(DEMO_PASSWORD)
)
  throw Error('Invalid private rehearsal configuration');
Object.assign(process.env, {
  JWT_SECRET,
  HOST: host,
  PORT: port,
  NODE_ENV: 'development',
  APP_ORIGIN: 'http://localhost:5173',
  ML_URL: '',
  ML_TOKEN: '',
  ML_TIMEOUT_MS: '15000',
  MONGODB_URI: 'mongodb://127.0.0.1:27027/' + name + '?replicaSet=rs0&directConnection=true',
});
try {
  await connect(process.env.MONGODB_URI);
  await migrate();
  await seed(DEMO_PASSWORD);
} finally {
  await db.runs.db.close();
}
console.info('Local demo ready. Keep ' + file + ' private. Reuse the label to resume.');
await import('../app/server.js');
