import axios from "axios";
import { z } from "zod";
import { hasPermission } from "../permissions";
import type {
  Alert,
  BridgeAuditEvent,
  BridgeProgress,
  Case,
  Cluster,
  Day,
  Demand,
  District,
  Evidence,
  Facility,
  ImportConfirm,
  ImportPreview,
  N,
  OverviewSummary,
  Plan,
  Point,
  RejectedAttempt,
  ReportChannel,
  ReportReceipt,
  ReporterAccount,
  Run,
  Schedule,
  ScheduleStatus,
  Snapshot,
  User,
} from "../model";

const client = axios.create({
  baseURL: "/api/",
  timeout: 15000,
  withCredentials: true,
});

let csrf = "";
let refresh: Promise<unknown> | undefined;

export function clearSessionState() {
  csrf = "";
  refresh = undefined;
}

export const envelope = z.object({
  data: z.unknown(),
  meta: z.object({
    request_id: z.string().optional(),
    inference_run_id: z.string().optional(),
    simulation_run_id: z.string().optional(),
    as_of_timestamp: z.string().optional(),
    data_mode: z.string().optional(),
    page: z.number().optional(),
    limit: z.number().optional(),
    total: z.number().optional(),
    status: z.string().optional(),
    quality_flags: z.array(z.string()).optional(),
  }),
});

export type EnvelopeMeta = z.infer<typeof envelope>["meta"];
export type Params = Record<string, string | number | undefined>;

export type ErrorDetail = {
  field: string;
  code: string;
  message?: string;
};

export class ApiClientError extends Error {
  status?: number;
  code?: string;
  requestId?: string;
  details: ErrorDetail[];
  retryAfter?: number;
  rawMessage: string;

  constructor(options: {
    message: string;
    status?: number;
    code?: string;
    requestId?: string;
    details?: ErrorDetail[];
    retryAfter?: number;
  }) {
    super(
      [options.message, options.requestId].filter(Boolean).join(" · "),
    );
    this.name = "ApiClientError";
    this.rawMessage = options.message;
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
    this.details = options.details ?? [];
    this.retryAfter = options.retryAfter;
  }
}

function cleanParams(params: Params): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

function parseErrorPayload(
  rawData: unknown,
  fallbackMessage: string,
  status?: number,
  headers?: Record<string, unknown>,
): ApiClientError {
  let payload = rawData as
    | {
        error?: { code?: string; message?: string; details?: ErrorDetail[] };
        meta?: { request_id?: string };
      }
    | undefined;
  if (typeof rawData === "string") {
    try {
      payload = JSON.parse(rawData);
    } catch {
      payload = undefined;
    }
  }
  const retryHeader = headers?.["retry-after"];
  const retryAfter =
    typeof retryHeader === "string" && /^\d+$/.test(retryHeader)
      ? Number(retryHeader)
      : undefined;
  const details = Array.isArray(payload?.error?.details)
    ? payload!.error!.details.map((d) => ({
        field: String(d?.field ?? ""),
        code: String(d?.code ?? "custom"),
        message: d?.message ? String(d.message) : undefined,
      }))
    : [];
  return new ApiClientError({
    message: payload?.error?.message || fallbackMessage,
    status,
    code: payload?.error?.code,
    requestId: payload?.meta?.request_id,
    details,
    retryAfter,
  });
}

async function send<T>(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
  body?: unknown,
  key?: string,
  retry = true,
): Promise<{ data: T; meta: EnvelopeMeta }> {
  const token = csrf;
  const cleaned = cleanParams(params);
  try {
    const response = await client.request({
      url: path,
      method: body !== undefined ? "POST" : "GET",
      params: cleaned,
      signal,
      data: body,
      headers: {
        ...(body !== undefined && token && path !== "auth/login"
          ? { "X-CSRF-Token": token }
          : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
    });
    const { data, meta } = envelope.parse(response.data);
    if (
      cleaned.inference_run_id &&
      (meta.inference_run_id !== cleaned.inference_run_id ||
        meta.simulation_run_id !== cleaned.simulation_run_id)
    ) {
      throw new ApiClientError({
        message: "Snapshot mismatch",
        requestId: meta.request_id,
      });
    }
    if (path.startsWith("auth/")) {
      if (path === "auth/logout") csrf = "";
      else csrf = (data as { csrf_token?: string }).csrf_token || "";
    }
    return { data: data as T, meta };
  } catch (e) {
    if (!axios.isAxiosError(e) || axios.isCancel(e)) throw e;
    if (
      e.response?.status === 401 &&
      retry &&
      token &&
      !path.startsWith("auth/")
    ) {
      if (token === csrf) await rotate();
      return send(path, params, signal, body, key, false);
    }
    if (e.response?.status === 401 && path !== "auth/login") {
      clearSessionState();
      window.dispatchEvent(new Event("session-ended"));
    }
    throw parseErrorPayload(
      e.response?.data,
      e.message,
      e.response?.status,
      e.response?.headers as Record<string, unknown> | undefined,
    );
  }
}

export async function getText(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
  retry = true,
): Promise<string> {
  const token = csrf;
  const cleaned = cleanParams(params);
  try {
    const response = await client.request<string>({
      url: path,
      method: "GET",
      params: cleaned,
      signal,
      responseType: "text",
      headers: { Accept: "text/csv, text/plain" },
    });
    return typeof response.data === "string"
      ? response.data
      : String(response.data ?? "");
  } catch (e) {
    if (!axios.isAxiosError(e) || axios.isCancel(e)) throw e;
    if (e.response?.status === 401 && retry && token) {
      if (token === csrf) await rotate();
      return getText(path, params, signal, false);
    }
    if (e.response?.status === 401) {
      clearSessionState();
      window.dispatchEvent(new Event("session-ended"));
    }
    throw parseErrorPayload(
      e.response?.data,
      e.message,
      e.response?.status,
      e.response?.headers as Record<string, unknown> | undefined,
    );
  }
}

export function rotate() {
  return (refresh ??= send("auth/refresh", {}, undefined, {}).finally(() => {
    refresh = undefined;
  }));
}

export const getEnvelope = <T>(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
) => send<T>(path, params, signal);

export const postEnvelope = <T>(
  path: string,
  body: unknown,
  key: string = crypto.randomUUID(),
) =>
  send<T>(
    path,
    {},
    undefined,
    body,
    path.startsWith("auth/") ? undefined : key,
  );

export const get = async <T>(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
) => (await send<T>(path, params, signal)).data;

export const post = async <T>(
  path: string,
  body: unknown,
  key: string = crypto.randomUUID(),
) => (await postEnvelope<T>(path, body, key)).data;

export const runs = (signal?: AbortSignal) =>
  get<Run[]>("simulation-runs", {}, signal);

export const dateIST = (iso: string) =>
  new Date(Date.parse(iso) + 19800000).toISOString().slice(0, 10);

export type SurveillanceRow = {
  date: string;
  reported_cases: N;
  fever_cases?: N;
  suspected_dengue_visits?: N;
  dengue_admissions?: N;
  valid_tests?: N;
  positive_tests?: N;
  positivity?: N;
  reporting_completeness: N;
};

export type ReportingSummary = {
  expected_reports: N;
  received_reports: N;
  completeness: N;
  timeliness: N;
  blind_spot: boolean | null;
  affected_facility_ids?: string[];
  history?: { date: string; completeness: N }[];
};

export type ForecastBody = {
  district_id?: string;
  target_definition?: string | null;
  points: Point[];
  model_version: string | null;
};

export type ResourcesBody = {
  district_id?: string;
  observed: { staffed_beds: N; occupied_beds: N };
  forecasts: Demand[];
};

export type RiskBody = {
  district_id?: string;
  risk_index?: N;
  reliability?: N;
  investigation_priority?: string | null;
  evidence: Evidence[];
  model_version: string | null;
};

export type DashboardDistrictPayload = {
  district_id: string;
  partial: boolean;
  surveillance: SurveillanceRow[];
  reporting: ReportingSummary;
  forecast: ForecastBody;
  resources: ResourcesBody;
  risk: RiskBody;
};

function mapSurveillance(rows: SurveillanceRow[]): Day[] {
  return rows
    .map((v) => ({
      date: v.date,
      cases: v.reported_cases,
      coverage: v.reporting_completeness,
      fever_cases: v.fever_cases ?? null,
      suspected_dengue_visits: v.suspected_dengue_visits ?? null,
      dengue_admissions: v.dengue_admissions ?? null,
      valid_tests: v.valid_tests ?? null,
      positive_tests: v.positive_tests ?? null,
      positivity: v.positivity ?? null,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function mergeDistrictDetail(
  base: District,
  detail: {
    surveillance?: SurveillanceRow[] | null;
    reporting?: ReportingSummary | null;
    forecast?: ForecastBody | null;
    resources?: ResourcesBody | null;
    risk?: RiskBody | null;
    partial?: boolean;
  },
): District {
  const history = detail.surveillance
    ? mapSurveillance(detail.surveillance)
    : base.history;
  const latest = history.at(-1);
  return {
    ...base,
    detailLoaded: true,
    partial: detail.partial ?? base.partial,
    blind: detail.reporting?.blind_spot ?? base.blind,
    expected: detail.reporting?.expected_reports ?? base.expected,
    received: detail.reporting?.received_reports ?? base.received,
    timeliness: detail.reporting?.timeliness ?? base.timeliness,
    affectedFacilities:
      detail.reporting?.affected_facility_ids ?? base.affectedFacilities,
    history,
    feverCases: latest?.fever_cases ?? base.feverCases ?? null,
    suspectedDengueVisits:
      latest?.suspected_dengue_visits ?? base.suspectedDengueVisits ?? null,
    dengueAdmissions:
      latest?.dengue_admissions ?? base.dengueAdmissions ?? null,
    validTests: latest?.valid_tests ?? base.validTests ?? null,
    positiveTests: latest?.positive_tests ?? base.positiveTests ?? null,
    positivity: latest?.positivity ?? base.positivity ?? null,
    points: detail.forecast?.points ?? base.points,
    version: detail.forecast?.model_version ?? base.version,
    demands: detail.resources?.forecasts ?? base.demands,
    beds: detail.resources?.observed?.staffed_beds ?? base.beds,
    occupied: detail.resources?.observed?.occupied_beds ?? base.occupied,
    evidence: detail.risk?.evidence ?? base.evidence,
    model: detail.risk?.model_version ?? base.model,
  };
}

export async function fetchDistrictDetail(
  runId: string,
  pin: string,
  districtId: string,
  signal?: AbortSignal,
) {
  const params = { simulation_run_id: runId, inference_run_id: pin };
  const encoded = encodeURIComponent(districtId);
  const issues: string[] = [];
  async function opt<T>(path: string, extra: Params = {}) {
    try {
      const r = await send<T>(path, { ...params, ...extra }, signal);
      if (r.meta.status === "unavailable") {
        issues.push(path + " · unavailable");
        return null;
      }
      if (r.meta.status === "partial") issues.push(path + " · partial");
      return r.data;
    } catch (e) {
      if (axios.isCancel(e) || signal?.aborted) throw e;
      issues.push(path + " · " + String(e));
      return null;
    }
  }
  const [surveillance, reporting, forecast, resources, risk] =
    await Promise.all([
      opt<SurveillanceRow[]>("surveillance/" + encoded),
      opt<ReportingSummary>("reporting/" + encoded),
      opt<ForecastBody>("forecast/" + encoded, { horizon_days: 14 }),
      opt<ResourcesBody>("resources/" + encoded, { horizon_days: 14 }),
      opt<RiskBody>("risk/" + encoded),
    ]);
  return {
    surveillance,
    reporting,
    forecast,
    resources,
    risk,
    issues,
  };
}

export async function fetchFacilitiesPage(
  runId: string,
  districtId: string,
  page = 1,
  limit = 50,
  pin?: string | null,
  signal?: AbortSignal,
) {
  return send<Facility[]>(
    "facilities",
    {
      simulation_run_id: runId,
      district_id: districtId,
      page,
      limit,
      ...(pin ? { inference_run_id: pin } : {}),
    },
    signal,
  );
}

export async function fetchAllFacilitiesForDistrict(
  runId: string,
  districtId: string,
  pin?: string | null,
  signal?: AbortSignal,
): Promise<Facility[]> {
  const all: Facility[] = [];
  let page = 1;
  while (true) {
    const res = await fetchFacilitiesPage(
      runId,
      districtId,
      page,
      200,
      pin,
      signal,
    );
    all.push(...res.data);
    const total = res.meta.total ?? all.length;
    if (all.length >= total || res.data.length === 0) break;
    page++;
  }
  return all;
}

export async function fetchAssignedFacilities(
  runId: string,
  districtIds: string[],
  pin?: string | null,
  signal?: AbortSignal,
): Promise<Facility[]> {
  const results = await Promise.all(
    districtIds.map((d) => fetchAllFacilitiesForDistrict(runId, d, pin, signal)),
  );
  const byId = new Map<string, Facility>();
  for (const f of results.flat()) {
    byId.set(f.facility_id, f);
  }
  return [...byId.values()].sort((a, b) =>
    a.facility_id.localeCompare(b.facility_id),
  );
}

export async function loadOverviewSnapshot(
  run: Run,
  user: User,
  signal: AbortSignal,
): Promise<Snapshot> {
  const id = run.simulation_run_id;
  const issues: string[] = [];
  const overview = await send<{
    summary?: OverviewSummary;
    districts: {
      district_id: string;
      name: string;
      reported_cases: N;
      risk_index: N;
      reliability: N;
      investigation_priority: string | null;
    }[];
  }>(
    "overview",
    {
      simulation_run_id: id,
      ...(run.current_inference_run_id
        ? { inference_run_id: run.current_inference_run_id }
        : {}),
    },
    signal,
  );
  const { inference_run_id: pin, as_of_timestamp: asOf } = overview.meta;
  if (!pin || !asOf || overview.meta.simulation_run_id !== id) {
    throw new ApiClientError({
      message: "No published snapshot",
      status: 503,
      requestId: overview.meta.request_id,
    });
  }
  const params = { simulation_run_id: id, inference_run_id: pin };
  async function optionalEnvelope<T>(
    path: string,
    extra: Params = {},
    paged = false,
  ) {
    try {
      const r = await send<T>(
        path,
        { ...params, ...extra, ...(paged ? { limit: 200, page: 1 } : {}) },
        signal,
      );
      if (r.meta.status === "unavailable") {
        issues.push(path + " · unavailable");
        return null;
      }
      if (r.meta.status === "partial" || (r.meta.total ?? 0) > 200) {
        issues.push(path + " · partial");
      }
      return r;
    } catch (e) {
      if (axios.isCancel(e) || signal.aborted) throw e;
      issues.push(path + " · " + String(e));
      return null;
    }
  }

  const [alertsRes, clustersRes, casesRes, qualityRes] = await Promise.all([
    optionalEnvelope<Alert[]>(
      "alerts",
      { from: dateIST(asOf), to: dateIST(asOf) },
      true,
    ),
    optionalEnvelope<Cluster[]>("clusters"),
    hasPermission(user, "investigations:read")
      ? optionalEnvelope<Case[]>("investigations", { limit: 50, page: 1 })
      : Promise.resolve(null),
    optionalEnvelope<{
      sources: Snapshot["sources"];
      model_statuses: Record<
        string,
        string | { status: string; reason?: string | null }
      >;
      quality_flags: string[];
      coverage?: { districts: number; observed: number };
    }>("data-quality"),
  ]);

  const rows: District[] = overview.data.districts
    .map((r) => ({
      id: r.district_id,
      name: r.name,
      cases: r.reported_cases,
      risk: r.risk_index,
      reliability: r.reliability,
      priority: r.investigation_priority ?? "Unknown",
      blind: null,
      expected: null,
      received: null,
      timeliness: null,
      history: [],
      points: [],
      version: null,
      demands: [],
      beds: null,
      occupied: null,
      evidence: [],
      model: null,
      detailLoaded: false,
    }))
    .sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1));

  const engineEntries = Object.entries(qualityRes?.data.model_statuses ?? {});
  return {
    run: id,
    pin,
    asOf,
    date: dateIST(asOf),
    mode: run.data_mode,
    summary: overview.data.summary,
    rows,
    alertsAvailable: !!alertsRes,
    clustersAvailable: !!clustersRes,
    pulseRows: alertsRes?.data,
    alerts: (alertsRes?.data ?? []).filter((a) => a.candidate),
    alertsTotal: alertsRes?.meta.total,
    alertRowsLoaded: alertsRes?.data.length,
    clusters: clustersRes?.data ?? [],
    cases: casesRes?.data ?? [],
    casesTotal: casesRes?.meta.total,
    facilities: [],
    issues,
    sources: qualityRes?.data.sources ?? [],
    coverage: qualityRes?.data.coverage,
    engines: Object.fromEntries(
      engineEntries.map(([k, v]) => [k, typeof v === "string" ? v : v.status]),
    ),
    engineReasons: Object.fromEntries(
      engineEntries.map(([k, v]) => [
        k,
        typeof v === "string" ? null : (v.reason ?? null),
      ]),
    ),
    flags: qualityRes?.data.quality_flags ?? overview.meta.quality_flags ?? [],
    dashboardBulk: false,
  };
}

export async function tryDashboardBulk(
  runId: string,
  pin: string,
  signal: AbortSignal,
): Promise<{
  supported: boolean;
  districts: DashboardDistrictPayload[];
  model_statuses?: Record<
    string,
    string | { status: string; reason?: string | null }
  >;
}> {
  const districts: DashboardDistrictPayload[] = [];
  let page = 1;
  let model_statuses:
    | Record<string, string | { status: string; reason?: string | null }>
    | undefined;
  try {
    while (true) {
      const res = await send<{
        districts: DashboardDistrictPayload[];
        model_statuses: Record<
          string,
          string | { status: string; reason?: string | null }
        >;
      }>(
        "dashboard",
        { simulation_run_id: runId, inference_run_id: pin, page },
        signal,
      );
      districts.push(...res.data.districts);
      model_statuses ??= res.data.model_statuses;
      const total = res.meta.total ?? districts.length;
      if (districts.length >= total || res.data.districts.length === 0) break;
      page++;
    }
    return { supported: true, districts, model_statuses };
  } catch (e) {
    if (axios.isCancel(e) || signal.aborted) throw e;
    if (e instanceof ApiClientError && e.status === 404) {
      return { supported: false, districts: [] };
    }
    throw e;
  }
}

export async function snapshot(
  run: Run,
  user: User,
  signal: AbortSignal,
): Promise<Snapshot> {
  const base = await loadOverviewSnapshot(run, user, signal);
  const bulk = await tryDashboardBulk(base.run, base.pin, signal);
  if (bulk.supported && bulk.districts.length) {
    const byId = new Map(bulk.districts.map((d) => [d.district_id, d]));
    return {
      ...base,
      dashboardBulk: true,
      rows: base.rows.map((row) => {
        const d = byId.get(row.id);
        return d ? mergeDistrictDetail(row, d) : row;
      }),
    };
  }
  if (!base.rows.length) return base;
  const first = base.rows[0];
  const detail = await fetchDistrictDetail(base.run, base.pin, first.id, signal);
  return {
    ...base,
    issues: [...base.issues, ...detail.issues],
    rows: base.rows.map((row, idx) =>
      idx === 0 ? mergeDistrictDetail(row, detail) : row,
    ),
  };
}

// Reporting portal, monitoring, accounts, and Bridge API helpers

export type ScheduleQuery = {
  simulation_run_id: string;
  district_id?: string;
  facility_id?: string;
  report_id?: string;
  channel?: ReportChannel;
  from?: string;
  to?: string;
  status?: ScheduleStatus;
  page?: number;
  limit?: number;
};

export function fetchSchedules(q: ScheduleQuery, signal?: AbortSignal) {
  return getEnvelope<Schedule[]>("reports/schedules", q, signal);
}

export type HistoryQuery = {
  simulation_run_id: string;
  district_id?: string;
  facility_id?: string;
  report_id?: string;
  channel?: ReportChannel;
  from?: string;
  to?: string;
  outcome?: "accepted" | "rejected";
  page?: number;
  limit?: number;
};

export function fetchHistory<T = ReportReceipt | RejectedAttempt>(
  q: HistoryQuery,
  signal?: AbortSignal,
) {
  return getEnvelope<T[]>("reports/history", q, signal);
}

export function downloadReportTemplate(
  channel: ReportChannel,
  signal?: AbortSignal,
) {
  return getText("reports/template", { channel }, signal);
}

export function submitReport(
  channel: ReportChannel,
  body: Record<string, unknown>,
  key: string,
) {
  return postEnvelope<ReportReceipt>("reports/" + channel, body, key);
}

export function previewCsvImport(
  body: {
    simulation_run_id: string;
    channel: ReportChannel;
    filename: string;
    csv: string;
  },
  key: string,
) {
  return postEnvelope<ImportPreview>("reports/import/preview", body, key);
}

export function confirmCsvImport(
  body: {
    simulation_run_id: string;
    batch_id: string;
    confirm: true;
  },
  key: string,
) {
  return postEnvelope<ImportConfirm>("reports/import/confirm", body, key);
}

export function fetchReporterAccounts(
  params: { simulation_run_id: string; page?: number; limit?: number },
  signal?: AbortSignal,
) {
  return getEnvelope<ReporterAccount[]>("reporting/accounts", params, signal);
}

export function saveReporterAccount(
  body: Record<string, unknown>,
  key: string,
) {
  return postEnvelope<ReporterAccount>("reporting/accounts/save", body, key);
}

export function fetchBridgeProgress(
  params: { simulation_run_id: string; inference_run_id: string; target_id: string },
  signal?: AbortSignal,
) {
  return getEnvelope<BridgeProgress>("bridge/progress", params, signal);
}

export function fetchBridgeAudit(
  params: {
    simulation_run_id: string;
    inference_run_id: string;
    target_type: "investigation" | "allocation_plan";
    target_id: string;
    page?: number;
    limit?: number;
  },
  signal?: AbortSignal,
) {
  return getEnvelope<BridgeAuditEvent[]>("bridge/audit", params, signal);
}
