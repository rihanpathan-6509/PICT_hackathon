export type N = number | null;

export type Role =
  | "state_admin"
  | "district_officer"
  | "analyst"
  | "hospital_reporter"
  | "laboratory_reporter";

export type ReporterRole = "hospital_reporter" | "laboratory_reporter";
export type ReportChannel = "hospital" | "resources" | "lab";
export type ScheduleStatus =
  | "upcoming"
  | "due"
  | "overdue"
  | "completed"
  | "partial"
  | "nil";

export type Geo = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: GeoJSON.MultiPolygon | GeoJSON.Polygon;
    properties: {
      name: string;
      source: string;
      id: string;
      xy: [number, number];
      adjacent: string[];
    };
  }[];
};

export type User = {
  user_id: string;
  email: string;
  role: Role;
  district_ids: string[];
  facility_ids: string[];
  csrf_token?: string;
};

export type Run = {
  simulation_run_id: string;
  start_date: string;
  end_date: string;
  state_version: number;
  current_as_of_timestamp: string | null;
  current_inference_run_id: string | null;
  data_mode: string;
  interactive?: boolean;
};

export type Day = {
  date: string;
  cases: N;
  coverage: N;
  baseline?: N;
  threshold?: N;
  signal?: N;
  risk?: N;
  fever_cases?: N;
  suspected_dengue_visits?: N;
  dengue_admissions?: N;
  valid_tests?: N;
  positive_tests?: N;
  positivity?: N;
};

export type Point = {
  target_date: string;
  predicted_cases: N;
  lower: N;
  upper: N;
};

export type Demand = {
  target_date: string;
  resource_type: string;
  projected_demand: N;
  available_capacity: N;
  gap: N;
  unit: string;
};

export type Evidence = {
  metric: string;
  value: string | number | boolean | null;
  unit?: string | null;
  observed_at?: string;
  engine?: string;
  source_ref?: string;
  model_version?: string | null;
};

export type District = {
  id: string;
  name: string;
  cases: N;
  risk: N;
  reliability: N;
  priority: string;
  history: Day[];
  points: Point[];
  demands: Demand[];
  beds: N;
  occupied: N;
  timeliness: N;
  expected: N;
  received: N;
  blind: boolean | null;
  version: string | null;
  evidence: Evidence[];
  model?: string | null;
  physical?: number;
  operational?: number;
  detailLoaded?: boolean;
  partial?: boolean;
  affectedFacilities?: string[];
  feverCases?: N;
  suspectedDengueVisits?: N;
  dengueAdmissions?: N;
  validTests?: N;
  positiveTests?: N;
  positivity?: N;
};

export type Alert = {
  alert_id: string;
  district_id: string;
  date: string;
  level: string;
  anomaly_score: N;
  evidence: Evidence[];
  candidate: boolean;
  model_version: string | null;
};

export type Cluster = {
  cluster_id: string;
  district_ids: string[];
  watch_district_ids: string[];
  start_date: string;
  end_date: string;
  severity: string;
};

export type Review = {
  review_id?: string;
  reviewer_id: string;
  reason: string;
  decision: string;
  target_version?: number;
  reviewed_at: string;
};

export type Case = {
  investigation_id: string;
  district_id: string;
  assigned_user_id: string;
  status: string;
  version: number;
  alert_id: string | null;
  evidence_refs?: string[];
  notes?: string;
  reviews?: Review[];
};

export type PlanAllocation = {
  district_id: string;
  requested_units: number;
  allocated_units: number;
  unmet_units: number;
  dispatched_units?: number;
  received_units?: number;
  pending_dispatch?: number;
  in_transit?: number;
};

export type Plan = {
  plan_id: string;
  status: string;
  version: number;
  resource_type?: string;
  unmet_demand?: number;
  allocations: PlanAllocation[];
  constraints: { available_units: number; minimum_reserve: number };
};

export type BridgeProgress = {
  target_id: string;
  version: number;
  status: string;
  resource_type: string;
  allocations: Required<PlanAllocation>[];
  progress:
    | "proposed"
    | "rejected"
    | "awaiting_dispatch"
    | "in_transit"
    | "partially_received"
    | "delivered"
    | "no_units";
};

export type BridgeAuditEvent = {
  allocations: PlanAllocation[] | null;
  audit_id: string;
  actor_id: string;
  action: string;
  created_at: string;
  result: string;
  version: N;
  decision: string | null;
  district_id: string | null;
  units: N;
  previous_assignee: string | null;
  assigned_user_id: string | null;
};

export type Facility = {
  facility_id: string;
  name: string;
  district_id: string;
  facility_type?: string;
  location?: { type: string; coordinates: unknown[] } | null;
  capabilities: string[];
  synthetic: boolean;
  states?: string[];
  delays?: N[];
};

export type OverviewSummary = {
  reported_cases: N;
  active_candidate_alerts: N;
  blind_spot_districts: N;
  high_priority_districts: N;
};

export type Snapshot = {
  run: string;
  pin: string;
  date: string;
  asOf: string;
  mode: string;
  rows: District[];
  alerts: Alert[];
  alertsAvailable?: boolean;
  clustersAvailable?: boolean;
  pulseRows?: Alert[];
  clusters: Cluster[];
  cases: Case[];
  facilities: Facility[];
  issues: string[];
  sources: { source_name: string; version: string; limitations: string[] }[];
  engines: Record<string, string>;
  engineReasons?: Record<string, string | null>;
  flags: string[];
  summary?: OverviewSummary;
  alertsTotal?: number;
  alertRowsLoaded?: number;
  casesTotal?: number;
  dashboardBulk?: boolean;
  coverage?: { districts: number; observed: number };
};

export type Schedule = {
  report_id: string;
  facility_id: string;
  district_id: string;
  channel: ReportChannel;
  period_start: string;
  period_end: string;
  due_at: string;
  clock: string;
  status: ScheduleStatus;
  latest_revision: number;
  next_revision: number;
  missing: boolean;
  late: boolean;
  can_submit: boolean;
};

export type HospitalPayload = {
  fever_visits: N;
  suspected_dengue_visits: N;
  admissions: N;
  discharges: N;
  outpatient_visits?: N;
  emergency_visits?: N;
  dengue_admissions?: N;
  referrals?: N;
  deaths?: N;
};

export type ResourcesPayload = {
  staffed_beds: N;
  occupied_beds: N;
  dengue_occupied_beds: N;
  stock_units: N;
  physical_beds?: N;
  operational_beds?: N;
  available_staff?: N;
  diagnostic_kits?: N;
};

export type LabPayload = {
  test_order_id: string | null;
  confirmation_event_id: string | null;
  valid_tests: N;
  positive_tests: N;
  test_type?: "NS1" | "IgM" | "ELISA" | "RT-PCR" | "mixed" | "other" | null;
  ns1_tests?: N;
  igm_tests?: N;
  elisa_tests?: N;
  rt_pcr_tests?: N;
  tests_ordered?: N;
  tests_completed?: N;
  negative_tests?: N;
  pending_tests?: N;
  invalid_tests?: N;
  inconclusive_tests?: N;
};

export type ReportPayload = HospitalPayload | ResourcesPayload | LabPayload;

export type ReportReceipt = {
  report_id: string;
  facility_id: string;
  district_id: string;
  channel: ReportChannel;
  period_start: string;
  period_end: string;
  revision: number;
  acceptance_status: string;
  submitted_at: string;
  received_at: string;
  accepted_at: string | null;
  warnings: string[];
  is_nil: boolean;
  late: boolean;
  partial: boolean;
  positivity: N;
  source: string;
  batch_id: string | null;
  payload?: ReportPayload;
};

export type RejectedAttempt = {
  report_id: string;
  facility_id: string;
  district_id: string;
  channel: ReportChannel;
  period_start: string;
  period_end: string;
  acceptance_status: "rejected";
  revision: N;
  recorded_at: string;
  reason: string;
  request_id: string;
};

export type ImportPreviewRow = {
  row: number;
  status: "valid" | "invalid" | "duplicate";
  errors: string[];
  warnings: string[];
  report_id: string | null;
};

export type ImportPreview = {
  batch_id: string;
  status: "ready" | "rejected";
  expires_at: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  duplicate_rows: number;
  accepted_rows: number;
  rejected_rows: number;
  rows: ImportPreviewRow[];
};

export type ImportConfirm = {
  batch_id: string;
  status: "confirmed";
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  duplicate_rows: number;
  accepted_rows: number;
  rejected_rows: number;
  reports: ReportReceipt[];
};

export type ReporterAccount = {
  user_id: string;
  email: string;
  role: ReporterRole;
  facility_ids: string[];
  district_ids: string[];
  active: boolean;
  version: number;
};

export const shift = (date: string, n: number) =>
  new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10);

export const short = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export const formatIST = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }) + " IST";

export const fmt = (n: N | undefined) =>
  n == null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 1 });

export const pct = (n: N | undefined) => (n == null ? "—" : fmt(n * 100) + "%");

export const sum = (a: N[]) =>
  a.length && a.every((x) => x != null)
    ? (a as number[]).reduce((s, n) => s + n, 0)
    : null;

export const avg = (a: N[]) => {
  const v = a.filter((x) => x != null);
  return v.length ? sum(v)! / v.length : null;
};

export const burden = (d: District, h = 7) =>
  d.points.length >= h
    ? sum(d.points.slice(0, h).map((p) => p.predicted_cases))
    : null;

export const peak = (d: District, k = "total_beds", h = 14) =>
  d.demands
    .filter(
      (x) =>
        x.resource_type === k &&
        x.projected_demand != null &&
        d.points.slice(0, h).some((p) => p.target_date === x.target_date),
    )
    .sort((a, b) => b.projected_demand! - a.projected_demand!)[0];

export const riskLabel = (r: N) =>
  r == null
    ? "Unknown"
    : r >= 80
      ? "Critical"
      : r >= 65
        ? "High"
        : r >= 40
          ? "Watch"
          : "Low";

export const days = (n: number) => Array.from({ length: n }, (_, i) => i);

export const statusNames = [
  "Submitted",
  "Delayed",
  "Missing",
  "Partial",
  "Revised",
  "Verified NIL",
  "Unknown",
];
