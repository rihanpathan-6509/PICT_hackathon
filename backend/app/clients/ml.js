import axios from 'axios';
import { check, ApiError, engines, pick } from '../core/utils.js';
import { mock } from './mock.js';
import { inference, scenario, recommendation } from '../validators/dto.js';
import { inferenceRequest, normalizeResult, readiness, engineMetadata } from '../validators/ml.js';
const shapes = { infer: inference, simulate: scenario, allocate: recommendation };
const errors = {
  VERSION_MISMATCH: 'Incompatible ML feature or config version',
  MOCK_DISABLED: 'ML mock requests disabled',
  MODELS_UNAVAILABLE: 'All engines unavailable',
  SHIELD_UNAVAILABLE: 'Shield unavailable',
  VALIDATION_ERROR: 'ML rejected the request schema',
  UNAUTHORIZED: 'ML authentication failed',
};
function failure(err, input) {
  const payload = err.response?.data?.error;
  const code = payload?.code;
  const message =
    err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT'
      ? 'ML request timed out'
      : Object.hasOwn(errors, code)
        ? errors[code]
        : 'ML service unavailable';
  const error = new ApiError(503, message);
  if (code === 'MODELS_UNAVAILABLE') {
    const detail = payload.details?.[0];
    const parsed = engineMetadata.safeParse(detail);
    if (
      parsed.success &&
      detail.inference_run_id === input.inference_run_id &&
      detail.simulation_run_id === input.simulation_run_id &&
      detail.data_mode === input.data_mode &&
      detail.feature_version === input.feature_version &&
      Date.parse(detail.as_of_timestamp) === Date.parse(input.as_of_timestamp) &&
      engines.every((e) => parsed.data.engine_statuses[e].status === 'unavailable')
    )
      error.engines = parsed.data;
  }
  return error;
}
function planningPayload(action, input) {
  const common = pick(input, 'simulation_run_id inference_run_id');
  const props =
    action === 'allocate'
      ? 'resource_type available_units minimum_reserve'
      : 'district_id horizon_days assumptions';
  // HTTP fixtures use the private Horizon labels. Restore them before
  // Shield compares the evidence against its immutable inference snapshot.
  const fixture = input.data_mode === 'mock';
  if (
    input.data_mode === 'simulation' ||
    (fixture &&
      (action === 'allocate' ||
        input.evidence?.every((row) => 'projected_demand' in row && 'available_capacity' in row)))
  ) {
    const payload = { ...common, data_mode: input.data_mode, ...pick(input, props) };
    if (input.evidence?.length) {
      payload.evidence =
        action === 'allocate'
          ? input.evidence.map((r) => pick(r, 'district_id gap unit target_date'))
          : {
              forecasts: input.evidence.map((r) => {
                const point = pick(
                  r,
                  'target_date resource_type projected_demand available_capacity gap unit',
                );
                if (fixture && point.resource_type === 'staff')
                  point.resource_type = 'medical_staff';
                if (fixture && point.resource_type === 'stock_units')
                  point.resource_type = 'supply_stock';
                return point;
              }),
            };
    }
    return payload;
  }
  return {
    ...common,
    ...pick(input, props),
    evidence: (input.evidence ?? []).map((row) => ({
      engine: 'horizon',
      metric: 'resource_gap',
      value: row.gap,
      unit: row.unit,
      source_ref: [
        input.inference_run_id,
        row.district_id ?? input.district_id,
        row.target_date,
        row.resource_type ?? input.resource_type,
      ].join('/'),
      observed_at: input.as_of_timestamp,
      model_version: input.model_version,
    })),
  };
}
export function createClient({ mlUrl, timeout, token, httpMock = false }) {
  const http =
    mlUrl &&
    axios.create({
      baseURL: mlUrl.replace(/\/+$/, '') + '/internal/v1/',
      headers: { 'X-Internal-Token': token },
      timeout: timeout ?? 15000,
      maxRedirects: 0,
      proxy: false,
      maxContentLength: 16000000,
    });
  return {
    async health() {
      if (!http) return 'unavailable';
      try {
        const { data } = await http.get('health');
        const info = readiness.safeParse(data);
        if (!info.success) return 'unavailable';
        const states = Object.values(info.data.engine_statuses);
        if (
          engines.some(
            (name) =>
              info.data.engine_statuses[name].status !== 'unavailable' &&
              !info.data.model_versions[name],
          )
        )
          return 'unavailable';
        if (info.data.ready && states.every((e) => e.status === 'ok')) return 'ok';
        return states.some((e) => e.status !== 'unavailable') ? 'partial' : 'unavailable';
      } catch {
        return 'unavailable';
      }
    },
    async invoke(action, input) {
      const local = input.data_mode === 'mock' && !httpMock;
      let raw;
      if (local) raw = mock[action](input);
      else {
        check(
          http && ['simulation', 'mock'].includes(input.data_mode),
          503,
          'ML service not configured',
        );
        let payload;
        if (action === 'infer') {
          const result = inferenceRequest.safeParse(input);
          payload = check(result.success && result.data, 503, 'Invalid ML inference input');
        } else payload = planningPayload(action, input);
        try {
          raw = (await http.post(action, payload)).data;
        } catch (err) {
          throw failure(err, input);
        }
        if (action === 'infer') {
          const output = normalizeResult(raw, payload);
          if (payload.data_mode === 'mock') {
            for (const series of output.horizon.resource_forecasts) {
              for (const point of series.forecasts) {
                if (point.resource_type === 'medical_staff') point.resource_type = 'staff';
                if (point.resource_type === 'supply_stock') point.resource_type = 'stock_units';
              }
            }
          }
          return output;
        }
      }
      const parsed = shapes[action].safeParse(raw);
      return check(parsed.success && parsed.data, 503, 'Invalid ML response');
    },
  };
}
