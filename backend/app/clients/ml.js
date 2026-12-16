import axios from 'axios';
import { check, ApiError } from '../core/utils.js';
import { mock } from './mock.js';
import { inference, scenario, recommendation } from '../validators/dto.js';
const shapes = { infer: inference, simulate: scenario, allocate: recommendation };
export function createClient({ mlUrl, timeout, token }) {
  const http =
    mlUrl &&
    axios.create({
      baseURL: mlUrl + '/internal/v1/',
      headers: { 'X-Internal-Token': token },
      timeout,
      maxRedirects: 0,
      maxContentLength: 16000000,
    });
  return {
    async health() {
      if (!http) return 'unavailable';
      try {
        const { data } = await http.get('health');
        return data.status === 'ok' || data.ready === true ? 'ok' : 'unavailable';
      } catch {
        return 'unavailable';
      }
    },
    async invoke(action, input) {
      let raw;
      if (input.data_mode === 'mock') raw = mock[action](input);
      else {
        check(http && input.data_mode === 'simulation', 503, 'ML service not configured');
        try {
          raw = (await http.post(action, input)).data;
        } catch {
          throw new ApiError(503, 'ML service unavailable');
        }
      }
      const parsed = shapes[action].safeParse(raw);
      return check(parsed.success && parsed.data, 503, 'Invalid ML response');
    },
  };
}
