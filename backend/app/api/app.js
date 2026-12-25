import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import swagger from 'swagger-ui-express';
import pino from 'pino';
import db from '../models/index.js';
import { authentication } from '../security/auth.js';
import { queries, commands } from '../validators/public.js';
import { responses } from '../validators/dto.js';
import { errors } from '../middleware/errors.js';
import { createClient } from '../clients/ml.js';
import { readApi } from '../controllers/read.js';
import { command } from '../controllers/command.js';
import { specification } from './openapi.js';
import { ApiError, id } from '../core/utils.js';
const limiter = (limit) =>
  rateLimit({
    windowMs: 60000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => next(new ApiError(429, 'Too many requests')),
  });
export function createApp(config, client = createClient(config), logger = pino()) {
  const app = express();
  const auth = authentication(config);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    req.request_id = id('req');
    res.set('Cache-Control', 'no-store');
    res.on('finish', () =>
      logger.info(
        {
          request_id: req.request_id,
          method: req.method,
          route: req.route?.path,
          status: res.statusCode,
        },
        'API request',
      ),
    );
    next();
  });
  app.use(
    helmet(),
    cors({ origin: config.allowedOrigins || config.origin, credentials: true }),
    limiter(300),
    express.json({ limit: '64kb' }),
    cookieParser(),
  );
  app.use('/api/reports/import', limiter(30));
  const send = (path) => async (req, res) => {
    const { data, meta } = await readApi(path, req);
    const parsed = responses[path].safeParse(JSON.parse(JSON.stringify(data)));
    if (!parsed.success) throw Error('Stored record violates response contract');
    if (path === 'reports/template')
      return res
        .attachment(req.query.channel + '.csv')
        .type('text/csv')
        .send(parsed.data);
    res.json({
      data: parsed.data,
      meta: { request_id: req.request_id, status: 'ok', quality_flags: [], ...meta },
    });
  };
  function success(req, res, data, meta = {}, status = 200) {
    res
      .status(status)
      .json({ data, meta: { request_id: req.request_id, status: 'ok', quality_flags: [], ...meta } });
  }
  app.get('/health', async (req, res) => {
    const database = await db.runs.db.db
      ?.admin()
      .ping()
      .then(() => true)
      .catch(() => false);
    const ml_service = await client.health();
    const status = database ? (ml_service === 'ok' ? 'ok' : 'partial') : 'unavailable';
    success(
      req,
      res,
      { status, db: database ? 'ok' : 'unavailable', ml_service },
      { status },
      database ? 200 : 503,
    );
  });
  app.post('/api/auth/login', limiter(15), async (req, res) =>
    success(req, res, await auth.signIn(req, res)),
  );
  for (const path of ['refresh', 'logout'])
    app.post('/api/auth/' + path, async (req, res) =>
      success(req, res, await auth.updateSession(req, res, path)),
    );
  app.use(auth.authorize);
  app.get('/api/auth/me', (req, res) => success(req, res, req.identity));
  const spec = specification();
  app.get('/api/openapi.json', (req, res) => res.json(spec));
  app.use('/api/docs', swagger.serve, swagger.setup(spec));
  for (const path of Object.keys(queries)) app.get('/api/' + path, send(path));
  for (const path of Object.keys(commands))
    app.post('/api/' + path, async (req, res) => {
      const { data, meta, http_status } = await command(path, req, client, config.secret);
      success(req, res, data, meta, http_status);
    });
  app.use((req, res, next) => next(new ApiError(404, 'Unknown route')));
  app.use(errors(logger));
  return app;
}
