import {
  shift,
  type Facility,
  type ImportConfirm,
  type ImportPreview,
  type ImportPreviewRow,
  type RejectedAttempt,
  type ReportChannel,
  type ReportPayload,
  type ReportReceipt,
  type ReporterAccount,
  type Role,
  type Run,
  type Schedule,
  type ScheduleStatus,
  type User,
} from "../model";
import { TEMPLATE_HEADERS, validateCsvClientInput } from "../lib/csv";
import { buildAndValidatePayload, type FormDraft } from "../lib/portalValidation";
import { channelsForRoleAndFacility } from "../permissions";
import { ApiClientError, type EnvelopeMeta } from "./api";

export const MOCK_ACCOUNTS: Record<Role, User> = {
  state_admin: {
    user_id: "demo",
    email: "officer@demo.local",
    role: "state_admin",
    district_ids: [],
    facility_ids: [],
  },
  district_officer: {
    user_id: "demo_district_officer",
    email: "district_officer@demo.invalid",
    role: "district_officer",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  },
  analyst: {
    user_id: "demo_analyst",
    email: "analyst@demo.invalid",
    role: "analyst",
    district_ids: ["DEMO-D01", "DEMO-D02"],
    facility_ids: [],
  },
  hospital_reporter: {
    user_id: "demo_hospital_reporter",
    email: "hospital_reporter@demo.invalid",
    role: "hospital_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-F01"],
  },
  laboratory_reporter: {
    user_id: "demo_laboratory_reporter",
    email: "laboratory_reporter@demo.invalid",
    role: "laboratory_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-L01"],
  },
};

export const MOCK_PORTAL_RUN: Run = {
  simulation_run_id: "run_portal",
  start_date: "2023-09-17",
  end_date: "2023-09-21",
  state_version: 1,
  current_as_of_timestamp: "2023-09-17T18:29:59Z",
  current_inference_run_id: "inf_portal_initial",
  data_mode: "mock",
  interactive: true,
};

export const MOCK_PORTAL_FACILITIES: Facility[] = [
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

type StoredBatch = {
  preview: ImportPreview;
  channel: ReportChannel;
  actor_id: string;
  reports: {
    report_id: string;
    facility_id: string;
    channel: ReportChannel;
    period_start: string;
    period_end: string;
    revision: number;
    submitted_at: string;
    is_nil: boolean;
    payload: ReportPayload;
  }[];
};

function createInitialSchedules(): Omit<
  Schedule,
  "status" | "latest_revision" | "next_revision" | "missing" | "late" | "can_submit"
>[] {
  const rows: Omit<
    Schedule,
    "status" | "latest_revision" | "next_revision" | "missing" | "late" | "can_submit"
  >[] = [];
  for (let d = "2023-09-17"; d <= "2023-09-21"; d = shift(d, 1)) {
    for (const channel of ["hospital", "resources", "lab"] as const) {
      const facility_id = channel === "lab" ? "DEMO-L01" : "DEMO-F01";
      rows.push({
        report_id: `${facility_id}_${channel}_${d}`,
        facility_id,
        district_id: "DEMO-D01",
        channel,
        period_start: d,
        period_end: d,
        due_at: `${d}T17:00:00Z`,
        clock: "2023-09-18T16:00:00Z",
      });
    }
  }
  return rows;
}

class MockPortalState {
  schedules = createInitialSchedules();
  accepted: ReportReceipt[] = [];
  rejected: RejectedAttempt[] = [];
  batches = new Map<string, StoredBatch>();
  accounts: ReporterAccount[] = [
    {
      user_id: "demo_hospital_reporter",
      email: "hospital_reporter@demo.invalid",
      role: "hospital_reporter",
      facility_ids: ["DEMO-F01"],
      district_ids: ["DEMO-D01"],
      active: true,
      version: 1,
    },
    {
      user_id: "demo_laboratory_reporter",
      email: "laboratory_reporter@demo.invalid",
      role: "laboratory_reporter",
      facility_ids: ["DEMO-L01"],
      district_ids: ["DEMO-D01"],
      active: true,
      version: 1,
    },
  ];
  clock = "2023-09-18T16:00:00Z";

  reset() {
    this.schedules = createInitialSchedules();
    this.accepted = [];
    this.rejected = [];
    this.batches.clear();
  }

  getFacilities(user: User, districtId?: string): Facility[] {
    let list = MOCK_PORTAL_FACILITIES.filter(
      (f) => !districtId || f.district_id === districtId,
    );
    if (
      user.role === "hospital_reporter" ||
      user.role === "laboratory_reporter"
    ) {
      list = list.filter(
        (f) =>
          user.facility_ids.includes(f.facility_id) &&
          channelsForRoleAndFacility(user.role, f).length > 0,
      );
    }
    return list;
  }

  private computeSchedules(user: User): Schedule[] {
    const today = this.clock.slice(0, 10);
    const isReporter =
      user.role === "hospital_reporter" ||
      user.role === "laboratory_reporter";
    return this.schedules
      .filter((s) => {
        if (!isReporter) return true;
        if (!user.facility_ids.includes(s.facility_id)) return false;
        const fac = MOCK_PORTAL_FACILITIES.find(
          (f) => f.facility_id === s.facility_id,
        );
        return fac
          ? channelsForRoleAndFacility(user.role, fac).includes(s.channel)
          : false;
      })
      .map((s) => {
        const events = this.accepted
          .filter((e) => e.report_id === s.report_id)
          .sort((a, b) => b.revision - a.revision);
        const latest = events[0];
        let status: ScheduleStatus;
        if (latest?.is_nil) status = "nil";
        else if (latest?.partial) status = "partial";
        else if (latest) status = "completed";
        else if (s.due_at < this.clock) status = "overdue";
        else if (s.period_end <= today) status = "due";
        else status = "upcoming";
        return {
          ...s,
          clock: this.clock,
          status,
          latest_revision: latest?.revision ?? 0,
          next_revision: (latest?.revision ?? 0) + 1,
          missing: !latest,
          late: latest ? latest.late : false,
          can_submit: isReporter && s.period_end <= today,
        };
      });
  }

  listSchedules(
    user: User,
    filters: {
      simulation_run_id?: string;
      facility_id?: string;
      district_id?: string;
      channel?: ReportChannel;
      report_id?: string;
      from?: string;
      to?: string;
      status?: ScheduleStatus;
      page?: number;
      limit?: number;
    },
  ): { data: Schedule[]; meta: EnvelopeMeta } {
    let rows = this.computeSchedules(user);
    if (filters.district_id)
      rows = rows.filter((r) => r.district_id === filters.district_id);
    if (filters.facility_id)
      rows = rows.filter((r) => r.facility_id === filters.facility_id);
    if (filters.channel)
      rows = rows.filter((r) => r.channel === filters.channel);
    if (filters.report_id)
      rows = rows.filter((r) => r.report_id === filters.report_id);
    if (filters.from)
      rows = rows.filter((r) => r.period_end >= filters.from!);
    if (filters.to) rows = rows.filter((r) => r.period_end <= filters.to!);
    if (filters.status) rows = rows.filter((r) => r.status === filters.status);
    const total = rows.length;
    const limit = filters.limit ?? 50;
    const page = filters.page ?? 1;
    return {
      data: rows.slice((page - 1) * limit, page * limit),
      meta: { total, page, limit, status: "ok", simulation_run_id: "run_portal" },
    };
  }

  listHistory(
    user: User,
    filters: {
      simulation_run_id?: string;
      facility_id?: string;
      district_id?: string;
      channel?: ReportChannel;
      report_id?: string;
      from?: string;
      to?: string;
      outcome?: "accepted" | "rejected";
      page?: number;
      limit?: number;
    },
  ): { data: (ReportReceipt | RejectedAttempt)[]; meta: EnvelopeMeta } {
    const isReporter =
      user.role === "hospital_reporter" ||
      user.role === "laboratory_reporter";
    const outcome = filters.outcome ?? "accepted";
    let rows: (ReportReceipt | RejectedAttempt)[] =
      outcome === "rejected" ? [...this.rejected] : [...this.accepted];
    rows = rows.filter((r) => {
      if (isReporter) {
        if (!user.facility_ids.includes(r.facility_id)) return false;
        const fac = MOCK_PORTAL_FACILITIES.find(
          (f) => f.facility_id === r.facility_id,
        );
        if (
          !fac ||
          !channelsForRoleAndFacility(user.role, fac).includes(r.channel)
        )
          return false;
      }
      if (filters.district_id && r.district_id !== filters.district_id)
        return false;
      if (filters.facility_id && r.facility_id !== filters.facility_id)
        return false;
      if (filters.channel && r.channel !== filters.channel) return false;
      if (filters.report_id && r.report_id !== filters.report_id) return false;
      if (filters.from && r.period_end < filters.from) return false;
      if (filters.to && r.period_end > filters.to) return false;
      return true;
    });
    const total = rows.length;
    const limit = filters.limit ?? 50;
    const page = filters.page ?? 1;
    return {
      data: rows.slice((page - 1) * limit, page * limit),
      meta: { total, page, limit, status: "ok", simulation_run_id: "run_portal" },
    };
  }

  submitReport(
    user: User,
    channel: ReportChannel,
    body: {
      report_id: string;
      facility_id: string;
      revision: number;
      period_start: string;
      period_end: string;
      submitted_at: string;
      is_nil: boolean;
      payload: ReportPayload;
    },
    source: "manual" | "csv" = "manual",
    batch_id: string | null = null,
  ): ReportReceipt {
    const schedule = this.computeSchedules(user).find(
      (s) =>
        s.report_id === body.report_id &&
        s.facility_id === body.facility_id &&
        s.channel === channel,
    );
    if (!schedule || !schedule.can_submit) {
      this.rejected.unshift({
        report_id: body.report_id,
        facility_id: body.facility_id,
        district_id: "DEMO-D01",
        channel,
        period_start: body.period_start,
        period_end: body.period_end,
        acceptance_status: "rejected",
        revision: body.revision,
        recorded_at: new Date().toISOString(),
        reason: "Schedule outside active reporting window",
        request_id: "req_mock_" + crypto.randomUUID().slice(0, 8),
      });
      throw new ApiClientError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Schedule outside active reporting window",
        requestId: "req_mock_schedule",
      });
    }
    if (body.revision !== schedule.next_revision) {
      this.rejected.unshift({
        report_id: body.report_id,
        facility_id: body.facility_id,
        district_id: schedule.district_id,
        channel,
        period_start: body.period_start,
        period_end: body.period_end,
        acceptance_status: "rejected",
        revision: body.revision,
        recorded_at: new Date().toISOString(),
        reason: "Revision conflict",
        requestId: "req_mock_rev",
        request_id: "req_mock_" + crypto.randomUUID().slice(0, 8),
      } as RejectedAttempt);
      throw new ApiClientError({
        status: 409,
        code: "CONFLICT",
        message: "Revision conflict",
        requestId: "req_mock_conflict",
      });
    }
    const entries = Object.entries(body.payload).filter(
      ([k]) => !k.endsWith("_id") && k !== "test_type",
    );
    const partial = entries.some(([, v]) => v == null);
    const warnings: string[] = [];
    if (partial) warnings.push("INCOMPLETE_FIELDS");
    const rp = body.payload as unknown as Record<string, number | null>;
    if (
      rp.staffed_beds != null &&
      rp.occupied_beds != null &&
      rp.occupied_beds > rp.staffed_beds
    ) {
      warnings.push("OCCUPANCY_EXCEEDS_STAFFED");
    }
    const late = this.clock > schedule.due_at;
    if (late) warnings.push("LATE");
    let positivity: number | null = null;
    if (channel === "lab") {
      const lp = body.payload as Record<string, number | string | null>;
      const pos = typeof lp.positive_tests === "number" ? lp.positive_tests : null;
      const neg = typeof lp.negative_tests === "number" ? lp.negative_tests : null;
      const val = typeof lp.valid_tests === "number" ? lp.valid_tests : null;
      const denom = neg != null && pos != null ? pos + neg : val;
      if (denom && pos != null) positivity = pos / denom;
    }
    const receipt: ReportReceipt = {
      report_id: schedule.report_id,
      facility_id: schedule.facility_id,
      district_id: schedule.district_id,
      channel,
      period_start: schedule.period_start,
      period_end: schedule.period_end,
      revision: body.revision,
      acceptance_status: "accepted",
      submitted_at: this.clock,
      received_at: this.clock,
      accepted_at: this.clock,
      warnings,
      is_nil: body.is_nil,
      late,
      partial,
      positivity,
      source,
      batch_id,
      payload: body.payload,
    };
    this.accepted.unshift(receipt);
    return receipt;
  }

  previewCsv(
    user: User,
    body: {
      channel: ReportChannel;
      filename: string;
      csv: string;
    },
  ): ImportPreview {
    const fileErr = validateCsvClientInput(body);
    if (fileErr) {
      throw new ApiClientError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: fileErr,
        requestId: "req_mock_csv",
      });
    }
    const clean = body.csv.startsWith("\uFEFF") ? body.csv.slice(1) : body.csv;
    const lines = clean
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const headers = TEMPLATE_HEADERS[body.channel];
    const seen = new Set<string>();
    const rows: ImportPreviewRow[] = [];
    const prepared: StoredBatch["reports"] = [];
    const schedules = this.computeSchedules(user);

    for (let i = 1; i < lines.length; i++) {
      const values = lines[i].split(",").map((s) => s.trim());
      const rowObj = Object.fromEntries(headers.map((h, idx) => [h, values[idx] ?? ""]));
      const rowNum = i + 1;
      const report_id = rowObj.report_id;
      const facility_id = rowObj.facility_id;
      const revision = /^\d+$/.test(rowObj.revision) ? Number(rowObj.revision) : NaN;
      const is_nil =
        rowObj.is_nil === "true"
          ? true
          : rowObj.is_nil === "false"
            ? false
            : null;
      if (is_nil === null || !Number.isInteger(revision) || revision < 1) {
        rows.push({
          row: rowNum,
          status: "invalid",
          errors: ["Invalid revision or is_nil"],
          warnings: [],
          report_id: null,
        });
        continue;
      }
      if (seen.has(report_id)) {
        rows.push({
          row: rowNum,
          status: "duplicate",
          errors: ["Repeated report or diagnostic reference"],
          warnings: [],
          report_id: null,
        });
        continue;
      }
      seen.add(report_id);
      const sched = schedules.find(
        (s) =>
          s.report_id === report_id &&
          s.facility_id === facility_id &&
          s.channel === body.channel,
      );
      if (!sched || !sched.can_submit) {
        rows.push({
          row: rowNum,
          status: "invalid",
          errors: ["Facility or schedule outside scope or period"],
          warnings: [],
          report_id: null,
        });
        continue;
      }
      if (revision !== sched.next_revision) {
        rows.push({
          row: rowNum,
          status: "duplicate",
          errors: ["Revision conflict"],
          warnings: [],
          report_id: null,
        });
        continue;
      }
      const draft: FormDraft = {};
      for (const h of headers.slice(7)) draft[h] = rowObj[h] ?? "";
      const validated = buildAndValidatePayload({
        channel: body.channel,
        draft,
        isNil: is_nil,
      });
      if (!validated.payload || Object.keys(validated.errors).length > 0) {
        rows.push({
          row: rowNum,
          status: "invalid",
          errors: Object.entries(validated.errors).map(([k, v]) => `${k}: ${v}`),
          warnings: [],
          report_id: null,
        });
        continue;
      }
      const warnings = validated.warnings.map((w) => w.split(":")[0]);
      if (this.clock > sched.due_at) warnings.push("LATE");
      rows.push({
        row: rowNum,
        status: "valid",
        errors: [],
        warnings,
        report_id,
      });
      prepared.push({
        report_id,
        facility_id,
        channel: body.channel,
        period_start: rowObj.period_start,
        period_end: rowObj.period_end,
        revision,
        submitted_at: rowObj.submitted_at,
        is_nil,
        payload: validated.payload,
      });
    }
    const invalid_rows = rows.filter((r) => r.status !== "valid").length;
    const duplicate_rows = rows.filter((r) => r.status === "duplicate").length;
    const batch_id = "batch_mock_" + crypto.randomUUID().slice(0, 8);
    const preview: ImportPreview = {
      batch_id,
      status: invalid_rows > 0 ? "rejected" : "ready",
      expires_at: new Date(Date.now() + 900000).toISOString(),
      total_rows: rows.length,
      valid_rows: rows.length - invalid_rows,
      invalid_rows,
      duplicate_rows,
      accepted_rows: 0,
      rejected_rows: invalid_rows > 0 ? rows.length : 0,
      rows,
    };
    this.batches.set(batch_id, {
      preview,
      channel: body.channel,
      actor_id: user.user_id,
      reports: invalid_rows > 0 ? [] : prepared,
    });
    return preview;
  }

  confirmCsv(user: User, batch_id: string): ImportConfirm {
    const batch = this.batches.get(batch_id);
    if (!batch || batch.actor_id !== user.user_id) {
      throw new ApiClientError({
        status: 404,
        code: "NOT_FOUND",
        message: "Batch not found",
        requestId: "req_mock_batch",
      });
    }
    if (
      batch.preview.status !== "ready" ||
      Date.parse(batch.preview.expires_at) <= Date.now()
    ) {
      throw new ApiClientError({
        status: 409,
        code: "CONFLICT",
        message: "Batch rejected, expired or already confirmed",
        requestId: "req_mock_batch_conflict",
      });
    }
    const reports = batch.reports.map((r) =>
      this.submitReport(user, batch.channel, r, "csv", batch_id),
    );
    batch.preview.status = "rejected";
    return {
      batch_id,
      status: "confirmed",
      total_rows: batch.preview.total_rows,
      valid_rows: batch.preview.valid_rows,
      invalid_rows: batch.preview.invalid_rows,
      duplicate_rows: batch.preview.duplicate_rows,
      accepted_rows: reports.length,
      rejected_rows: 0,
      reports,
    };
  }

  saveAccount(body: {
    user_id?: string;
    email?: string;
    role?: "hospital_reporter" | "laboratory_reporter";
    expected_version?: number;
    active?: boolean;
    facility_ids: string[];
  }): ReporterAccount {
    const sites = MOCK_PORTAL_FACILITIES.filter((f) =>
      body.facility_ids.includes(f.facility_id),
    );
    if (sites.length !== body.facility_ids.length) {
      throw new ApiClientError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Incompatible facility assignment",
        requestId: "req_mock_acct",
      });
    }
    if (!body.user_id) {
      const role = body.role!;
      if (!sites.every((f) => channelsForRoleAndFacility(role, f).length > 0)) {
        throw new ApiClientError({
          status: 422,
          code: "VALIDATION_ERROR",
          message: "Incompatible facility assignment",
          requestId: "req_mock_acct_cap",
        });
      }
      const created: ReporterAccount = {
        user_id: "reporter_mock_" + (this.accounts.length + 1),
        email: (body.email ?? "").toLowerCase(),
        role,
        facility_ids: [...body.facility_ids],
        district_ids: [...new Set(sites.map((f) => f.district_id))],
        active: true,
        version: 1,
      };
      this.accounts.push(created);
      return created;
    }
    const idx = this.accounts.findIndex((a) => a.user_id === body.user_id);
    if (idx < 0) {
      throw new ApiClientError({
        status: 404,
        code: "NOT_FOUND",
        message: "Reporter not found",
        requestId: "req_mock_acct_404",
      });
    }
    const current = this.accounts[idx];
    if (current.version !== body.expected_version) {
      throw new ApiClientError({
        status: 409,
        code: "CONFLICT",
        message: "Account version changed",
        requestId: "req_mock_acct_409",
      });
    }
    if (
      !sites.every((f) => channelsForRoleAndFacility(current.role, f).length > 0)
    ) {
      throw new ApiClientError({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Incompatible facility assignment",
        requestId: "req_mock_acct_cap",
      });
    }
    const updated: ReporterAccount = {
      ...current,
      facility_ids: [...body.facility_ids],
      district_ids: [...new Set(sites.map((f) => f.district_id))],
      active: body.active ?? current.active,
      version: current.version + 1,
    };
    this.accounts[idx] = updated;
    return updated;
  }
}

export const mockPortal = new MockPortalState();
