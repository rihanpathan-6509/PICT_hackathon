import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from "lucide-react";
import { Badge, Empty, Metric, Panel } from "@/components/Common";
import {
  TEMPLATE_HEADERS,
  triggerTextDownload,
  validateCsvClientInput,
  validationCsv,
} from "@/lib/csv";
import {
  HOSPITAL_FIELDS,
  LAB_FIELDS,
  LAB_TEST_TYPES,
  RESOURCES_FIELDS,
  buildAndValidatePayload,
  computeLabPositivity,
  emptyDraft,
  nilDraft,
  payloadToDraft,
  type FieldErrors,
  type FormDraft,
} from "@/lib/portalValidation";
import {
  fmt,
  formatIST,
  pct,
  type Facility,
  type ImportConfirm,
  type ImportPreview,
  type RejectedAttempt,
  type ReportChannel,
  type ReportReceipt,
  type Schedule,
  type ScheduleStatus,
} from "@/model";
import { channelsForRoleAndFacility } from "@/permissions";
import {
  ApiClientError,
  confirmCsvImport,
  downloadReportTemplate,
  fetchAssignedFacilities,
  fetchHistory,
  fetchSchedules,
  previewCsvImport,
  submitReport,
} from "@/services/api";
import { mockPortal } from "@/services/mockPortal";
import { usePortalSpace } from "@/store/view";

const STATUS_TILES: readonly { status: ScheduleStatus; label: string }[] = [
  { status: "due", label: "Due" },
  { status: "overdue", label: "Overdue" },
  { status: "partial", label: "Partial" },
  { status: "completed", label: "Completed" },
  { status: "nil", label: "Verified NIL" },
  { status: "upcoming", label: "Upcoming" },
];

export default function Portal() {
  const { user, mock, runs, runIndex, selectRun } = usePortalSpace();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();

  const run = runs[runIndex] ?? runs[0];
  const runId = run?.simulation_run_id ?? "";
  const assignedDistricts = user.district_ids ?? [];
  const assignedFacilityIds = user.facility_ids ?? [];

  const [selectedFacilityId, setSelectedFacilityId] = useState<string>("");
  const [channelFilter, setChannelFilter] = useState<ReportChannel | "">("");
  const [statusFilter, setStatusFilter] = useState<ScheduleStatus | "">("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [schedulePage, setSchedulePage] = useState(1);

  // Selected schedule & manual submission form state
  const [activeSchedule, setActiveSchedule] = useState<Schedule | null>(null);
  const [draft, setDraft] = useState<FormDraft>({});
  const [isNil, setIsNil] = useState(false);
  const [nilConfirmed, setNilConfirmed] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<{
    message: string;
    status?: number;
    requestId?: string;
    retryAfter?: number;
  } | null>(null);
  const [conflictNotice, setConflictNotice] = useState<{
    latestRevision: number;
    nextRevision: number;
    requestId?: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<{
    receipt: ReportReceipt;
    requestId?: string;
  } | null>(null);
  const [revisionOverride, setRevisionOverride] = useState<number | null>(null);
  const actionKeyRef = useRef<string>(crypto.randomUUID());
  const fieldRefs = useRef<Record<string, HTMLInputElement | HTMLSelectElement | null>>({});

  // History state
  const [historyOutcome, setHistoryOutcome] = useState<"accepted" | "rejected">("accepted");
  const [historyChannel, setHistoryChannel] = useState<ReportChannel | "">("");
  const [historyReportId, setHistoryReportId] = useState("");
  const [historyPage, setHistoryPage] = useState(1);

  // CSV state
  const [csvChannel, setCsvChannel] = useState<ReportChannel>(
    user.role === "laboratory_reporter" ? "lab" : "hospital",
  );
  const [csvFilename, setCsvFilename] = useState("upload.csv");
  const [csvText, setCsvText] = useState("");
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvPreviewing, setCsvPreviewing] = useState(false);
  const [csvConfirming, setCsvConfirming] = useState(false);
  const [csvPreview, setCsvPreview] = useState<{
    data: ImportPreview;
    requestId?: string;
    stale: boolean;
    confirmed: boolean;
  } | null>(null);
  const [csvConfirmed, setCsvConfirmed] = useState<{
    data: ImportConfirm;
    requestId?: string;
  } | null>(null);
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);

  const dateRangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);

  const facilitiesQuery = useQuery({
    queryKey: ["portal-facilities", user.user_id, user.role, runId, assignedDistricts.join(",")],
    enabled: Boolean(runId && assignedDistricts.length),
    queryFn: ({ signal }) =>
      mock
        ? Promise.resolve(mockPortal.getFacilities(user))
        : fetchAssignedFacilities(runId, assignedDistricts, run?.current_inference_run_id, signal),
  });

  const facilitySnapshotUnavailable =
    Boolean(facilitiesQuery.error) &&
    (!run?.current_inference_run_id ||
      (facilitiesQuery.error instanceof ApiClientError &&
        facilitiesQuery.error.status === 503));

  const facilities = useMemo<Facility[]>(() => {
    const all = facilitiesQuery.data ?? [];
    const matching = all.filter(
      (f) =>
        assignedFacilityIds.includes(f.facility_id) &&
        channelsForRoleAndFacility(user.role, f).length > 0,
    );
    if (matching.length > 0 || !facilitySnapshotUnavailable) return matching;
    const inferredCaps: Facility["capabilities"] =
      user.role === "laboratory_reporter"
        ? ["lab"]
        : ["hospital", "resources", "lab"];
    return assignedFacilityIds.map((fid) => ({
      facility_id: fid,
      district_id: assignedDistricts[0] ?? "",
      name: fid,
      facility_type: user.role === "laboratory_reporter" ? "laboratory" : "hospital",
      location: null,
      capabilities: inferredCaps,
      synthetic: true,
    }));
  }, [
    facilitiesQuery.data,
    facilitySnapshotUnavailable,
    assignedFacilityIds,
    assignedDistricts,
    user.role,
  ]);

  useEffect(() => {
    if (!facilities.length) {
      setSelectedFacilityId("");
      return;
    }
    if (!selectedFacilityId || !facilities.some((f) => f.facility_id === selectedFacilityId)) {
      setSelectedFacilityId(facilities[0].facility_id);
    }
  }, [facilities, selectedFacilityId]);

  const activeFacility: Facility | undefined =
    facilities.find((f) => f.facility_id === selectedFacilityId) ?? facilities[0];

  const permittedChannelsAll = useMemo(() => {
    const set = new Set<ReportChannel>();
    for (const f of facilities) {
      for (const ch of channelsForRoleAndFacility(user.role, f)) set.add(ch);
    }
    return [...set];
  }, [facilities, user.role]);

  const permittedChannelsForSelected = useMemo(() => {
    if (!activeFacility) return permittedChannelsAll;
    return channelsForRoleAndFacility(user.role, activeFacility);
  }, [activeFacility, permittedChannelsAll, user.role]);

  useEffect(() => {
    if (
      permittedChannelsAll.length &&
      !permittedChannelsAll.includes(csvChannel)
    ) {
      setCsvChannel(permittedChannelsAll[0]);
    }
  }, [permittedChannelsAll, csvChannel]);

  const schedulesQuery = useQuery({
    queryKey: [
      "portal-schedules",
      run?.current_inference_run_id,
      user.user_id,
      user.role,
      runId,
      selectedFacilityId,
      channelFilter,
      statusFilter,
      fromDate,
      toDate,
      schedulePage,
    ],
    enabled: Boolean(runId && facilities.length && !dateRangeInvalid),
    queryFn: ({ signal }) => {
      const q = {
        simulation_run_id: runId,
        facility_id: selectedFacilityId || undefined,
        channel: channelFilter || undefined,
        status: statusFilter || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        page: schedulePage,
        limit: 20,
      };
      return mock
        ? Promise.resolve(mockPortal.listSchedules(user, q))
        : fetchSchedules(q, signal);
    },
  });

  // Separate limit=1 queries per status to obtain authoritative meta.total counts
  const countsQuery = useQuery({
    queryKey: [
      "portal-schedule-counts",
      run?.current_inference_run_id,
      user.user_id,
      user.role,
      runId,
      selectedFacilityId,
      channelFilter,
      fromDate,
      toDate,
    ],
    enabled: Boolean(runId && facilities.length && !dateRangeInvalid),
    queryFn: async ({ signal }) => {
      const base = {
        simulation_run_id: runId,
        facility_id: selectedFacilityId || undefined,
        channel: channelFilter || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        limit: 1,
        page: 1,
      };
      const entries = await Promise.all(
        STATUS_TILES.map(async ({ status }) => {
          const res = mock
            ? mockPortal.listSchedules(user, { ...base, status })
            : await fetchSchedules({ ...base, status }, signal);
          return [status, res.meta.total ?? res.data.length] as const;
        }),
      );
      return Object.fromEntries(entries) as Record<ScheduleStatus, number>;
    },
  });

  const historyQuery = useQuery({
    queryKey: [
      "portal-history",
      run?.current_inference_run_id,
      user.user_id,
      user.role,
      runId,
      selectedFacilityId,
      historyOutcome,
      historyChannel,
      historyReportId,
      fromDate,
      toDate,
      historyPage,
    ],
    enabled: Boolean(runId && facilities.length && !dateRangeInvalid),
    queryFn: ({ signal }) => {
      const q = {
        simulation_run_id: runId,
        facility_id: selectedFacilityId || undefined,
        channel: historyChannel || undefined,
        report_id: historyReportId.trim() || undefined,
        outcome: historyOutcome,
        from: fromDate || undefined,
        to: toDate || undefined,
        page: historyPage,
        limit: 20,
      };
      return mock
        ? Promise.resolve(mockPortal.listHistory(user, q))
        : fetchHistory(q, signal);
    },
  });

  const correctionPrefillQuery = useQuery({
    queryKey: [
      "portal-prefill",
      user.user_id,
      runId,
      activeSchedule?.report_id,
      activeSchedule?.latest_revision,
    ],
    enabled: Boolean(
      runId && activeSchedule && activeSchedule.latest_revision > 0,
    ),
    queryFn: ({ signal }) => {
      const q = {
        simulation_run_id: runId,
        report_id: activeSchedule!.report_id,
        outcome: "accepted" as const,
        limit: 1,
        page: 1,
      };
      return mock
        ? Promise.resolve(mockPortal.listHistory(user, q))
        : fetchHistory(q, signal);
    },
  });

  const schedules = schedulesQuery.data?.data ?? [];
  const schedulesTotal = schedulesQuery.data?.meta.total ?? schedules.length;

  const submittableChannels = useMemo(() => {
    const allowed = new Set<ReportChannel>();
    for (const s of schedules) {
      if (s.can_submit) allowed.add(s.channel);
    }
    return allowed;
  }, [schedules]);

  // Sync activeSchedule with refreshed schedule rows after writes/CSV confirm
  useEffect(() => {
    if (!schedules.length) return;
    if (activeSchedule) {
      const updated = schedules.find(
        (s) => s.report_id === activeSchedule.report_id,
      );
      if (
        updated &&
        (updated.latest_revision !== activeSchedule.latest_revision ||
          updated.next_revision !== activeSchedule.next_revision ||
          updated.clock !== activeSchedule.clock ||
          updated.status !== activeSchedule.status ||
          updated.can_submit !== activeSchedule.can_submit)
      ) {
        setActiveSchedule(updated);
      }
      return;
    }
    // After a replay step, offer today's report before any older backlog.
    const candidate =
      schedules.find(s => s.can_submit && s.status === "due" && permittedChannelsForSelected.includes(s.channel)) ??
      schedules.find(
        (s) =>
          s.can_submit &&
          (s.status === "due" || s.status === "overdue") &&
          permittedChannelsForSelected.includes(s.channel),
      ) ??
      schedules.find(
        (s) =>
          s.can_submit && permittedChannelsForSelected.includes(s.channel),
      );
    if (candidate) {
      openScheduleForm(candidate);
    }
  }, [schedules, permittedChannelsForSelected]);

  // Prefill correction form once latest accepted revision resolves
  useEffect(() => {
    const receipt = correctionPrefillQuery.data?.data?.[0] as
      | ReportReceipt
      | undefined;
    if (
      !activeSchedule ||
      !receipt ||
      receipt.report_id !== activeSchedule.report_id ||
      !receipt.payload ||
      conflictNotice
    ) {
      return;
    }
    const fac = facilities.find((f) => f.facility_id === activeSchedule.facility_id);
    const canDeaths = fac?.capabilities.includes("deaths") ?? false;
    setIsNil(receipt.is_nil);
    setNilConfirmed(receipt.is_nil);
    setDraft(
      payloadToDraft(
        activeSchedule.channel,
        receipt.payload as Record<string, unknown>,
        canDeaths,
      ),
    );
  }, [correctionPrefillQuery.data, activeSchedule?.report_id]);

  function openScheduleForm(schedule: Schedule) {
    const fac = facilities.find((f) => f.facility_id === schedule.facility_id);
    const canDeaths = fac?.capabilities.includes("deaths") ?? false;
    setActiveSchedule(schedule);
    setDraft(emptyDraft(schedule.channel, canDeaths));
    setIsNil(false);
    setNilConfirmed(false);
    setFieldErrors({});
    setSubmitError(null);
    setConflictNotice(null);
    setRevisionOverride(null);
    actionKeyRef.current = crypto.randomUUID();
  }

  function updateDraftField(key: string, value: string) {
    actionKeyRef.current = crypto.randomUUID();
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  }

  function toggleNil(checked: boolean) {
    actionKeyRef.current = crypto.randomUUID();
    setIsNil(checked);
    if (!checked) {
      setNilConfirmed(false);
      return;
    }
    if (!activeSchedule) return;
    const fac = facilities.find(
      (f) => f.facility_id === activeSchedule.facility_id,
    );
    const canDeaths = fac?.capabilities.includes("deaths") ?? false;
    setDraft((prev) => nilDraft(activeSchedule.channel, prev, canDeaths));
    setFieldErrors({});
  }

  const activeFacilityForForm = activeSchedule
    ? facilities.find((f) => f.facility_id === activeSchedule.facility_id)
    : activeFacility;
  const canReportDeaths =
    activeFacilityForForm?.capabilities.includes("deaths") ?? false;

  const liveValidation = useMemo(() => {
    if (!activeSchedule) return { errors: {}, warnings: [] };
    return buildAndValidatePayload({
      channel: activeSchedule.channel,
      draft,
      isNil,
      canReportDeaths,
    });
  }, [activeSchedule, draft, isNil, canReportDeaths]);

  const labPositivity = useMemo(
    () =>
      activeSchedule?.channel === "lab"
        ? computeLabPositivity(draft)
        : null,
    [activeSchedule?.channel, draft],
  );

  async function handleManualSubmit(reuseKey = false) {
    if (!activeSchedule || !runId || submitting) return;
    if (isNil && !nilConfirmed) {
      setSubmitError({
        message: "Confirm the verified NIL zero-activity checkbox before submitting.",
      });
      return;
    }
    const { payload, errors } = buildAndValidatePayload({
      channel: activeSchedule.channel,
      draft,
      isNil,
      canReportDeaths,
    });
    if (!payload || Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      const firstKey = Object.keys(errors)[0];
      fieldRefs.current[firstKey]?.focus();
      return;
    }
    const revision = revisionOverride ?? activeSchedule.next_revision;
    const body = {
      simulation_run_id: runId,
      report_id: activeSchedule.report_id,
      revision,
      facility_id: activeSchedule.facility_id,
      channel: activeSchedule.channel,
      period_start: activeSchedule.period_start,
      period_end: activeSchedule.period_end,
      submitted_at: activeSchedule.clock,
      is_nil: isNil,
      payload,
    };
    const key = reuseKey ? actionKeyRef.current : actionKeyRef.current;
    setSubmitting(true);
    setSubmitError(null);
    setConflictNotice(null);
    try {
      const res = mock
        ? {
            data: mockPortal.submitReport(user, activeSchedule.channel, body),
            meta: { request_id: "req_mock_" + crypto.randomUUID().slice(0, 8) },
          }
        : await submitReport(activeSchedule.channel, body, key);
      setLastReceipt({
        receipt: res.data,
        requestId: res.meta.request_id,
      });
      setRevisionOverride(null);
      actionKeyRef.current = crypto.randomUUID();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["portal-schedules"] }),
        queryClient.invalidateQueries({ queryKey: ["portal-schedule-counts"] }),
        queryClient.invalidateQueries({ queryKey: ["portal-history"] }),
      ]);
      setActiveSchedule((prev) =>
        prev
          ? {
              ...prev,
              latest_revision: res.data.revision,
              next_revision: res.data.revision + 1,
              missing: false,
              late: res.data.late,
              status: res.data.is_nil
                ? "nil"
                : res.data.partial
                  ? "partial"
                  : "completed",
            }
          : null,
      );
    } catch (e) {
      const err = e as ApiClientError;
      if (err.status === 422 && err.details?.length) {
        const mapped: FieldErrors = {};
        for (const d of err.details) {
          const name = d.field.startsWith("payload.")
            ? d.field.slice(8)
            : d.field;
          mapped[name] = d.message || d.code;
        }
        setFieldErrors(mapped);
        const firstKey = Object.keys(mapped)[0];
        if (firstKey) fieldRefs.current[firstKey]?.focus();
      }
      if (err.status === 409) {
        // Reload current schedules & history while preserving user edits untouched
        try {
          const refreshed = mock
            ? mockPortal.listSchedules(user, {
                simulation_run_id: runId,
                report_id: activeSchedule.report_id,
                limit: 1,
              })
            : await fetchSchedules({
                simulation_run_id: runId,
                report_id: activeSchedule.report_id,
                limit: 1,
              });
          const latest = refreshed.data[0];
          if (latest) {
            setConflictNotice({
              latestRevision: latest.latest_revision,
              nextRevision: latest.next_revision,
              requestId: err.requestId,
            });
          }
        } catch {
          // Keep original 409 error visible if reload fails
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["portal-schedules"] }),
          queryClient.invalidateQueries({ queryKey: ["portal-schedule-counts"] }),
          queryClient.invalidateQueries({ queryKey: ["portal-history"] }),
        ]);
      } else {
        await queryClient.invalidateQueries({ queryKey: ["portal-history"] });
      }
      setSubmitError({
        message: err.rawMessage ?? err.message ?? "Submission failed",
        status: err.status,
        requestId: err.requestId,
        retryAfter: err.retryAfter,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTemplateDownload() {
    setTemplateNotice(null);
    setCsvError(null);
    try {
      const content = mock
        ? TEMPLATE_HEADERS[csvChannel].join(",") + "\r\n"
        : await downloadReportTemplate(csvChannel);
      triggerTextDownload(`${csvChannel}.csv`, content);
      setTemplateNotice(
        `Downloaded ${csvChannel}.csv template (${TEMPLATE_HEADERS[csvChannel].length} columns).`,
      );
    } catch (e) {
      const err = e as ApiClientError;
      setCsvError(err.message || "Unable to download template");
    }
  }

  async function handleCsvPreview() {
    if (!runId || csvPreviewing) return;
    setCsvError(null);
    setCsvConfirmed(null);
    const clientErr = validateCsvClientInput({
      csv: csvText,
      filename: csvFilename.trim(),
      channel: csvChannel,
    });
    if (clientErr) {
      setCsvError(clientErr);
      return;
    }
    setCsvPreviewing(true);
    try {
      const body = {
        simulation_run_id: runId,
        channel: csvChannel,
        filename: csvFilename.trim(),
        csv: csvText,
      };
      const res = mock
        ? {
            data: mockPortal.previewCsv(user, body),
            meta: { request_id: "req_mock_preview" },
          }
        : await previewCsvImport(body, crypto.randomUUID());
      setCsvPreview({
        data: res.data,
        requestId: res.meta.request_id,
        stale: false,
        confirmed: false,
      });
    } catch (e) {
      const err = e as ApiClientError;
      setCsvError(err.message || "CSV preview failed");
    } finally {
      setCsvPreviewing(false);
    }
  }

  async function handleCsvConfirm() {
    if (
      !runId ||
      !csvPreview ||
      csvConfirming ||
      csvPreview.stale ||
      csvPreview.confirmed ||
      csvPreview.data.status !== "ready"
    ) {
      return;
    }
    if (Date.parse(csvPreview.data.expires_at) <= Date.now()) {
      setCsvPreview((prev) => (prev ? { ...prev, stale: true } : prev));
      setCsvError("This preview has expired. Run a new preview before confirming.");
      return;
    }
    setCsvConfirming(true);
    setCsvError(null);
    try {
      const body = {
        simulation_run_id: runId,
        batch_id: csvPreview.data.batch_id,
        confirm: true as const,
      };
      const res = mock
        ? {
            data: mockPortal.confirmCsv(user, csvPreview.data.batch_id),
            meta: { request_id: "req_mock_confirm" },
          }
        : await confirmCsvImport(body, crypto.randomUUID());
      setCsvConfirmed({ data: res.data, requestId: res.meta.request_id });
      setCsvPreview((prev) => (prev ? { ...prev, confirmed: true } : prev));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["portal-schedules"] }),
        queryClient.invalidateQueries({ queryKey: ["portal-schedule-counts"] }),
        queryClient.invalidateQueries({ queryKey: ["portal-history"] }),
      ]);
    } catch (e) {
      const err = e as ApiClientError;
      if (err.status === 404 || err.status === 409) {
        setCsvPreview((prev) => (prev ? { ...prev, stale: true } : prev));
      }
      setCsvError(
        `${err.message || "CSV confirmation failed"}${err.status === 409 || err.status === 404 ? " — Run a fresh preview before confirming." : ""}`,
      );
    } finally {
      setCsvConfirming(false);
    }
  }

  const cleanPath = pathname.replace(/\/+$/, "") || "/portal";
  const tab: "submit" | "csv" | "history" | "facility" =
    cleanPath === "/portal/csv"
      ? "csv"
      : cleanPath === "/portal/history"
        ? "history"
        : cleanPath === "/portal/facility"
          ? "facility"
          : "submit";

  const portalClock = schedules[0]?.clock;
  const nextDueSchedule = schedules.find(
    (s) => s.missing && (s.status === "due" || s.status === "upcoming"),
  );
  const counts = countsQuery.data;

  const formSpecs = activeSchedule
    ? activeSchedule.channel === "hospital"
      ? HOSPITAL_FIELDS.filter((f) => canReportDeaths || f.key !== "deaths")
      : activeSchedule.channel === "resources"
        ? RESOURCES_FIELDS
        : LAB_FIELDS
    : [];

  const previewExpired =
    csvPreview != null && Date.parse(csvPreview.data.expires_at) <= Date.now();
  const canConfirmCsv =
    Boolean(csvPreview) &&
    csvPreview!.data.status === "ready" &&
    !csvPreview!.stale &&
    !csvPreview!.confirmed &&
    !previewExpired &&
    !csvConfirming;

  const historyRows = historyQuery.data?.data ?? [];
  const historyTotal = historyQuery.data?.meta.total ?? historyRows.length;

  return (
    <>
      <div className="row">
        <div>
          <h1>
            {user.role === "laboratory_reporter"
              ? "Laboratory Reporting Portal"
              : "Hospital Reporting Portal"}
          </h1>
          {run?.interactive && run.data_mode === "simulation" && runId === "sim_001" && (
            <p>{run.current_as_of_timestamp && run.current_as_of_timestamp.slice(0,10) >= run.end_date
              ? "Reporting week complete. Review submitted reports in Submission History."
              : "Select a district facility and submit both channels for the current reporting day before the admin advances. The simulation runs through "+run.end_date+"."}</p>
          )}
          <small>
            Fictional reporting demonstration · Aggregate counts and opaque references only · Never enter patient identifiers.
          </small>
        </div>
        <div className="actions">
          <label className="control">
            <span>Run</span>
            <select
              aria-label="Reporting run"
              value={String(runIndex)}
              onChange={(e) => {
                selectRun(Number(e.target.value));
                setActiveSchedule(null);
                setCsvPreview((prev) => (prev ? { ...prev, stale: true } : prev));
                setSchedulePage(1);
                setHistoryPage(1);
              }}
            >
              {runs.map((r, idx) => (
                <option key={r.simulation_run_id} value={String(idx)}>
                  {r.simulation_run_id} ({r.data_mode})
                </option>
              ))}
            </select>
          </label>
          <label className="control">
            <span>Facility</span>
            <select
              aria-label="Assigned facility"
              value={selectedFacilityId}
              onChange={(e) => {
                setSelectedFacilityId(e.target.value);
                setCsvPreview(prev => prev ? {...prev, stale:true} : prev);
                setActiveSchedule(null);
                setSchedulePage(1);
                setHistoryPage(1);
              }}
            >
              {facilities.map((f) => (
                <option key={f.facility_id} value={f.facility_id}>
                  {f.name} ({f.facility_id})
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {facilitiesQuery.error && !facilitySnapshotUnavailable && (
        <div role="alert" className="warning">
          {String(facilitiesQuery.error)}
        </div>
      )}

      {facilitySnapshotUnavailable && facilities.length > 0 && (
        <div role="status" className="panel">
          <small>
            Analytical snapshot not published yet; operating from account facility assignments ({assignedFacilityIds.join(", ")}).
          </small>
        </div>
      )}

      {!facilitiesQuery.isLoading && !facilities.length && (
        <Panel title="No assigned facility">
          <p>
            This account has no active assigned facilities compatible with role{" "}
            <b>{user.role.replaceAll("_", " ")}</b> in run <b>{runId}</b>.
          </p>
        </Panel>
      )}

      {facilities.length > 0 && (
        <>
          <div className="tiles">
            {STATUS_TILES.map(({ status, label }) => (
              <Metric
                key={status}
                title={label}
                value={counts ? fmt(counts[status]) : "…"}
                note={selectedFacilityId || "Assigned scope"}
              />
            ))}
          </div>

          <Panel
            title={
              activeFacility
                ? `${activeFacility.name} (${activeFacility.facility_id}) · ${activeFacility.district_id}`
                : "Assigned facility"
            }
            action={
              <div className="actions">
                <NavLink
                  to="/portal"
                  end
                  className={({ isActive }) => (isActive ? "primary" : "control")}
                >
                  Obligations & Entry
                </NavLink>
                <NavLink
                  to="/portal/csv"
                  className={({ isActive }) => (isActive ? "primary" : "control")}
                >
                  CSV Upload
                </NavLink>
                <NavLink
                  to="/portal/history"
                  className={({ isActive }) => (isActive ? "primary" : "control")}
                >
                  History & Receipts
                </NavLink>
                <NavLink
                  to="/portal/facility"
                  className={({ isActive }) => (isActive ? "primary" : "control")}
                >
                  Facility Profile
                </NavLink>
              </div>
            }
          >
            <div className="row">
              <div className="actions">
                <Clock size={15} />
                <span>
                  Reporting clock:{" "}
                  <b>{portalClock ? formatIST(portalClock) : "—"}</b>
                </span>
                <span>·</span>
                <span>
                  Next open deadline:{" "}
                  <b>
                    {nextDueSchedule
                      ? `${formatIST(nextDueSchedule.due_at)} (${nextDueSchedule.channel})`
                      : "No open due deadline"}
                  </b>
                </span>
              </div>
              <div className="actions">
                <Badge value={activeFacility?.synthetic ? "Synthetic demo" : "Reference"} />
                {permittedChannelsForSelected.map((c) => (
                  <Badge key={c} value={c} />
                ))}
              </div>
            </div>
            <div className="row filters">
              <label className="control">
                <span>Channel</span>
                <select
                  aria-label="Filter channel"
                  value={channelFilter}
                  onChange={(e) => {
                    setChannelFilter(e.target.value as ReportChannel | "");
                    setSchedulePage(1);
                  }}
                >
                  <option value="">All permitted</option>
                  {permittedChannelsForSelected.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="control">
                <span>Status</span>
                <select
                  aria-label="Filter schedule status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as ScheduleStatus | "");
                    setSchedulePage(1);
                  }}
                >
                  <option value="">All statuses</option>
                  {STATUS_TILES.map((t) => (
                    <option key={t.status} value={t.status}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="control">
                <span>From</span>
                <input
                  type="date"
                  aria-label="Filter period from"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setSchedulePage(1);
                  }}
                />
              </label>
              <label className="control">
                <span>To</span>
                <input
                  type="date"
                  aria-label="Filter period to"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setSchedulePage(1);
                  }}
                />
              </label>
              {(fromDate || toDate || channelFilter || statusFilter) && (
                <button
                  type="button"
                  className="control"
                  onClick={() => {
                    setFromDate("");
                    setToDate("");
                    setChannelFilter("");
                    setStatusFilter("");
                    setSchedulePage(1);
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
            {dateRangeInvalid && (
              <p role="alert" className="warning">
                Start date cannot be after end date.
              </p>
            )}
          </Panel>

          {tab === "facility" && activeFacility && (
            <Panel title="Facility profile & permitted channels">
              <div className="pair">
                <div>
                  <p>
                    <b>Facility ID:</b> {activeFacility.facility_id}
                  </p>
                  <p>
                    <b>District:</b> {activeFacility.district_id}
                  </p>
                  <p>
                    <b>Type:</b> {activeFacility.facility_type || "Facility"}
                  </p>
                  <p>
                    <b>Synthetic fixture:</b>{" "}
                    {activeFacility.synthetic ? "Yes (demo site)" : "No"}
                  </p>
                  <p>
                    <b>Location:</b>{" "}
                    {activeFacility.location?.coordinates?.length
                      ? activeFacility.location.coordinates.join(", ")
                      : "Not supplied"}
                  </p>
                </div>
                <div>
                  <p>
                    <b>Master capabilities:</b>{" "}
                    {activeFacility.capabilities.join(", ")}
                  </p>
                  <p>
                    <b>Permitted channels for {user.role.replaceAll("_", " ")}:</b>{" "}
                    {permittedChannelsForSelected.join(", ") || "None"}
                  </p>
                  <p>
                    <b>Eligible open channels in view:</b>{" "}
                    {[...submittableChannels].join(", ") || "Check schedule rows"}
                  </p>
                </div>
              </div>
            </Panel>
          )}

          {tab === "submit" && (
            <div className="stack">
              <Panel title="Reporting obligations">
                {schedulesQuery.error && (
                  <p role="alert" className="warning">
                    {String(schedulesQuery.error)}
                  </p>
                )}
                {!schedulesQuery.isLoading && schedules.length === 0 ? (
                  <Empty>No matching reporting schedules</Empty>
                ) : (
                  <div className="scroll">
                    <table aria-label="Reporting schedules">
                      <thead>
                        <tr>
                          <th>Period</th>
                          <th>Channel</th>
                          <th>Status</th>
                          <th>Deadline (IST)</th>
                          <th>Revision</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {schedules.map((s) => {
                          const roleAllowed =
                            permittedChannelsForSelected.includes(s.channel);
                          const selected =
                            activeSchedule?.report_id === s.report_id;
                          return (
                            <tr key={s.report_id}>
                              <td>
                                <div>{s.period_end}</div>
                                <small>{s.report_id}</small>
                              </td>
                              <td>{s.channel}</td>
                              <td>
                                <div className="actions">
                                  <Badge value={s.status} />
                                  {s.late && <Badge value="late" />}
                                </div>
                              </td>
                              <td>{formatIST(s.due_at)}</td>
                              <td>
                                {s.latest_revision > 0
                                  ? `Rev ${s.latest_revision} (next ${s.next_revision})`
                                  : "Not submitted (next 1)"}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className={selected ? "primary" : "control"}
                                  disabled={!s.can_submit || !roleAllowed}
                                  title={
                                    !roleAllowed
                                      ? "Channel outside role capability"
                                      : !s.can_submit
                                        ? "Outside active reporting window"
                                        : s.latest_revision > 0
                                          ? `Prepare correction revision ${s.next_revision}`
                                          : "Open submission form"
                                  }
                                  onClick={() => openScheduleForm(s)}
                                >
                                  {!s.can_submit
                                    ? "Locked"
                                    : s.latest_revision > 0
                                      ? `Correct (Rev ${s.next_revision})`
                                      : "Submit"}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="pager">
                  <small>
                    {schedulesTotal} schedules · page {schedulePage} of{" "}
                    {Math.max(1, Math.ceil(schedulesTotal / 20))}
                  </small>
                  <button
                    type="button"
                    className="control"
                    disabled={schedulePage <= 1}
                    onClick={() => setSchedulePage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="control"
                    disabled={schedulePage * 20 >= schedulesTotal}
                    onClick={() => setSchedulePage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              </Panel>

              <Panel
                title={
                  activeSchedule
                    ? `${activeSchedule.channel.toUpperCase()} · ${activeSchedule.report_id}`
                    : "Select a schedule to submit"
                }
              >
                {lastReceipt && (
                  <div className="panel" role="status">
                    <div className="row">
                      <div className="actions">
                        <CheckCircle2 size={16} />
                        <b>
                          Accepted · {lastReceipt.receipt.report_id} (Rev{" "}
                          {lastReceipt.receipt.revision})
                        </b>
                      </div>
                      <div className="actions">
                        <Badge value={lastReceipt.receipt.acceptance_status} />
                        {lastReceipt.receipt.late && <Badge value="late" />}
                        {lastReceipt.receipt.partial && <Badge value="partial" />}
                        {lastReceipt.receipt.is_nil && <Badge value="nil" />}
                      </div>
                    </div>
                    <small>
                      Accepted at {lastReceipt.receipt.accepted_at ? formatIST(lastReceipt.receipt.accepted_at) : "—"} · Source: {lastReceipt.receipt.source}
                      {lastReceipt.requestId ? ` · Request ID: ${lastReceipt.requestId}` : ""}
                    </small>
                    {lastReceipt.receipt.channel === "lab" && (
                      <p>
                        <b>Lab positivity:</b>{" "}
                        {lastReceipt.receipt.positivity != null
                          ? `${pct(lastReceipt.receipt.positivity)} (positive tests / valid tests — not unique confirmed patients)`
                          : "— (no valid denominator)"}
                      </p>
                    )}
                    {lastReceipt.receipt.warnings.length > 0 && (
                      <p role="status" className="warning">
                        Warnings: {lastReceipt.receipt.warnings.join(", ")}
                      </p>
                    )}
                  </div>
                )}

                {!activeSchedule ? (
                  <Empty>
                    Choose an eligible schedule row from Reporting obligations to enter or correct a report.
                  </Empty>
                ) : (
                  <form
                    className="stack"
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleManualSubmit(false);
                    }}
                  >
                    <div className="row">
                      <small>
                        Facility: <b>{activeSchedule.facility_id}</b> · Period:{" "}
                        <b>
                          {activeSchedule.period_start} to{" "}
                          {activeSchedule.period_end}
                        </b>{" "}
                        · Revision:{" "}
                        <b>{revisionOverride ?? activeSchedule.next_revision}</b>
                      </small>
                      {activeSchedule.latest_revision > 0 && (
                        <Badge value={`Correction from Rev ${activeSchedule.latest_revision}`} />
                      )}
                    </div>

                    {conflictNotice && (
                      <div role="alert" className="warning">
                        <p>
                          <b>Revision conflict (409):</b> The server is now at revision{" "}
                          {conflictNotice.latestRevision} (next revision{" "}
                          {conflictNotice.nextRevision}). Your edits were preserved below.
                          {conflictNotice.requestId
                            ? ` Request ID: ${conflictNotice.requestId}`
                            : ""}
                        </p>
                        <button
                          type="button"
                          className="control"
                          onClick={() => {
                            setRevisionOverride(conflictNotice.nextRevision);
                            setActiveSchedule((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    latest_revision: conflictNotice.latestRevision,
                                    next_revision: conflictNotice.nextRevision,
                                  }
                                : null,
                            );
                            setConflictNotice(null);
                            setSubmitError(null);
                            actionKeyRef.current = crypto.randomUUID();
                          }}
                        >
                          <RefreshCw size={14} /> Review & update to Rev{" "}
                          {conflictNotice.nextRevision}
                        </button>
                      </div>
                    )}

                    <div className="panel">
                      <label className="actions">
                        <input
                          type="checkbox"
                          checked={isNil}
                          onChange={(e) => toggleNil(e.target.checked)}
                        />
                        <span>Submit verified NIL report (explicit zero activity)</span>
                      </label>
                      {isNil && (
                        <label className="actions">
                          <input
                            type="checkbox"
                            checked={nilConfirmed}
                            onChange={(e) => setNilConfirmed(e.target.checked)}
                          />
                          <span>
                            I confirm all required counts are zero and no activity occurred for this period
                          </span>
                        </label>
                      )}
                      {activeSchedule.channel === "lab" && (
                        <small>
                          A negative-only report with valid tests performed is a regular report, not NIL.
                        </small>
                      )}
                    </div>

                    {activeSchedule.channel === "lab" && labPositivity && (
                      <div className="panel">
                        <b>
                          Positivity preview:{" "}
                          {labPositivity.ratio != null
                            ? `${pct(labPositivity.ratio)} (${labPositivity.positive} positive / ${labPositivity.denominator} valid)`
                            : "— (requires valid denominator > 0)"}
                        </b>
                        <small>
                          Test positivity reflects diagnostic specimens, never unique confirmed patients.
                        </small>
                      </div>
                    )}

                    {liveValidation.warnings.length > 0 && (
                      <div role="status" className="warning">
                        <AlertTriangle size={14} />{" "}
                        {liveValidation.warnings.join(" · ")}
                      </div>
                    )}

                    <div className="pair">
                      {formSpecs.map((spec) => {
                        const errText =
                          fieldErrors[spec.key] || liveValidation.errors[spec.key];
                        const inputId = `portal-field-${spec.key}`;
                        const errId = `${inputId}-err`;
                        return (
                          <label key={spec.key} htmlFor={inputId}>
                            <span>
                              {spec.label}{" "}
                              <small>
                                ({spec.required ? "required · blank = null" : "optional · blank = omitted"})
                              </small>
                            </span>
                            {spec.kind === "test_type" ? (
                              <select
                                id={inputId}
                                ref={(el) => {
                                  fieldRefs.current[spec.key] = el;
                                }}
                                aria-invalid={Boolean(errText)}
                                aria-describedby={errText ? errId : undefined}
                                value={draft[spec.key] ?? ""}
                                onChange={(e) =>
                                  updateDraftField(spec.key, e.target.value)
                                }
                              >
                                <option value="">Omit / unspecified</option>
                                {LAB_TEST_TYPES.map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                id={inputId}
                                ref={(el) => {
                                  fieldRefs.current[spec.key] = el;
                                }}
                                type={spec.kind === "int" ? "number" : "text"}
                                min={spec.kind === "int" ? 0 : undefined}
                                step={spec.kind === "int" ? 1 : undefined}
                                disabled={
                                  isNil && spec.kind === "id"
                                }
                                placeholder={
                                  spec.kind === "id"
                                    ? isNil
                                      ? "null (NIL)"
                                      : "Opaque code e.g. ORD-01"
                                    : spec.required
                                      ? "null if unknown"
                                      : "Omit if unused"
                                }
                                aria-invalid={Boolean(errText)}
                                aria-describedby={errText ? errId : undefined}
                                value={draft[spec.key] ?? ""}
                                onChange={(e) =>
                                  updateDraftField(spec.key, e.target.value)
                                }
                              />
                            )}
                            {spec.hint && <small>{spec.hint}</small>}
                            {errText && (
                              <small id={errId} role="alert" className="warning">
                                {errText}
                              </small>
                            )}
                          </label>
                        );
                      })}
                    </div>

                    {submitError && (
                      <div role="alert" className="warning">
                        <p>
                          {submitError.message}
                          {submitError.requestId
                            ? ` · Request ID: ${submitError.requestId}`
                            : ""}
                          {submitError.retryAfter
                            ? ` · Retry after ${submitError.retryAfter}s`
                            : ""}
                        </p>
                        {(submitError.status === 500 ||
                          submitError.status === 503 ||
                          submitError.status === undefined) && (
                          <button
                            type="button"
                            className="control"
                            disabled={submitting}
                            onClick={() => handleManualSubmit(true)}
                          >
                            Retry unchanged submission (original key)
                          </button>
                        )}
                      </div>
                    )}

                    <div className="actions">
                      <button
                        type="submit"
                        className="primary"
                        disabled={
                          submitting ||
                          !activeSchedule.can_submit ||
                          Boolean(conflictNotice)
                        }
                      >
                        {submitting
                          ? "Submitting…"
                          : activeSchedule.latest_revision > 0 || revisionOverride
                            ? `Submit correction (Rev ${revisionOverride ?? activeSchedule.next_revision})`
                            : "Submit report"}
                      </button>
                      <button
                        type="button"
                        className="control"
                        disabled={submitting}
                        onClick={() => openScheduleForm(activeSchedule)}
                      >
                        Reset form
                      </button>
                    </div>
                  </form>
                )}
              </Panel>
            </div>
          )}

          {tab === "csv" && (
            <Panel title="CSV bulk upload (two-step preview & confirmation)">
              <div className="row filters">
                <label className="control">
                  <span>CSV channel</span>
                  <select
                    aria-label="CSV channel"
                    value={csvChannel}
                    onChange={(e) => {
                      setCsvChannel(e.target.value as ReportChannel);
                      setCsvPreview((prev) =>
                        prev ? { ...prev, stale: true } : prev,
                      );
                    }}
                  >
                    {permittedChannelsAll.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="control"
                  onClick={handleTemplateDownload}
                >
                  <Download size={14} /> Download {csvChannel} template
                </button>
              </div>
              <small>
                Ordered columns: <code>{TEMPLATE_HEADERS[csvChannel].join(",")}</code> · Max 32,768 UTF-8 bytes and 50 nonblank rows.
              </small>
              {templateNotice && <p role="status">{templateNotice}</p>}

              <div className="pair">
                <label>
                  <span>Upload UTF-8 CSV file</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    aria-label="Choose CSV file"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setCsvFilename(file.name);
                      setCsvText(await file.text());
                      setCsvPreview((prev) =>
                        prev ? { ...prev, stale: true } : prev,
                      );
                      setCsvConfirmed(null);
                      setCsvError(null);
                    }}
                  />
                </label>
                <label>
                  <span>Filename</span>
                  <input
                    type="text"
                    aria-label="CSV filename"
                    value={csvFilename}
                    onChange={(e) => {
                      setCsvFilename(e.target.value);
                      setCsvPreview((prev) =>
                        prev ? { ...prev, stale: true } : prev,
                      );
                    }}
                  />
                </label>
              </div>

              <label>
                <span>CSV content (UTF-8)</span>
                <textarea
                  aria-label="CSV content"
                  rows={6}
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setCsvPreview((prev) =>
                      prev ? { ...prev, stale: true } : prev,
                    );
                    setCsvConfirmed(null);
                  }}
                />
              </label>

              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={csvPreviewing}
                  onClick={handleCsvPreview}
                >
                  <FileSpreadsheet size={14} />{" "}
                  {csvPreviewing ? "Validating…" : "Preview CSV (no writes)"}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!canConfirmCsv}
                  onClick={handleCsvConfirm}
                >
                  <Upload size={14} />{" "}
                  {csvConfirming
                    ? "Confirming…"
                    : csvPreview
                      ? `Confirm & submit (${csvPreview.data.valid_rows} valid rows)`
                      : "Confirm & submit"}
                </button>
              </div>

              {csvError && (
                <div role="alert" className="warning">
                  {csvError}
                </div>
              )}

              {csvPreview && (
                <div className="stack">
                  <div className="row">
                    <div>
                      <b>Preview batch:</b> {csvPreview.data.batch_id}{" "}
                      <Badge
                        value={
                          csvPreview.confirmed
                            ? "confirmed"
                            : csvPreview.stale || previewExpired
                              ? "stale"
                              : csvPreview.data.status
                        }
                      />
                    </div>
                    <div className="actions">
                      <small>
                        Expires: {formatIST(csvPreview.data.expires_at)}
                        {csvPreview.requestId ? ` · ${csvPreview.requestId}` : ""}
                      </small>
                      <button
                        type="button"
                        className="control"
                        onClick={() =>
                          triggerTextDownload(
                            `validation-${csvPreview.data.batch_id}.csv`,
                            validationCsv(csvPreview.data),
                          )
                        }
                      >
                        <Download size={14} /> Export validation CSV
                      </button>
                    </div>
                  </div>
                  <div className="tiles">
                    <Metric title="Total rows" value={csvPreview.data.total_rows} note="Nonblank CSV lines" />
                    <Metric title="Valid rows" value={csvPreview.data.valid_rows} note="Ready if all valid" />
                    <Metric title="Invalid rows" value={csvPreview.data.invalid_rows} note="Includes duplicates" />
                    <Metric title="Duplicate rows" value={csvPreview.data.duplicate_rows} note="Repeated IDs or refs" />
                    <Metric title="Accepted writes" value={csvPreview.data.accepted_rows} note="Zero on preview" />
                    <Metric title="Rejected rows" value={csvPreview.data.rejected_rows} note="Atomic batch check" />
                  </div>
                  {(csvPreview.stale || previewExpired) && !csvPreview.confirmed && (
                    <div role="alert" className="warning">
                      Preview is stale or expired. Run a new preview before confirming.
                    </div>
                  )}
                  <div className="scroll">
                    <table aria-label="CSV validation results">
                      <thead>
                        <tr>
                          <th>Row</th>
                          <th>Status</th>
                          <th>Report ID</th>
                          <th>Warnings</th>
                          <th>Errors</th>
                        </tr>
                      </thead>
                      <tbody>
                        {csvPreview.data.rows.map((r) => (
                          <tr key={r.row}>
                            <td>{r.row}</td>
                            <td>
                              <Badge value={r.status} />
                            </td>
                            <td>{r.report_id ?? "—"}</td>
                            <td>{r.warnings.join(", ") || "—"}</td>
                            <td>{r.errors.join(" | ") || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {csvConfirmed && (
                <div className="panel" role="status">
                  <div className="row">
                    <b>
                      Batch confirmed: {csvConfirmed.data.batch_id} ·{" "}
                      {csvConfirmed.data.accepted_rows} accepted reports
                    </b>
                    {csvConfirmed.requestId && (
                      <small>Request ID: {csvConfirmed.requestId}</small>
                    )}
                  </div>
                  {csvConfirmed.data.reports.map((rep) => (
                    <div key={rep.report_id} className="row">
                      <span>
                        {rep.report_id} (Rev {rep.revision}) · Source: {rep.source}
                      </span>
                      <div className="actions">
                        {rep.warnings.length > 0 && (
                          <Badge value={rep.warnings.join(", ")} />
                        )}
                        {rep.positivity != null && (
                          <span>Positivity: {pct(rep.positivity)}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {tab === "history" && (
            <Panel title="Receipt history & rejected attempts">
              <div className="row filters">
                <div className="actions">
                  <button
                    type="button"
                    className={historyOutcome === "accepted" ? "primary" : "control"}
                    onClick={() => {
                      setHistoryOutcome("accepted");
                      setHistoryPage(1);
                    }}
                  >
                    Accepted receipts
                  </button>
                  <button
                    type="button"
                    className={historyOutcome === "rejected" ? "primary" : "control"}
                    onClick={() => {
                      setHistoryOutcome("rejected");
                      setHistoryPage(1);
                    }}
                  >
                    Rejected attempts
                  </button>
                </div>
                <label className="control">
                  <span>Channel</span>
                  <select
                    aria-label="History channel"
                    value={historyChannel}
                    onChange={(e) => {
                      setHistoryChannel(e.target.value as ReportChannel | "");
                      setHistoryPage(1);
                    }}
                  >
                    <option value="">All</option>
                    {permittedChannelsForSelected.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  aria-label="Filter by report ID"
                  placeholder="Report ID…"
                  value={historyReportId}
                  onChange={(e) => {
                    setHistoryReportId(e.target.value);
                    setHistoryPage(1);
                  }}
                />
              </div>

              {historyQuery.error && (
                <p role="alert" className="warning">
                  {String(historyQuery.error)}
                </p>
              )}

              {!historyQuery.isLoading && historyRows.length === 0 ? (
                <Empty>
                  No {historyOutcome} report records match the current filter.
                </Empty>
              ) : historyOutcome === "accepted" ? (
                <div className="scroll">
                  <table aria-label="Accepted receipts">
                    <thead>
                      <tr>
                        <th>Report ID</th>
                        <th>Channel</th>
                        <th>Rev</th>
                        <th>Accepted (IST)</th>
                        <th>Flags</th>
                        <th>Warnings</th>
                        <th>Positivity / Summary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(historyRows as ReportReceipt[]).map((r) => (
                        <tr key={`${r.report_id}-${r.revision}`}>
                          <td>{r.report_id}</td>
                          <td>{r.channel}</td>
                          <td>{r.revision}</td>
                          <td>{r.accepted_at ? formatIST(r.accepted_at) : "—"}</td>
                          <td>
                            <div className="actions">
                              <Badge value={r.source} />
                              {r.is_nil && <Badge value="nil" />}
                              {r.partial && <Badge value="partial" />}
                              {r.late && <Badge value="late" />}
                            </div>
                          </td>
                          <td>{r.warnings.join(", ") || "—"}</td>
                          <td>
                            {r.channel === "lab"
                              ? r.positivity != null
                                ? `${pct(r.positivity)} positivity`
                                : "—"
                              : r.payload
                                ? Object.entries(r.payload)
                                    .filter(([, v]) => v != null)
                                    .slice(0, 3)
                                    .map(([k, v]) => `${k}: ${v}`)
                                    .join(" · ")
                                : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="scroll">
                  <table aria-label="Rejected attempts">
                    <thead>
                      <tr>
                        <th>Report ID</th>
                        <th>Channel</th>
                        <th>Attempted rev</th>
                        <th>Recorded (IST)</th>
                        <th>Reason</th>
                        <th>Request ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(historyRows as RejectedAttempt[]).map((r, i) => (
                        <tr key={`${r.request_id}-${i}`}>
                          <td>{r.report_id}</td>
                          <td>{r.channel}</td>
                          <td>{r.revision ?? "—"}</td>
                          <td>{formatIST(r.recorded_at)}</td>
                          <td>{r.reason}</td>
                          <td>{r.request_id}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="pager">
                <small>
                  {historyTotal} records · page {historyPage} of{" "}
                  {Math.max(1, Math.ceil(historyTotal / 20))}
                </small>
                <button
                  type="button"
                  className="control"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="control"
                  disabled={historyPage * 20 >= historyTotal}
                  onClick={() => setHistoryPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </Panel>
          )}
        </>
      )}
    </>
  );
}
