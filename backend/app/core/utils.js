import { randomUUID, createHash } from 'node:crypto';
export const id = (prefix) => prefix + '_' + randomUUID();
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const pick = (row, keys) => Object.fromEntries(keys.split(' ').map((k) => [k, row[k] ?? null]));
export const localDay = (time) => new Date(+new Date(time) + 19800000).toISOString().slice(0, 10);
export const cutoff = (date) => new Date(date + 'T23:59:59+05:30');
export const shift = (date, days) =>
  new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
export const iso = (time) => new Date(time).toISOString().replace('.000Z', 'Z');
export const roles = [
  'state_admin',
  'district_officer',
  'hospital_reporter',
  'laboratory_reporter',
  'analyst',
];
export const engines = ['pulse', 'echo', 'nexus', 'horizon', 'prism', 'shield'];
export const features =
  `case_count_input fever_input positivity_input cases_missing fever_missing lab_missing reporting_completeness cases_lag_1 cases_lag_7 cases_mean_7 cases_mean_28 cases_std_28 case_growth_smoothed seasonal_deviation_z cases_per_100k rainfall_mm temperature_c humidity_pct rainfall_prior_14_mean rainfall_lag_14 season_sin season_cos neighbor_mean_cases_per_100k population`.split(
    ' ',
  );
const codes = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
  503: 'UNAVAILABLE',
};
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.code = codes[status];
  }
}
export function check(value, status = 422, message = 'Invalid input') {
  if (!value) throw new ApiError(status, message);
  return value;
}
export const allowed = (user, ...values) => check(values.includes(user.role), 403, 'Role not allowed');
export const scope = (user, district) =>
  user.role === 'state_admin' || user.district_ids.includes(district);
