export type N = number | null;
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
  role: "state_admin" | "district_officer" | "analyst" | "hospital_reporter";
  district_ids: string[];
};
export type Run = {
  simulation_run_id: string;
  start_date: string;
  end_date: string;
  state_version: number;
  current_as_of_timestamp: string | null;
  current_inference_run_id: string | null;
  data_mode: string;
};
export type Day = {
  date: string;
  cases: N;
  coverage: N;
  baseline?: N;
  threshold?: N;
  signal?: N;
  risk?: N;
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
  reviewer_id: string;
  reason: string;
  decision: string;
  reviewed_at: string;
};
export type Case = {
  investigation_id: string;
  district_id: string;
  assigned_user_id: string;
  status: string;
  version: number;
  alert_id: string | null;
  notes?: string;
  reviews?: Review[];
};
export type Plan = {
  plan_id: string;
  status: string;
  version: number;
  allocations: {
    district_id: string;
    requested_units: number;
    allocated_units: number;
    unmet_units: number;
  }[];
  constraints: { available_units: number; minimum_reserve: number };
};
export type Facility = {
  facility_id: string;
  name: string;
  district_id: string;
  capabilities: string[];
  synthetic: boolean;
  states?: string[];
  delays?: N[];
};
export type Snapshot = {
  run: string;
  pin: string;
  date: string;
  asOf: string;
  mode: string;
  rows: District[];
  alerts: Alert[];
  clusters: Cluster[];
  cases: Case[];
  facilities: Facility[];
  issues: string[];
  sources: { source_name: string; version: string; limitations: string[] }[];
  engines: Record<string, string>;
  flags: string[];
};
export const shift = (date: string, n: number) =>
  new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10);
export const short = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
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
