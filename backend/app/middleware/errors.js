import { auditRejection } from '../services/reports.js';
import { ZodError } from 'zod';
import { ApiError } from '../core/utils.js';
export function errors(logger) {
  return async (err, req, res, next) => {
    if (res.headersSent) return next(err);
    let failure = err;
    if (err instanceof ZodError) failure = new ApiError(422, 'Invalid request fields');
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large' || err instanceof URIError)
      failure = new ApiError(400, 'Invalid request body or URI');
    if (err.code === 11000) failure = new ApiError(409, 'Duplicate record');
    if (err.name?.startsWith('MongoNetwork') || err.name === 'MongooseServerSelectionError')
      failure = new ApiError(503, 'Database unavailable');
    if (!(failure instanceof ApiError)) {
      logger.error({ request_id: req.request_id, type: err.name }, 'Unexpected API error');
      failure = { status: 500, code: 'INTERNAL_ERROR', message: 'Internal error' };
    }
    if (req.user && req.method === 'POST' && req.route?.path?.startsWith('/api/reports/')) {
      try {
        await auditRejection(req, failure);
      } catch {
        logger.error({ request_id: req.request_id }, 'Could not record rejected attempt');
      }
    }
    const details =
      err instanceof ZodError
        ? err.issues.map((i) => ({
            field: i.path.join('.'),
            code: i.code,
            ...(i.code === 'custom' ? { message: i.message } : {}),
          }))
        : [];
    res.status(failure.status).json({
      error: { code: failure.code, message: failure.message, details },
      meta: { request_id: req.request_id },
    });
  };
}
