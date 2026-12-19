import { readFile } from 'node:fs/promises';
import bcrypt from 'bcrypt';
import { accountPassword } from './hostedPassword.js';
import db from '../models/index.js';
import { transaction } from '../db/connect.js';
import { publish } from '../workers/replay.js';
import { aggregateReports } from './reportSnapshots.js';
import { seedSimulation } from '../../../scripts/run/seed-simulation.mjs';
import { prepareReportingWeek, setupReporting } from '../../../scripts/run/simulation-reports.mjs';

export async function startHostedReplay(path, client) {
  const { input, week, names } = JSON.parse(await readFile(path, 'utf8'));
  const { simulation_run_id, data_mode, inference_run_id, snapshot_version, feature_version, config_version } = input;
  if (simulation_run_id !== 'sim_001' || data_mode !== 'simulation' || inference_run_id !== 'snapshot_20241021')
    throw new Error('Unexpected replay snapshot');
  const run = { simulation_run_id, data_mode };
  const ref = { source_ref: 'simulation-replay', source_version: snapshot_version };
  const context = { db, run, ref, week, names, aggregateReports };
  // Shield keeps its evidence in process memory. Store the exact published inputs
  // so a service restart can recover the relevant pin on the next planning request.
  const requests = db.runs.db.collection('hosted_replay_inputs');
  const hostedClient = {
    ...client,
    async invoke(action, request) {
      if (action === 'infer') {
        const result = await client.invoke(action, request);
        await requests.updateOne({ _id: request.inference_run_id }, { $setOnInsert: { request } }, { upsert: true });
        return result;
      }
      try { return await client.invoke(action, request); }
      catch (err) {
        if (err.status !== 503) throw err;
        const saved = await requests.findOne({ _id: request.inference_run_id });
        if (!saved || saved.request.simulation_run_id !== request.simulation_run_id) throw err;
        await client.invoke('infer', saved.request);
        return client.invoke(action, request);
      }
    }
  };
  if (!(await db.runs.exists(run))) {
    const password = process.env.DEMO_PASSWORD;
    if (!password || password.length < 24) throw new Error('Set a private demo password');
    const email = 'state_admin@demo.invalid';
    const hashForAccount = address => bcrypt.hash(accountPassword(password, address), 10);
    const password_hash = await hashForAccount(email);
    const result = await hostedClient.invoke('infer', input);
    const district_ids = input.resources.map(r => r.district_id);
    const as_of_timestamp = new Date(input.as_of_timestamp);
    await transaction(async () => {
      await seedSimulation({ ...context, password_hash, email, district_ids,
        versions: { snapshot_version, feature_version, config_version, graph_version: 'mh-adm2-v1' },
        day: input.as_of_timestamp.slice(0,10), input, as_of_timestamp, inference_run_id, result, publish });
      await setupReporting({ ...context, password_hash, hashForAccount });
    });
  }
  return { client: hostedClient, prepare: prepareReportingWeek(context) };
}
