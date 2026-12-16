import axios from "axios";
import { z } from "zod";
import type {
  Alert,
  Case,
  Cluster,
  Demand,
  District,
  Evidence,
  Facility,
  N,
  Point,
  Run,
  Snapshot,
  User,
} from "../model";
const client = axios.create({
  baseURL: "/api/",
  timeout: 15000,
  withCredentials: true,
});
let csrf = "",
  refresh: Promise<unknown> | undefined;
const envelope = z.object({
  data: z.unknown(),
  meta: z.object({
    inference_run_id: z.string().optional(),
    simulation_run_id: z.string().optional(),
    as_of_timestamp: z.string().optional(),
    data_mode: z.string().optional(),
    total: z.number().optional(),
    status: z.string().optional(),
    quality_flags: z.array(z.string()).optional(),
  }),
});
type Params = Record<string, string | number>;
async function send<T>(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
  body?: unknown,
  key?: string,
  retry = true,
): Promise<{ data: T; meta: z.infer<typeof envelope>["meta"] }> {
  const token = csrf;
  try {
    const response = await client.request({
      url: path,
      method: body ? "POST" : "GET",
      params,
      signal,
      data: body,
      headers: {
        ...(body && token && path !== "auth/login"
          ? { "X-CSRF-Token": token }
          : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
    });
    const { data, meta } = envelope.parse(response.data);
    if (
      params.inference_run_id &&
      (meta.inference_run_id !== params.inference_run_id ||
        meta.simulation_run_id !== params.simulation_run_id)
    )
      throw Error("Snapshot mismatch");
    if (path.startsWith("auth/"))
      csrf = (data as { csrf_token?: string }).csrf_token || "";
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
    if (e.response?.status === 401 && path !== "auth/login")
      window.dispatchEvent(new Event("session-ended"));
    const r = e.response?.data;
    throw Error(
      [r?.error?.message || e.message, r?.meta?.request_id]
        .filter(Boolean)
        .join(" · "),
    );
  }
}
export function rotate() {
  return (refresh ??= send("auth/refresh", {}, undefined, {}).finally(() => {
    refresh = undefined;
  }));
}
export const get = async <T>(
  path: string,
  params: Params = {},
  signal?: AbortSignal,
) => (await send<T>(path, params, signal)).data;
export const post = async <T>(
  path: string,
  body: unknown,
  key = crypto.randomUUID(),
) =>
  (
    await send<T>(
      path,
      {},
      undefined,
      body,
      path.startsWith("auth/") ? undefined : key,
    )
  ).data;
export const runs = (signal?: AbortSignal) =>
  get<Run[]>("simulation-runs", {}, signal);
export const dateIST = (iso: string) =>
  new Date(Date.parse(iso) + 19800000).toISOString().slice(0, 10);
export async function snapshot(
  run: Run,
  user: User,
  signal: AbortSignal,
): Promise<Snapshot> {
  const id = run.simulation_run_id,
    issues: string[] = [];
  const overview = await send<{
    districts: {
      district_id: string;
      name: string;
      reported_cases: N;
      risk_index: N;
      reliability: N;
      investigation_priority: string;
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
  if (!pin || !asOf || overview.meta.simulation_run_id !== id)
    throw Error("No published snapshot");
  const params = { simulation_run_id: id, inference_run_id: pin };
  async function optional<T>(path: string, extra: Params = {}, paged = false) {
    try {
      const r = await send<T>(
        path,
        { ...params, ...extra, ...(paged ? { limit: 200 } : {}) },
        signal,
      );
      if (r.meta.status === "unavailable") throw Error("Unavailable");
      if (r.meta.status === "partial" || (r.meta.total ?? 0) > 200)
        issues.push(path + " · partial");
      return r.data;
    } catch (e) {
      if (signal.aborted) throw e;
      issues.push(path + " · " + String(e));
      return null;
    }
  }
  const [alerts, clusters, cases, quality] = await Promise.all([
    optional<Alert[]>(
      "alerts",
      { from: dateIST(asOf), to: dateIST(asOf) },
      true,
    ),
    optional<Cluster[]>("clusters"),
    user.role === "hospital_reporter"
      ? null
      : optional<Case[]>("investigations", {}, true),
    optional<{
      sources: Snapshot["sources"];
      model_statuses: Record<string, string | { status: string }>;
      quality_flags: string[];
    }>("data-quality"),
  ]);
  const facilities: Facility[] = [],
    rows: District[] = [];
  const queue = [...overview.data.districts];
  async function worker() {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const d = r.district_id,
        encoded = encodeURIComponent(d);
      const [hist, echo, forecast, resources, risk, sites] = await Promise.all([
        optional<
          { date: string; reported_cases: N; reporting_completeness: N }[]
        >("surveillance/" + encoded),
        optional<{
          timeliness: N;
          blind_spot: boolean | null;
          expected_reports: N;
          received_reports: N;
        }>("reporting/" + encoded),
        optional<{ points: Point[]; model_version: string }>(
          "forecast/" + encoded,
          { horizon_days: 14 },
        ),
        optional<{
          observed: { staffed_beds: N; occupied_beds: N };
          forecasts: Demand[];
        }>("resources/" + encoded, { horizon_days: 14 }),
        optional<{ evidence: Evidence[]; model_version: string }>(
          "risk/" + encoded,
        ),
        optional<Facility[]>("facilities", { district_id: d }, true),
      ]);
      facilities.push(...(sites ?? []));
      rows.push({
        id: d,
        name: r.name,
        cases: r.reported_cases,
        risk: r.risk_index,
        reliability: r.reliability,
        priority: r.investigation_priority ?? "Unknown",
        blind: echo?.blind_spot ?? null,
        expected: echo?.expected_reports ?? null,
        received: echo?.received_reports ?? null,
        timeliness: echo?.timeliness ?? null,
        history: (hist ?? [])
          .map((v) => ({
            date: v.date,
            cases: v.reported_cases,
            coverage: v.reporting_completeness,
          }))
          .sort((a, b) => a.date.localeCompare(b.date)),
        points: forecast?.points ?? [],
        version: forecast?.model_version ?? null,
        demands: resources?.forecasts ?? [],
        beds: resources?.observed.staffed_beds ?? null,
        occupied: resources?.observed.occupied_beds ?? null,
        evidence: risk?.evidence ?? [],
        model: risk?.model_version,
      });
    }
  }
  await Promise.all(Array.from({ length: 2 }, worker));
  return {
    run: id,
    pin,
    asOf,
    date: dateIST(asOf),
    mode: run.data_mode,
    rows: rows.sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1)),
    alerts: (alerts ?? []).filter((a) => a.candidate),
    clusters: clusters ?? [],
    cases: cases ?? [],
    facilities,
    issues,
    sources: quality?.sources ?? [],
    engines: Object.fromEntries(
      Object.entries(quality?.model_statuses ?? {}).map(([k, v]) => [
        k,
        typeof v === "string" ? v : v.status,
      ]),
    ),
    flags: quality?.quality_flags ?? overview.meta.quality_flags ?? [],
  };
}
