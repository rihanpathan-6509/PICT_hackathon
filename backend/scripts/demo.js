import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
const template = await readFile('.env.example', 'utf8');
const file = template
  .replace('JWT_SECRET=', 'JWT_SECRET=' + randomBytes(48).toString('hex'))
  .replace('ML_TOKEN=', 'ML_TOKEN=' + randomBytes(32).toString('hex'))
  .replace('DEMO_PASSWORD=', 'DEMO_PASSWORD=' + randomBytes(18).toString('hex'));
await writeFile('.env', file, { flag: 'wx', mode: 0o600 });
console.log('Created local .env with fresh secrets. See README for Docker and local setup.');
