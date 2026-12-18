// Production-bundle Playwright exercise with an in-process contract-faithful HTTP backend.
// Express and MongoDB are not running locally; this verifies the compiled VITE_DATA_MODE=backend bundle,
// SPA nested-route fallback, HttpOnly cookies, CSRF/Origin/Idempotency-Key headers, and Acceptance Steps 1-7.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const distDir = resolve("dist");
const outDir = resolve("../screens");
await mkdir(outDir, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

const HEADERS = {
  hospital:
    "report_id,revision,facility_id,period_start,period_end,submitted_at,is_nil,fever_visits,suspected_dengue_visits,admissions,discharges,outpatient_visits,emergency_visits,dengue_admissions,referrals,deaths",
  resources:
    "report_id,revision,facility_id,period_start,period_end,submitted_at,is_nil,staffed_beds,occupied_beds,dengue_occupied_beds,stock_units,physical_beds,operational_beds,available_staff,diagnostic_kits",
  lab: "report_id,revision,facility_id,period_start,period_end,submitted_at,is_nil,test_order_id,confirmation_event_id,valid_tests,positive_tests,test_type,ns1_tests,igm_tests,elisa_tests,rt_pcr_tests,tests_ordered,tests_completed,negative_tests,pending_tests,invalid_tests,inconclusive_tests",
};

const USERS = {
  "hospital_reporter@demo.invalid": {
    user_id: "demo_hospital_reporter",
    email: "hospital_reporter@demo.invalid",
    role: "hospital_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-F01"],
  },
  "laboratory_reporter@demo.invalid": {
    user_id: "demo_laboratory_reporter",
    email: "laboratory_reporter@demo.invalid",
    role: "laboratory_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-L01"],
  },
  "state_admin@demo.invalid": {
    user_id: "demo_state_admin",
    email: "state_admin@demo.invalid",
    role: "state_admin",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  },
  "district_officer@demo.invalid": {
    user_id: "demo_district_officer",
    email: "district_officer@demo.invalid",
    role: "district_officer",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  },
  "analyst@demo.invalid": {
    user_id: "demo_analyst",
    email: "analyst@demo.invalid",
    role: "analyst",
    district_ids: ["DEMO-D01", "DEMO-D02"],
    facility_ids: [],
  },
};

const FACILITIES = [
  {
    facility_id: "DEMO-F01",
    district_id: "DEMO-D01",
    name: "Demo hospital 1",
    facility_type: "hospital",
    location: null,
    synthetic: true,
    capabilities: ["hospital", "lab", "resources"],
  },
  {
    facility_id: "DEMO-L01",
    district_id: "DEMO-D01",
    name: "Demo laboratory 1",
    facility_type: "laboratory",
    location: null,
    synthetic: true,
    capabilities: ["lab"],
  },
];

const schedulesBase = [];
for (const d of ["2023-09-17", "2023-09-18", "2023-09-19", "2023-09-20", "2023-09-21"]) {
  for (const ch of ["hospital", "resources", "lab"]) {
    const fac = ch === "lab" ? "DEMO-L01" : "DEMO-F01";
    schedulesBase.push({
      report_id: `${fac}_${ch}_${d}`,
      facility_id: fac,
      district_id: "DEMO-D01",
      channel: ch,
      period_start: d,
      period_end: d,
      due_at: `${d}T17:00:00Z`,
    });
  }
}

const state = {
  portalPin: "inf_portal_initial",
  portalDate: "2023-09-17",
  portalAsOf: "2023-09-17T18:29:59Z",
  portalVersion: 1,
  clock: "2023-09-18T16:00:00Z",
  jobs: new Map(),
  accepted: [],
  rejected: [],
  batches: new Map(),
  investigations: [],
  accounts: [
    { ...USERS["hospital_reporter@demo.invalid"], active: true, version: 1 },
    { ...USERS["laboratory_reporter@demo.invalid"], active: true, version: 1 },
  ],
  sessions: new Map(),
  idempotencyKeys: new Set(),
  violations: [],
  analyticsCallsByReporter: [],
  investigationsCallsByAnalyst: [],
};

function parseCookies(req) {
  const raw = req.headers.cookie || "";
  return Object.fromEntries(
    raw
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const idx = s.indexOf("=");
        return [s.slice(0, idx), decodeURIComponent(s.slice(idx + 1))];
      }),
  );
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function metaFor(extra = {}) {
  return {
    request_id: "req_" + Math.random().toString(36).slice(2, 10),
    status: "ok",
    quality_flags: ["ILLUSTRATIVE_MOCK_DATA"],
    data_mode: "mock",
    ...extra,
  };
}

function buildSchedulesFor(user, q) {
  const today = state.clock.slice(0, 10);
  const isReporter =
    user.role === "hospital_reporter" || user.role === "laboratory_reporter";
  let rows = schedulesBase
    .filter((s) => {
      if (!isReporter) return true;
      if (!user.facility_ids.includes(s.facility_id)) return false;
      if (user.role === "laboratory_reporter") return s.channel === "lab";
      return true;
    })
    .map((s) => {
      const ev = state.accepted
        .filter((e) => e.report_id === s.report_id)
        .sort((a, b) => b.revision - a.revision)[0];
      let status;
      if (ev?.is_nil) status = "nil";
      else if (ev?.partial) status = "partial";
      else if (ev) status = "completed";
      else if (s.due_at < state.clock) status = "overdue";
      else if (s.period_end <= today) status = "due";
      else status = "upcoming";
      return {
        ...s,
        clock: state.clock,
        status,
        latest_revision: ev?.revision ?? 0,
        next_revision: (ev?.revision ?? 0) + 1,
        missing: !ev,
        late: ev ? ev.late : false,
        can_submit: isReporter && s.period_end <= today,
      };
    });
  if (q.facility_id) rows = rows.filter((r) => r.facility_id === q.facility_id);
  if (q.district_id) rows = rows.filter((r) => r.district_id === q.district_id);
  if (q.channel) rows = rows.filter((r) => r.channel === q.channel);
  if (q.report_id) rows = rows.filter((r) => r.report_id === q.report_id);
  if (q.status) rows = rows.filter((r) => r.status === q.status);
  if (q.from) rows = rows.filter((r) => r.period_end >= q.from);
  if (q.to) rows = rows.filter((r) => r.period_end <= q.to);
  const page = Number(q.page || 1);
  const limit = Number(q.limit || 50);
  return {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: metaFor({
      simulation_run_id: "run_portal",
      page,
      limit,
      total: rows.length,
    }),
  };
}

function acceptEvent(channel, body, source = "manual", batch_id = null) {
  const sched = schedulesBase.find((s) => s.report_id === body.report_id);
  const p = body.payload;
  const warnings = [];
  if (p.staffed_beds != null && p.occupied_beds > p.staffed_beds) {
    warnings.push("OCCUPANCY_EXCEEDS_STAFFED");
  }
  const late = state.clock > sched.due_at;
  if (late) warnings.push("LATE");
  let positivity = null;
  if (channel === "lab") {
    const denom =
      p.negative_tests != null && p.positive_tests != null
        ? p.positive_tests + p.negative_tests
        : p.valid_tests;
    if (denom && p.positive_tests != null) positivity = p.positive_tests / denom;
  }
  const receipt = {
    report_id: body.report_id,
    facility_id: body.facility_id,
    district_id: "DEMO-D01",
    channel,
    period_start: body.period_start,
    period_end: body.period_end,
    revision: body.revision,
    acceptance_status: "accepted",
    submitted_at: state.clock,
    received_at: state.clock,
    accepted_at: state.clock,
    warnings,
    is_nil: body.is_nil,
    late,
    partial: false,
    positivity,
    source,
    batch_id,
    payload: p,
  };
  state.accepted.unshift(receipt);
  return receipt;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:5195");
  if (url.pathname.startsWith("/api/")) {
    const path = url.pathname.slice(5).replace(/\/+$/, "");
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    const cookies = parseCookies(req);
    const sid = cookies.access;
    const session = sid ? state.sessions.get(sid) : undefined;

    if (req.method === "POST" && path !== "auth/login") {
      if (req.headers.origin !== "http://localhost:5195") {
        state.violations.push("missing/invalid origin on " + path);
        return json(res, 403, { error: { code: "FORBIDDEN", message: "Origin required", details: [] }, meta: metaFor() });
      }
      if (!session || req.headers["x-csrf-token"] !== session.csrf) {
        state.violations.push("invalid csrf on " + path);
        return json(res, 403, { error: { code: "FORBIDDEN", message: "Invalid CSRF", details: [] }, meta: metaFor() });
      }
      if (!path.startsWith("auth/")) {
        const key = req.headers["idempotency-key"];
        if (!key || state.idempotencyKeys.has(key)) {
          state.violations.push("bad idempotency key on " + path);
          return json(res, 400, { error: { code: "BAD_REQUEST", message: "Bad key", details: [] }, meta: metaFor() });
        }
        state.idempotencyKeys.add(key);
      }
    }

    if (path === "auth/login") {
      const account = USERS[body.email];
      if (!account) {
        return json(res, 401, { error: { code: "UNAUTHENTICATED", message: "Invalid credentials", details: [] }, meta: metaFor() });
      }
      const newSid = "sess_" + Math.random().toString(36).slice(2);
      const csrf = "csrf_" + Math.random().toString(36).slice(2);
      state.sessions.set(newSid, { user: account, csrf });
      return json(
        res,
        200,
        { data: { ...account, csrf_token: csrf }, meta: metaFor() },
        { "Set-Cookie": `access=${newSid}; HttpOnly; SameSite=Lax; Path=/` },
      );
    }
    if (path === "auth/logout") {
      if (sid) state.sessions.delete(sid);
      return json(
        res,
        200,
        { data: { status: "ok" }, meta: metaFor() },
        { "Set-Cookie": "access=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" },
      );
    }
    if (!session) {
      return json(res, 401, { error: { code: "UNAUTHENTICATED", message: "Sign in required", details: [] }, meta: metaFor() });
    }
    const { user, csrf } = session;
    if (path === "auth/me") {
      return json(res, 200, { data: { ...user, csrf_token: csrf }, meta: metaFor() });
    }

    const isReporter =
      user.role === "hospital_reporter" || user.role === "laboratory_reporter";
    if (
      isReporter &&
      ["overview", "dashboard", "alerts", "clusters", "investigations", "data-quality"].includes(path)
    ) {
      state.analyticsCallsByReporter.push(path);
      return json(res, 403, { error: { code: "FORBIDDEN", message: "Role not allowed", details: [] }, meta: metaFor() });
    }
    if (user.role === "analyst" && path.startsWith("investigations")) {
      state.investigationsCallsByAnalyst.push(path);
      return json(res, 403, { error: { code: "FORBIDDEN", message: "Role not allowed", details: [] }, meta: metaFor() });
    }

    if (path === "simulation-runs") {
      return json(res, 200, {
        data: [
          {
            simulation_run_id: "run_portal",
            data_mode: "mock",
            start_date: "2023-09-17",
            end_date: "2023-09-21",
            current_as_of_timestamp: state.portalAsOf,
            current_inference_run_id: state.portalPin,
            state_version: state.portalVersion,
          },
        ],
        meta: metaFor(),
      });
    }

    if (path === "facilities") {
      const dist = url.searchParams.get("district_id");
      let rows = FACILITIES.filter((f) => !dist || f.district_id === dist);
      if (isReporter) rows = rows.filter((f) => user.facility_ids.includes(f.facility_id));
      return json(res, 200, {
        data: rows,
        meta: metaFor({
          simulation_run_id: "run_portal",
          inference_run_id: state.portalPin,
          page: 1,
          limit: 200,
          total: rows.length,
        }),
      });
    }

    if (path === "reports/template") {
      const ch = url.searchParams.get("channel");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${ch}.csv"`,
      });
      return res.end(HEADERS[ch] + "\r\n");
    }

    if (path === "reports/schedules") {
      const q = Object.fromEntries(url.searchParams.entries());
      return json(res, 200, buildSchedulesFor(user, q));
    }

    if (path === "reports/history") {
      const q = Object.fromEntries(url.searchParams.entries());
      const outcome = q.outcome || "accepted";
      let rows = outcome === "rejected" ? state.rejected : state.accepted;
      if (isReporter) rows = rows.filter((r) => user.facility_ids.includes(r.facility_id));
      if (q.facility_id) rows = rows.filter((r) => r.facility_id === q.facility_id);
      if (q.channel) rows = rows.filter((r) => r.channel === q.channel);
      if (q.report_id) rows = rows.filter((r) => r.report_id === q.report_id);
      return json(res, 200, {
        data: rows,
        meta: metaFor({ simulation_run_id: "run_portal", page: 1, limit: 50, total: rows.length }),
      });
    }

    if (path === "reports/hospital" || path === "reports/resources" || path === "reports/lab") {
      const ch = path.split("/")[1];
      const receipt = acceptEvent(ch, body, "manual", null);
      return json(res, 200, { data: receipt, meta: metaFor({ simulation_run_id: "run_portal" }) });
    }

    if (path === "reports/import/preview") {
      const batch_id = "batch_" + Math.random().toString(36).slice(2, 8);
      const lines = body.csv.trim().split(/\r?\n/);
      const cols = lines[1].split(",");
      const report_id = cols[0];
      const facility_id = cols[2];
      const payload = {
        staffed_beds: Number(cols[7]),
        occupied_beds: Number(cols[8]),
        dengue_occupied_beds: Number(cols[9]),
        stock_units: Number(cols[10]),
        physical_beds: Number(cols[11]),
        operational_beds: Number(cols[12]),
        available_staff: Number(cols[13]),
        diagnostic_kits: Number(cols[14]),
      };
      const warnings = payload.occupied_beds > payload.staffed_beds ? ["OCCUPANCY_EXCEEDS_STAFFED"] : [];
      state.batches.set(batch_id, {
        channel: body.channel,
        row: {
          report_id,
          facility_id,
          period_start: cols[3],
          period_end: cols[4],
          revision: Number(cols[1]),
          is_nil: cols[6] === "true",
          payload,
        },
      });
      return json(res, 200, {
        data: {
          batch_id,
          status: "ready",
          expires_at: new Date(Date.now() + 900000).toISOString(),
          total_rows: 1,
          valid_rows: 1,
          invalid_rows: 0,
          duplicate_rows: 0,
          accepted_rows: 0,
          rejected_rows: 0,
          rows: [{ row: 2, status: "valid", report_id, errors: [], warnings }],
        },
        meta: metaFor({ simulation_run_id: "run_portal" }),
      });
    }

    if (path === "reports/import/confirm") {
      const batch = state.batches.get(body.batch_id);
      const receipt = acceptEvent(batch.channel, batch.row, "csv", body.batch_id);
      state.batches.delete(body.batch_id);
      return json(res, 200, {
        data: {
          batch_id: body.batch_id,
          status: "confirmed",
          total_rows: 1,
          valid_rows: 1,
          invalid_rows: 0,
          duplicate_rows: 0,
          accepted_rows: 1,
          rejected_rows: 0,
          reports: [receipt],
        },
        meta: metaFor({ simulation_run_id: "run_portal" }),
      });
    }

    if (path === "reporting/accounts") {
      return json(res, 200, {
        data: state.accounts,
        meta: metaFor({ simulation_run_id: "run_portal", page: 1, limit: 50, total: state.accounts.length }),
      });
    }

    if (path === "replay/day") {
      const job_id = "job_portal_2";
      const inference_run_id = "inf_portal_2023_09_18";
      state.jobs.set(job_id, { job_id, inference_run_id, status: "partial", error_summary: null });
      state.portalPin = inference_run_id;
      state.portalDate = body.target_date;
      state.portalAsOf = "2023-09-18T18:29:59Z";
      state.portalVersion++;
      return json(res, 202, {
        data: { job_id, inference_run_id, status: "queued" },
        meta: metaFor({ simulation_run_id: "run_portal" }),
      });
    }

    if (path.startsWith("jobs/")) {
      const job = state.jobs.get(path.slice(5));
      return json(res, 200, { data: job, meta: metaFor({ simulation_run_id: "run_portal" }) });
    }

    const pin = url.searchParams.get("inference_run_id") || state.portalPin;
    const isInitial = pin === "inf_portal_initial";
    const snapMeta = metaFor({
      simulation_run_id: "run_portal",
      inference_run_id: pin,
      as_of_timestamp: isInitial ? "2023-09-17T18:29:59Z" : "2023-09-18T18:29:59Z",
      status: "partial",
      quality_flags: ["ILLUSTRATIVE_MOCK_DATA", "EPISODE_LINKAGE_PENDING", "INFERENCE_PENDING"],
    });

    if (path === "overview") {
      return json(res, 200, {
        data: {
          summary: {
            reported_cases: null,
            active_candidate_alerts: null,
            blind_spot_districts: null,
            high_priority_districts: null,
          },
          districts: [
            {
              district_id: "DEMO-D01",
              name: "Demo district A",
              reported_cases: null,
              risk_index: null,
              reliability: isInitial ? 0 : 1,
              investigation_priority: null,
              alert_level: null,
            },
          ],
        },
        meta: snapMeta,
      });
    }

    if (path === "dashboard") {
      return json(res, 200, {
        data: {
          model_statuses: {
            echo: { status: "partial", reason: "REPORTING_METRICS_ONLY" },
            pulse: { status: "unavailable", reason: "INFERENCE_PENDING" },
            nexus: { status: "unavailable", reason: "INFERENCE_PENDING" },
            horizon: { status: "unavailable", reason: "INFERENCE_PENDING" },
            prism: { status: "unavailable", reason: "INFERENCE_PENDING" },
            shield: { status: "unavailable", reason: "INFERENCE_PENDING" },
          },
          districts: [
            {
              district_id: "DEMO-D01",
              partial: true,
              surveillance: isInitial
                ? []
                : [
                    {
                      date: "2023-09-18",
                      reported_cases: null,
                      fever_cases: 145,
                      suspected_dengue_visits: 46,
                      dengue_admissions: 8,
                      valid_tests: 30,
                      positive_tests: 9,
                      positivity: 0.3,
                      reporting_completeness: 1,
                    },
                  ],
              reporting: {
                expected_reports: isInitial ? 0 : 3,
                received_reports: isInitial ? 0 : 3,
                completeness: isInitial ? null : 1,
                timeliness: isInitial ? null : 1,
                blind_spot: null,
                affected_facility_ids: [],
                history: isInitial ? [] : [{ date: "2023-09-18", completeness: 1 }],
              },
              forecast: {
                district_id: "DEMO-D01",
                target_definition: null,
                model_version: null,
                points: [],
              },
              resources: {
                district_id: "DEMO-D01",
                observed: isInitial
                  ? { staffed_beds: null, occupied_beds: null }
                  : { staffed_beds: 90, occupied_beds: 95 },
                forecasts: [],
              },
              risk: {
                district_id: "DEMO-D01",
                risk_index: null,
                reliability: isInitial ? null : 1,
                investigation_priority: null,
                model_version: null,
                evidence: [],
              },
            },
          ],
        },
        meta: { ...snapMeta, page: 1, limit: 36, total: 1 },
      });
    }

    if (path === "alerts" || path === "clusters") {
      return json(res, 200, { data: [], meta: { ...snapMeta, status: "unavailable" } });
    }
    if (path === "data-quality") {
      return json(res, 200, {
        data: {
          sources: [{ source_name: "Fictional reporting schedules", version: "portal-v1", limitations: ["Reporting metrics only"] }],
          quality_flags: snapMeta.quality_flags,
          coverage: { districts: 1, observed: isInitial ? 0 : 1 },
          model_statuses: {
            echo: { status: "partial", reason: "REPORTING_METRICS_ONLY" },
            pulse: { status: "unavailable", reason: "INFERENCE_PENDING" },
            nexus: { status: "unavailable", reason: "INFERENCE_PENDING" },
            horizon: { status: "unavailable", reason: "INFERENCE_PENDING" },
            prism: { status: "unavailable", reason: "INFERENCE_PENDING" },
            shield: { status: "unavailable", reason: "INFERENCE_PENDING" },
          },
        },
        meta: snapMeta,
      });
    }
    if (path === "investigations") {
      return json(res, 200, { data: state.investigations, meta: { ...snapMeta, page: 1, limit: 50, total: state.investigations.length } });
    }
    if (path.startsWith("investigations/")) {
      const id = path.split("/")[1];
      const inv = state.investigations.find((x) => x.investigation_id === id);
      return json(res, inv ? 200 : 404, { data: inv, meta: snapMeta });
    }
    if (path === "investigation/plan") {
      const created = {
        investigation_id: "inv_portal_1",
        district_id: body.district_id,
        assigned_user_id: body.assigned_user_id,
        alert_id: body.alert_id,
        notes: body.notes,
        status: "open",
        version: 1,
        evidence_refs: [],
        reviews: [],
      };
      state.investigations.unshift(created);
      return json(res, 200, { data: created, meta: snapMeta });
    }
    if (path === "reviews") {
      const inv = state.investigations.find((x) => x.investigation_id === body.target_id);
      inv.version++;
      inv.status = "investigating";
      inv.reviews.push({
        review_id: "rev_1",
        reviewer_id: user.user_id,
        decision: body.decision,
        reason: body.reason,
        target_version: body.expected_version,
        reviewed_at: "2023-09-18T16:10:00Z",
      });
      return json(res, 200, {
        data: { review_id: "rev_1", target_id: inv.investigation_id, status: inv.status, version: inv.version },
        meta: snapMeta,
      });
    }
    if (path === "bridge/allocations/progress") {
      return json(res, 200, { data: null, meta: snapMeta });
    }
    if (path === "bridge/audit") {
      return json(res, 200, { data: [], meta: { ...snapMeta, page: 1, limit: 20, total: 0 } });
    }
    return json(res, 404, { error: { code: "NOT_FOUND", message: "Unknown route", details: [] }, meta: metaFor() });
  }

  // Static SPA serving with try_files fallback to index.html (mimics frontend.conf)
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  let target = join(distDir, rel);
  try {
    const info = await stat(target);
    if (!info.isFile()) target = join(distDir, "index.html");
  } catch {
    target = join(distDir, "index.html");
  }
  const content = await readFile(target);
  res.writeHead(200, {
    "Content-Type": MIME[extname(target)] || "application/octet-stream",
  });
  res.end(content);
});

await new Promise((r) => server.listen(5195, "localhost", r));
const browser = await chromium.launch({
  executablePath: process.env.EPIWATCH_CHROMIUM_PATH || undefined,
  args: ["--enable-unsafe-swiftshader"],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("dialog", (d) => d.accept());

  async function signIn(email) {
    await page.getByLabel("Officer email").fill(email);
    await page.getByLabel("Password", {exact:true}).fill("fixture-demo-password-12");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }

  // Step 1: hospital_reporter submits daily clinical counts
  await page.goto("http://localhost:5195/");
  await signIn("hospital_reporter@demo.invalid");
  await page.getByRole("heading", { name: "Hospital Reporting Portal" }).waitFor();
  assert.ok(page.url().includes("/portal"));

  await page
    .locator("tr", { hasText: "DEMO-F01_hospital_2023-09-18" })
    .getByRole("button", { name: "Submit" })
    .click();
  await page.getByLabel(/^Fever visits/i).fill("145");
  await page.getByLabel(/^Suspected dengue visits/i).fill("46");
  await page.getByLabel(/^All admissions/i).fill("15");
  await page.getByLabel(/^Discharges/i).fill("9");
  await page.getByLabel(/^Outpatient visits/i).fill("330");
  await page.getByLabel(/^Emergency visits/i).fill("22");
  await page.getByLabel(/^Dengue admissions/i).fill("8");
  await page.getByLabel(/^Referrals/i).fill("2");
  assert.equal(await page.getByLabel(/^Deaths/i).count(), 0);
  await page.getByRole("button", { name: "Submit report" }).click();
  await page.getByText(/Accepted · DEMO-F01_hospital_2023-09-18/).waitFor();
  await page.screenshot({ path: join(outDir, "Portal-Hospital.png") });

  // Step 2: Nested URL reload at /portal/csv + Preview (0 writes) + Confirm with OCCUPANCY_EXCEEDS_STAFFED
  await page.getByRole("link", { name: "CSV Upload" }).click();
  await page.waitForURL("**/portal/csv");
  await page.reload();
  await page.getByLabel("CSV channel").selectOption("resources");
  await page.getByLabel("CSV filename").fill("resources.csv");
  await page
    .getByLabel("CSV content")
    .fill(
      `${HEADERS.resources}\nDEMO-F01_resources_2023-09-18,1,DEMO-F01,2023-09-18,2023-09-18,2023-09-18T16:00:00Z,false,90,95,12,120,120,100,18,60`,
    );
  await page.getByRole("button", { name: /Preview CSV/i }).click();
  await page.getByText(/OCCUPANCY_EXCEEDS_STAFFED/).waitFor();
  assert.equal(state.accepted.length, 1); // zero writes on preview
  await page.getByRole("button", { name: /Confirm & submit/i }).click();
  await page.getByText(/Batch confirmed:/).waitFor();
  assert.equal(state.accepted.length, 2);

  // Mobile viewport check on portal
  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForTimeout(250);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
  );
  assert.equal(mobileOverflow, false);
  await page.screenshot({ path: join(outDir, "Portal-Mobile-360.png") });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Sign out + Browser Back check
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  // Step 3: laboratory_reporter submits diagnostic report & checks 30% positivity
  await signIn("laboratory_reporter@demo.invalid");
  await page.getByRole("heading", { name: "Laboratory Reporting Portal" }).waitFor();
  await page
    .locator("tr", { hasText: "DEMO-L01_lab_2023-09-18" })
    .getByRole("button", { name: "Submit" })
    .click();
  await page.getByLabel(/^Test order reference/i).fill("ORD-01");
  await page.getByLabel(/^Confirmation event reference/i).fill("EVT-01");
  await page.getByLabel(/^Test type/i).selectOption("mixed");
  await page.getByLabel(/^Tests ordered/i).fill("36");
  await page.getByLabel(/^Tests completed/i).fill("32");
  await page.getByLabel(/^Pending tests/i).fill("4");
  await page.getByLabel(/^Valid tests/i).fill("30");
  await page.getByLabel(/^Positive tests/i).fill("9");
  await page.getByLabel(/^Negative tests/i).fill("21");
  await page.getByLabel(/^Invalid tests/i).fill("1");
  await page.getByLabel(/^Inconclusive tests/i).fill("1");
  await page.getByText(/30% \(9 positive \/ 30 valid\)/).waitFor();
  await page.getByRole("button", { name: "Submit report" }).click();
  await page.getByText(/30% \(positive tests \/ valid tests/).waitFor();
  await page.screenshot({ path: join(outDir, "Portal-Lab.png") });
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  // Step 4: state_admin inspects accounts & triggers Next day replay on run_portal
  await signIn("state_admin@demo.invalid");
  await page.getByRole("heading", { name: "District intelligence" }).waitFor();
  await page.locator(".navigation").getByText("Reporter Accounts").click();
  await page.getByRole("heading", { name: "Reporter Accounts & Assignments" }).waitFor();
  await page.locator(".navigation").getByText("Command Centre").click();
  await page.getByRole("button", { name: "Next day" }).click();
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-18",
  );
  await page.getByText("3/3").waitFor();
  await page.getByText("145").waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  // Step 5 & 6: district_officer verifies 3/3, 145, 9/30 (30%), creates standalone investigation & reloads
  await signIn("district_officer@demo.invalid");
  await page.getByText("3/3").waitFor();
  await page.getByText("145").waitFor();
  await page.getByText("9/30").waitFor();
  await page.getByText(/30% positivity/).waitFor();
  await page.locator(".navigation").getByText("Reporting Monitor").click();
  await page.getByRole("heading", { name: "Reporting Monitor" }).waitFor();
  await page.screenshot({ path: join(outDir, "Monitoring.png") });
  await page
    .getByLabel("Investigation notes")
    .fill("Review 145 fever visits and 9/30 positive tests; confirmed cases unknown.");
  await page.getByRole("button", { name: "Create standalone investigation" }).click();
  await page.getByText(/Created inv_portal_1/).waitFor();
  await page.getByRole("link", { name: /Open & review in Bridge/i }).click();
  await page.getByRole("heading", { name: "Investigations & response" }).waitFor();
  await page.getByLabel("Review reason").fill("Verify reporting completeness with both sites.");
  await page.getByRole("button", { name: "investigate", exact: true }).click();
  await page.getByText("Verify reporting completeness with both sites.").waitFor();
  await page.reload();
  await page.getByText("Verify reporting completeness with both sites.").waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  // Step 7: analyst verifies scoped read-only analytics and blocked routes
  await page.goto("http://localhost:5195/");
  await signIn("analyst@demo.invalid");
  await page.getByText("3/3").waitFor();
  assert.equal(await page.locator(".navigation").getByText("Bridge").count(), 0);
  assert.equal(await page.locator(".navigation").getByText("Shield").count(), 0);
  assert.equal(await page.locator(".navigation").getByText("Reporting Monitor").count(), 0);
  await page.goto("http://localhost:5195/bridge");
  await page.getByRole("heading", { name: "Access denied" }).waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(state.violations, []);
  assert.deepEqual(state.analyticsCallsByReporter, []);
  assert.deepEqual(state.investigationsCallsByAnalyst, []);

  console.log(
    "Production SPA backend-mode Acceptance Steps 1-7 passed: reporters isolated, CSV 0-write preview + confirm, 30% positivity, replay pointer, 3/3 & 145 & 9/30 verified, human investigation persisted across reload, analyst blocked, 360px overflow 0.",
  );
} catch (err) {
  console.error("FAILURE URL:", page.url());
  console.error("FAILURE BODY:", await page.locator("body").innerText().catch(() => ""));
  throw err;
} finally {
  await browser.close();
  server.close();
}
