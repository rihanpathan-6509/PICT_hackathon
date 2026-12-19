import pino from 'pino';
import { createApp } from './api/app.js';
import { createClient } from './clients/ml.js';
import { config } from './core/config.js';
import { connect, migrate } from './db/connect.js';
import { workOnce } from './workers/replay.js';
import db from './models/index.js';
const logger = pino();
try {
  const settings = config();
  await connect(process.env.MONGODB_URI);
  await migrate();
  let client = createClient(settings);
  let prepare;
  if (process.env.EPIWATCH_HOSTED_WEEK) {
    const { startHostedReplay } = await import('./services/hostedReplay.js');
    ({ client, prepare } = await startHostedReplay(process.env.EPIWATCH_HOSTED_WEEK, client));
  }
  const server = createApp(settings, client, logger).listen(
    settings.port,
    process.env.HOST || '127.0.0.1',
    () => logger.info({ port: settings.port }, 'API listening'),
  );
  let stopping = false,
    timer;
  async function poll() {
    try {
      await workOnce(client, logger, prepare);
    } catch (err) {
      logger.error({ type: err.name }, 'Worker unavailable');
    }
    if (!stopping) timer = setTimeout(poll, 1000);
  }
  poll();
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      stopping = true;
      clearTimeout(timer);
      server.close(() => db.runs.db.close());
    });
} catch (err) {
  logger.error({ type: err.name }, 'Startup failed. Check configuration and MongoDB replica set.');
  await db.runs.db.close();
  process.exitCode = 1;
}
