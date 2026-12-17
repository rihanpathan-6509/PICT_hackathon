import { z } from 'zod';
import { responses, status } from '../validators/dto.js';
import { commands, queries, login, key } from '../validators/public.js';
import mockOverview from '../../tests/mock_overview.json' with { type: 'json' };
const schema = (v, io = 'output') => {
  const { $schema, ...shape } = z.toJSONSchema(v, { io });
  return shape;
};
const content = (shape, example) => ({
  'application/json': { schema: shape, ...(example ? { example } : {}) },
});
const meta = z.object({
  request_id: key,
  simulation_run_id: key.optional(),
  inference_run_id: key.optional(),
  as_of_timestamp: z.iso.datetime().optional(),
  data_mode: z.enum(['mock', 'simulation']).optional(),
  status,
  quality_flags: z.array(key),
  page: z.int().optional(),
  limit: z.int().optional(),
  total: z.int().optional(),
});
const error = schema(
  z.object({
    error: z.object({ code: key, message: z.string(), details: z.array(z.unknown()) }),
    meta: z.object({ request_id: key }),
  }),
);
export function specification() {
  const paths = {};
  for (const [route, shape] of Object.entries(responses)) {
    const path = route === 'health' ? '/health' : '/api/' + route.replace(/:(\w+)/g, '{$1}');
    const auth = route.startsWith('auth/');
    const post = !!commands[route] || (auth && route !== 'auth/me');
    const open = ['health', 'auth/login'].includes(route);
    const refresh = ['auth/refresh', 'auth/logout'].includes(route);
    const parameters = [];
    for (const [, name] of route.matchAll(/:(\w+)/g))
      parameters.push({ name, in: 'path', required: true, schema: schema(key) });
    if (queries[route]) {
      const { properties, required } = schema(queries[route], 'input');
      for (const [name, field] of Object.entries(properties))
        parameters.push({ name, in: 'query', required: !!required?.includes(name), schema: field });
    }
    if (post && !open)
      for (const name of ['X-CSRF-Token', 'Origin', ...(!auth ? ['Idempotency-Key'] : [])])
        parameters.push({ in: 'header', name, required: true, schema: { type: 'string' } });
    const body = route === 'auth/login' ? login : commands[route];
    const success = schema(z.object({ data: shape, meta }));
    const result = {
      [route === 'replay/day' ? 202 : 200]: {
        description: 'Success',
        content:
          route === 'reports/template'
            ? { 'text/csv': { schema: { type: 'string' } } }
            : content(success, route === 'overview' ? mockOverview : null),
      },
    };
    for (const code of [400, 401, 403, 404, 409, 422, 429, 500, 503])
      result[code] = { description: 'API error', content: content(error) };
    paths[path] = {
      [post ? 'post' : 'get']: {
        tags: [route.split('/')[0]],
        parameters,
        security: open ? [] : refresh ? [{ refresh: [] }] : [{ access: [] }],
        ...(body ? { requestBody: { required: true, content: content(schema(body, 'input')) } } : {}),
        responses: result,
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'EpiWatch API', version: '1.2.0' },
    paths,
    components: {
      securitySchemes: Object.fromEntries(
        ['access', 'refresh'].map((name) => [name, { type: 'apiKey', in: 'cookie', name }]),
      ),
    },
  };
}
