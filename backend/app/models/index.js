import mongoose from 'mongoose';
import { roles, engines } from '../core/utils.js';
const { Schema } = mongoose;
const str = String,
  num = Number,
  bool = Boolean,
  time = Date,
  json = Schema.Types.Mixed;
const req = (type) => ({ type, required: true });
const key = req(str);
const choice = (...values) => ({ ...key, enum: values });
const day = { ...key, match: /^\d{4}-\d\d-\d\d$/ };
const count = { type: num, min: 0, validate: (v) => v == null || Number.isSafeInteger(v) };
const positive = { type: num, min: 0 };
const ratio = { ...positive, max: 1 };
const list = (type) => ({ type: [type], validate: (items) => items.length <= 1000 });
const ids = list(str);
const run = { simulation_run_id: key, data_mode: choice('mock', 'simulation') };
const district = { district_id: key };
const snapshot = { ...run, inference_run_id: key };
const observed = { ...run, ...district, date: day, as_of_timestamp: req(time) };
const ref = { source_ref: key, source_version: key };
const modelStatus = choice('ok', 'partial', 'unavailable');
const level = choice('none', 'watch', 'high', 'critical');
const output = { ...snapshot, model_version: str, status: modelStatus };
const channel = choice('hospital', 'lab', 'resources');
const beds = {
  staffed_beds: count,
  occupied_beds: count,
  dengue_occupied_beds: count,
  available_staff: count,
  stock_units: count,
};
const geography = { ...ref, ...district, name: key, geometry: json, geometry_version: str };
const version = { ...count, default: 1, required: true };
const evidence = list(
  new Schema(
    {
      engine: key,
      metric: key,
      value: json,
      unit: str,
      source_ref: key,
      observed_at: time,
      model_version: str,
    },
    { _id: false, strict: 'throw' },
  ),
);
function collection(name, fields, unique = [], indexes = [], mutable = false) {
  const schema = new Schema(fields, {
    collection: name,
    strict: 'throw',
    versionKey: false,
    timestamps: { createdAt: 'created_at', updatedAt: mutable ? 'updated_at' : false },
  });
  for (const keys of [...unique, ...indexes]) {
    if (typeof keys === 'string')
      schema.index(Object.fromEntries(keys.split(' ').map((k) => [k, 1])), {
        unique: unique.includes(keys),
      });
    else schema.index(...keys);
  }
  return mongoose.model(name, schema);
}
const db = {
  users: collection(
    'users',
    {
      user_id: key,
      email_normalized: key,
      password_hash: { ...key, select: false },
      role: choice(...roles),
      intake_version: count,
      district_ids: ids,
      facility_ids: ids,
      active: bool,
      version,
    },
    ['user_id', 'email_normalized'],
    [],
    true,
  ),
  sessions: collection(
    'refresh_sessions',
    { session_id: key, user_id: key, token_hash: key, expires_at: req(time), revoked_at: time },
    ['session_id'],
    ['user_id', [{ expires_at: 1 }, { expireAfterSeconds: 0 }]],
    true,
  ),
  districts: collection(
    'districts',
    { ...geography, state_id: key, population: count, population_year: count },
    ['district_id'],
    [[{ geometry: '2dsphere' }]],
  ),
  talukas: collection(
    'talukas',
    { ...geography, taluka_id: key },
    ['taluka_id'],
    ['district_id', [{ geometry: '2dsphere' }]],
  ),
  facilities: collection(
    'facilities',
    {
      ...ref,
      ...district,
      facility_id: key,
      taluka_id: str,
      name: key,
      facility_type: key,
      ownership: str,
      location: json,
      synthetic: bool,
      operational_from: day,
      operational_to: str,
      capabilities: ids,
    },
    ['facility_id'],
    ['district_id facility_id', [{ location: '2dsphere' }]],
  ),
  adjacency: collection(
    'district_adjacency',
    { ...ref, graph_version: key, ...district, neighbor_district_id: key, method: key },
    ['graph_version district_id neighbor_district_id'],
  ),
  weather: collection(
    'weather_daily',
    {
      ...ref,
      ...district,
      date: day,
      rainfall_mm: positive,
      temperature_c: num,
      humidity_pct: { ...positive, max: 100 },
    },
    ['district_id date source_version'],
  ),
  surveillance: collection(
    'surveillance_daily',
    {
      ...observed,
      ...ref,
      suspected_dengue_visits: count,
      dengue_admissions: count,
      reported_cases: count,
      fever_cases: count,
      valid_tests: count,
      positive_tests: count,
      completeness: ratio,
      quality_flags: ids,
      features: json,
    },
    ['simulation_run_id district_id date as_of_timestamp'],
    ['simulation_run_id as_of_timestamp date'],
  ),
  resources: collection(
    'hospital_resources_daily',
    { ...observed, ...ref, facility_id: key, ...beds },
    ['simulation_run_id facility_id date as_of_timestamp'],
    ['simulation_run_id district_id date'],
  ),
  schedules: collection(
    'reporting_schedule',
    {
      ...run,
      ...district,
      report_id: key,
      facility_id: key,
      channel,
      period_start: day,
      period_end: day,
      due_at: req(time),
      eligible: bool,
    },
    ['simulation_run_id report_id'],
    ['simulation_run_id district_id due_at', 'simulation_run_id facility_id channel period_end'],
  ),
  events: collection(
    'reporting_events',
    {
      ...run,
      report_id: key,
      revision: { ...count, required: true },
      submitted_at: req(time),
      received_at: req(time),
      accepted_at: time,
      acceptance_status: key,
      is_nil: bool,
      payload_ref: key,
      field_completeness: ratio,
      actor_id: str,
      source: str,
      batch_id: str,
      warnings: ids,
      recorded_at: time,
    },
    ['simulation_run_id report_id revision'],
    ['simulation_run_id accepted_at'],
  ),
  reportIdentifiers: collection(
    'report_identifiers',
    { ...run, kind: key, identifier: key, report_id: key },
    ['simulation_run_id kind identifier'],
  ),
  imports: collection(
    'report_imports',
    {
      ...run,
      batch_id: key,
      actor_id: key,
      channel,
      checksum: key,
      state_version: count,
      actor_version: count,
      status: choice('ready', 'rejected', 'confirmed'),
      rows: [json],
      summary: req(json),
      expires_at: time,
    },
    ['batch_id'],
    ['simulation_run_id actor_id', [{ expires_at: 1 }, { expireAfterSeconds: 0 }]],
    true,
  ),
  payloads: collection(
    'report_payloads',
    { ...run, payload_ref: key, channel, payload: req(json) },
    ['payload_ref'],
    [
      'simulation_run_id channel payload.test_order_id',
      'simulation_run_id channel payload.confirmation_event_id',
    ],
  ),
  alerts: collection(
    'anomaly_alerts',
    {
      ...output,
      ...district,
      alert_id: key,
      date: day,
      anomaly_score: ratio,
      level,
      candidate: bool,
      evidence,
    },
    ['inference_run_id district_id date', 'alert_id'],
  ),
  reporting: collection(
    'reporting_alerts',
    {
      ...output,
      ...district,
      date: day,
      expected_reports: count,
      received_reports: count,
      completeness: ratio,
      timeliness: ratio,
      blind_spot: bool,
      affected_facility_ids: { type: [str], validate: (items) => items.length <= 10000 },
    },
    ['inference_run_id district_id date'],
  ),
  clusters: collection(
    'outbreak_clusters',
    {
      ...output,
      cluster_id: key,
      district_ids: ids,
      watch_district_ids: ids,
      start_date: day,
      end_date: day,
      severity: level,
    },
    ['inference_run_id cluster_id'],
  ),
  cases: collection(
    'case_forecasts',
    {
      ...output,
      ...district,
      target_date: day,
      horizon_days: count,
      predicted_cases: positive,
      lower: positive,
      upper: positive,
      target_definition: key,
    },
    ['inference_run_id district_id target_date'],
  ),
  demands: collection(
    'resource_forecasts',
    {
      ...output,
      ...district,
      target_date: day,
      resource_type: key,
      projected_demand: positive,
      available_capacity: positive,
      gap: positive,
      unit: key,
    },
    ['inference_run_id district_id target_date resource_type'],
  ),
  risks: collection(
    'district_risk_scores',
    {
      ...output,
      ...district,
      date: day,
      risk_index: { ...positive, max: 100 },
      reliability: ratio,
      investigation_priority: choice('low', 'medium', 'high', 'urgent'),
      evidence,
    },
    ['inference_run_id district_id date'],
  ),
  investigations: collection(
    'investigations',
    {
      ...snapshot,
      ...district,
      investigation_id: key,
      alert_id: str,
      status: choice('open', 'investigating', 'confirmed', 'rejected', 'insufficient_evidence'),
      assigned_user_id: key,
      notes: str,
      evidence_refs: ids,
      version,
    },
    ['investigation_id'],
    ['simulation_run_id district_id status'],
    true,
  ),
  revisions: collection(
    'allocation_revisions',
    {
      ...snapshot,
      plan_id: key,
      version,
      actor_id: str,
      reason: str,
      allocations: list(
        new Schema(
          { district_id: key, requested_units: count, allocated_units: count, unmet_units: count },
          { _id: false },
        ),
      ),
      constraints: req(json),
      unmet_demand: count,
      resource_type: key,
    },
    ['plan_id version'],
  ),
  plans: collection(
    'allocation_plans',
    {
      ...snapshot,
      plan_id: key,
      resource_type: key,
      allocations: list(
        new Schema(
          {
            district_id: key,
            requested_units: count,
            allocated_units: count,
            unmet_units: count,
            dispatched_units: count,
            received_units: count,
          },
          { _id: false },
        ),
      ),
      unmet_demand: count,
      constraints: req(json),
      status: choice('proposed', 'approved', 'rejected'),
      version,
    },
    ['plan_id'],
    ['simulation_run_id status'],
    true,
  ),
  scenarios: collection(
    'simulation_scenarios',
    {
      ...snapshot,
      ...district,
      scenario_id: key,
      assumptions: json,
      baseline: json,
      result: json,
      limitations: ids,
      created_by: key,
      horizon_days: count,
    },
    ['scenario_id'],
  ),
  reviews: collection(
    'reviews',
    {
      ...snapshot,
      review_id: key,
      target_type: choice('investigation', 'allocation_plan'),
      target_id: key,
      decision: key,
      reason: key,
      reviewer_id: key,
      target_version: count,
      reviewed_at: req(time),
    },
    ['review_id', 'target_type target_id target_version'],
  ),
  runs: collection(
    'simulation_runs',
    {
      ...run,
      start_date: day,
      end_date: day,
      current_inference_run_id: str,
      current_as_of_timestamp: time,
      config_version: key,
      state_version: count,
      graph_version: key,
      feature_version: key,
      snapshot_version: key,
      district_ids: ids,
      interactive: bool,
      intake_version: count,
      pending_job: str,
    },
    ['simulation_run_id'],
    [],
    true,
  ),
  inferences: collection(
    'inference_runs',
    {
      ...snapshot,
      as_of_timestamp: req(time),
      snapshot_version: key,
      feature_version: key,
      config_version: str,
      graph_version: str,
      input_hash: str,
      model_versions: json,
      engine_statuses: json,
      quality_flags: ids,
      status: choice('queued', 'running', 'succeeded', 'partial', 'failed'),
      idempotency_key: key,
      error_summary: str,
      job_id: key,
      expected_state_version: count,
      lease_until: time,
      lease_id: str,
    },
    ['inference_run_id', 'simulation_run_id idempotency_key', 'job_id'],
    ['simulation_run_id as_of_timestamp', 'status lease_until'],
    true,
  ),
  registry: collection(
    'model_registry',
    {
      engine: choice(...engines),
      model_version: key,
      artifact_ref: key,
      feature_version: key,
      training_manifest_ref: key,
      status: modelStatus,
      checksum: key,
    },
    ['engine model_version'],
  ),
  audit: collection(
    'audit_logs',
    {
      audit_id: key,
      actor_id: key,
      action: key,
      resource_type: key,
      resource_id: key,
      request_id: key,
      result: key,
      inference_run_id: str,
      version: count,
      district_id: str,
      units: count,
      decision: str,
      reason: str,
      previous_assignee: str,
      assigned_user_id: str,
      simulation_run_id: str,
      data_mode: str,
    },
    ['audit_id'],
    ['resource_type resource_id created_at', 'simulation_run_id resource_id version'],
  ),
  manifests: collection(
    'data_manifests',
    {
      ...run,
      manifest_id: key,
      source_name: key,
      version: key,
      path_or_uri: key,
      checksum: key,
      license: str,
      row_count: count,
      date_range: json,
      limitations: ids,
    },
    ['manifest_id'],
  ),
  commands: collection(
    'command_receipts',
    {
      ...run,
      actor_id: key,
      action: key,
      key,
      actor_version: count,
      body_hash: key,
      response: req(json),
      http_status: num,
    },
    ['simulation_run_id actor_id action key'],
  ),
};
export default db;
