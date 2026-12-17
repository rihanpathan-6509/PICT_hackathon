import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Empty, Metric, Panel } from "@/components/Common";
import {
  fmt,
  formatIST,
  pct,
  type Case,
  type Facility,
  type RejectedAttempt,
  type ReportChannel,
  type ReportReceipt,
  type Schedule,
  type ScheduleStatus,
} from "@/model";
import {
  ApiClientError,
  dateIST,
  fetchAllFacilitiesForDistrict,
  fetchHistory,
  fetchSchedules,
  post,
} from "@/services/api";
import { mockPortal } from "@/services/mockPortal";
import { useSpace, useView } from "@/store/view";

const MONITOR_STATUSES: readonly { status: ScheduleStatus; label: string }[] = [
  { status: "due", label: "Due" },
  { status: "overdue", label: "Overdue" },
  { status: "partial", label: "Partial" },
  { status: "completed", label: "Completed" },
  { status: "nil", label: "Verified NIL" },
  { status: "upcoming", label: "Upcoming" },
];

export default function Monitoring() {
  const { s, user, mock, admin, runs, name, choose, busy } = useSpace();
  const { cases, set } = useView();
  const queryClient = useQueryClient();

  const [mockRunId, setMockRunId] = useState(s.run);
  const runId = mock ? mockRunId : s.run;
  const [districtFilter, setDistrictFilter] = useState(
    admin ? "" : (user.district_ids[0] ?? ""),
  );
  const [facilityFilter, setFacilityFilter] = useState("");
  const [channelFilter, setChannelFilter] = useState<ReportChannel | "">("");
  const [statusFilter, setStatusFilter] = useState<ScheduleStatus | "">("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);

  const [drilldown, setDrilldown] = useState<Schedule | null>(null);
  const [drillOutcome, setDrillOutcome] = useState<"accepted" | "rejected">(
    "accepted",
  );

  // Human-led investigation state (no alert required)
  const [invDistrict, setInvDistrict] = useState(
    user.district_ids[0] ?? s.rows[0]?.id ?? "",
  );
  const [assignee, setAssignee] = useState(user.role === "district_officer" ? user.user_id : "");
  const [notes, setNotes] = useState("");
  const [invPending, setInvPending] = useState(false);
  const [invError, setInvError] = useState("");
  const [invCreated, setInvCreated] = useState<Case | null>(null);

  // Keep ledger filters and investigation writes on the same published run.
  useEffect(() => {
    setDistrictFilter(admin ? "" : (s.rows[0]?.id ?? ""));
    setFacilityFilter("");
    setDrilldown(null);
    setInvCreated(null);
    setInvDistrict(s.rows[0]?.id ?? "");
    setInvError("");
    setPage(1);
  }, [runId]);

  const dateInvalid = Boolean(fromDate && toDate && fromDate > toDate);
  const scopedDistrictIds = admin
    ? s.rows.map((r) => r.id)
    : user.district_ids;

  const facilitiesQuery = useQuery({
    queryKey: [
      "monitor-facilities",
      user.user_id,
      runId,
      districtFilter || scopedDistrictIds.join(","),
    ],
    enabled: Boolean(runId && (districtFilter || scopedDistrictIds.length)),
    queryFn: async ({ signal }): Promise<Facility[]> => {
      if (mock) return mockPortal.getFacilities(user, districtFilter || undefined);
      const targets = districtFilter ? [districtFilter] : scopedDistrictIds;
      const all = await Promise.all(
        targets.map((d) =>
          fetchAllFacilitiesForDistrict(runId, d, runId === s.run ? s.pin : null, signal),
        ),
      );
      return all.flat();
    },
  });

  const schedulesQuery = useQuery({
    queryKey: [
      "monitor-schedules",
      user.user_id,
      runId,
      districtFilter,
      facilityFilter,
      channelFilter,
      statusFilter,
      fromDate,
      toDate,
      page,
    ],
    enabled: Boolean(runId && !dateInvalid),
    queryFn: ({ signal }) => {
      const q = {
        simulation_run_id: runId,
        district_id: districtFilter || undefined,
        facility_id: facilityFilter || undefined,
        channel: channelFilter || undefined,
        status: statusFilter || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        page,
        limit: 20,
      };
      return mock
        ? Promise.resolve(mockPortal.listSchedules(user, q))
        : fetchSchedules(q, signal);
    },
  });

  const countsQuery = useQuery({
    queryKey: [
      "monitor-counts",
      user.user_id,
      runId,
      districtFilter,
      facilityFilter,
      channelFilter,
      fromDate,
      toDate,
    ],
    enabled: Boolean(runId && !dateInvalid),
    queryFn: async ({ signal }) => {
      const base = {
        simulation_run_id: runId,
        district_id: districtFilter || undefined,
        facility_id: facilityFilter || undefined,
        channel: channelFilter || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        limit: 1,
        page: 1,
      };
      const entries = await Promise.all(
        MONITOR_STATUSES.map(async ({ status }) => {
          const res = mock
            ? mockPortal.listSchedules(user, { ...base, status })
            : await fetchSchedules({ ...base, status }, signal);
          return [status, res.meta.total ?? res.data.length] as const;
        }),
      );
      return Object.fromEntries(entries) as Record<ScheduleStatus, number>;
    },
  });

  const drillHistoryQuery = useQuery({
    queryKey: [
      "monitor-drill-history",
      user.user_id,
      runId,
      drilldown?.report_id,
      drillOutcome,
    ],
    enabled: Boolean(runId && drilldown),
    queryFn: ({ signal }) => {
      const q = {
        simulation_run_id: runId,
        report_id: drilldown!.report_id,
        outcome: drillOutcome,
        limit: 50,
        page: 1,
      };
      return mock
        ? Promise.resolve(mockPortal.listHistory(user, q))
        : fetchHistory(q, signal);
    },
  });

  async function openStandaloneInvestigation(e: React.FormEvent) {
    e.preventDefault();
    if (invPending || !invDistrict || !assignee.trim() || !notes.trim()) return;
    if (
      !window.confirm(
        `Create human-led investigation for ${name(invDistrict)} assigned to ${assignee}?`,
      )
    ) {
      return;
    }
    setInvPending(true);
    setInvError("");
    try {
      const body = {
        simulation_run_id: s.run,
        inference_run_id: s.pin,
        district_id: invDistrict,
        assigned_user_id: assignee.trim(),
        alert_id: null,
        notes: notes.trim(),
      };
      const created: Case = mock
        ? {
            ...body,
            investigation_id: "INV-" + (143 + cases.length),
            version: 1,
            status: "open",
            reviews: [],
          }
        : await post<Case>("investigation/plan", body);
      set({ cases: [created, ...cases] });
      setInvCreated(created);
      setNotes("");
      await queryClient.invalidateQueries({ queryKey: ["investigations"] });
    } catch (err) {
      const e2 = err as ApiClientError;
      setInvError(e2.message || String(err));
    } finally {
      setInvPending(false);
    }
  }

  const rows = schedulesQuery.data?.data ?? [];
  const total = schedulesQuery.data?.meta.total ?? rows.length;
  const counts = countsQuery.data;
  const facilities = facilitiesQuery.data ?? [];

  return (
    <>
      <div className="row">
        <div>
          <h1>Reporting Monitor</h1>
          <small>
            Live facility reporting ledger vs published analytical snapshot · Scoped to{" "}
            {admin ? "all run districts" : user.district_ids.join(", ")}.
          </small>
        </div>
        <label className="control">
          <span>Monitor run</span>
          <select
            aria-label="Monitor run"
            value={runId}
            disabled={busy || invPending}
            onChange={(e) => {
              if (mock) setMockRunId(e.target.value);
              else {
                const next = runs.find((r) => r.simulation_run_id === e.target.value);
                if (next) choose(next, next.current_as_of_timestamp ? dateIST(next.current_as_of_timestamp) : next.start_date);
              }
            }}
          >
            {runs.map((r) => (
              <option key={r.simulation_run_id} value={r.simulation_run_id}>
                {r.simulation_run_id} ({r.data_mode})
              </option>
            ))}
            {mock && !runs.some((r) => r.simulation_run_id === "run_portal") && (
              <option value="run_portal">run_portal (mock)</option>
            )}
          </select>
        </label>
      </div>

      <div className="panel" role="status">
        <b>Live ledger vs published analytics</b>
        <small>
          Schedules and receipts below reflect the <b>current reporting ledger</b>
          {rows[0]?.clock ? ` (clock: ${formatIST(rows[0].clock)})` : ""}. Published
          dashboard analytics remain pinned to <b>{s.pin}</b> as of{" "}
          <b>{formatIST(s.asOf)}</b> until a state admin publishes a new replay snapshot.
        </small>
      </div>

      <div className="tiles">
        {MONITOR_STATUSES.map(({ status, label }) => (
          <Metric
            key={status}
            title={label}
            value={counts ? fmt(counts[status]) : "…"}
            note={districtFilter || "In-scope"}
          />
        ))}
      </div>

      <Panel title="Schedule & site status">
        <div className="row filters">
          <label className="control">
            <span>District</span>
            <select
              aria-label="Monitor district"
              value={districtFilter}
              onChange={(e) => {
                setDistrictFilter(e.target.value);
                setFacilityFilter("");
                setPage(1);
              }}
            >
              {admin && <option value="">All districts</option>}
              {(admin ? s.rows.map((r) => r.id) : user.district_ids).map((id) => (
                <option key={id} value={id}>
                  {name(id)} ({id})
                </option>
              ))}
            </select>
          </label>
          <label className="control">
            <span>Facility</span>
            <select
              aria-label="Monitor facility"
              value={facilityFilter}
              onChange={(e) => {
                setFacilityFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All facilities</option>
              {facilities.map((f) => (
                <option key={f.facility_id} value={f.facility_id}>
                  {f.name} ({f.facility_id})
                </option>
              ))}
            </select>
          </label>
          <label className="control">
            <span>Channel</span>
            <select
              aria-label="Monitor channel"
              value={channelFilter}
              onChange={(e) => {
                setChannelFilter(e.target.value as ReportChannel | "");
                setPage(1);
              }}
            >
              <option value="">All channels</option>
              <option value="hospital">hospital</option>
              <option value="resources">resources</option>
              <option value="lab">lab</option>
            </select>
          </label>
          <label className="control">
            <span>Status</span>
            <select
              aria-label="Monitor status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ScheduleStatus | "");
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {MONITOR_STATUSES.map((t) => (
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
              aria-label="Monitor from"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="control">
            <span>To</span>
            <input
              type="date"
              aria-label="Monitor to"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </label>
        </div>

        {dateInvalid && (
          <p role="alert" className="warning">
            Start date cannot be after end date.
          </p>
        )}
        {schedulesQuery.error && (
          <p role="alert" className="warning">
            {String(schedulesQuery.error)}
          </p>
        )}

        {!schedulesQuery.isLoading && rows.length === 0 ? (
          <Empty>No matching reporting obligations in scope.</Empty>
        ) : (
          <div className="scroll">
            <table aria-label="Monitoring schedules">
              <thead>
                <tr>
                  <th>Report ID</th>
                  <th>Facility</th>
                  <th>District</th>
                  <th>Channel</th>
                  <th>Period</th>
                  <th>Status</th>
                  <th>Rev</th>
                  <th>Due (IST)</th>
                  <th>Inspect</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.report_id}>
                    <td>{row.report_id}</td>
                    <td>{row.facility_id}</td>
                    <td>{name(row.district_id)}</td>
                    <td>{row.channel}</td>
                    <td>{row.period_end}</td>
                    <td>
                      <div className="actions">
                        <Badge value={row.status} />
                        {row.late && <Badge value="late" />}
                      </div>
                    </td>
                    <td>{row.latest_revision}</td>
                    <td>{formatIST(row.due_at)}</td>
                    <td>
                      <button
                        type="button"
                        className={
                          drilldown?.report_id === row.report_id
                            ? "primary"
                            : "control"
                        }
                        onClick={() => setDrilldown(row)}
                      >
                        Receipts
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="pager">
          <small>
            {total} schedules · page {page} of {Math.max(1, Math.ceil(total / 20))}
          </small>
          <button
            type="button"
            className="control"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="control"
            disabled={page * 20 >= total}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </Panel>

      <div className="pair">
        <Panel
          title={
            drilldown
              ? `Receipt drill-down · ${drilldown.report_id}`
              : "Receipt drill-down"
          }
        >
          {!drilldown ? (
            <Empty>
              Select Receipts on any obligation row to inspect accepted revisions and rejected attempts.
            </Empty>
          ) : (
            <>
              <div className="actions">
                <button
                  type="button"
                  className={drillOutcome === "accepted" ? "primary" : "control"}
                  onClick={() => setDrillOutcome("accepted")}
                >
                  Accepted revisions
                </button>
                <button
                  type="button"
                  className={drillOutcome === "rejected" ? "primary" : "control"}
                  onClick={() => setDrillOutcome("rejected")}
                >
                  Rejected attempts
                </button>
              </div>
              {drillHistoryQuery.error && (
                <p role="alert" className="warning">
                  {String(drillHistoryQuery.error)}
                </p>
              )}
              {(drillHistoryQuery.data?.data ?? []).length === 0 ? (
                <Empty>No {drillOutcome} events recorded for this schedule.</Empty>
              ) : drillOutcome === "accepted" ? (
                <div className="stack">
                  {(drillHistoryQuery.data!.data as ReportReceipt[]).map((rec) => (
                    <div key={`${rec.report_id}-${rec.revision}`} className="review">
                      <div className="row">
                        <b>
                          Rev {rec.revision} · {rec.source}
                        </b>
                        <div className="actions">
                          <Badge value={rec.acceptance_status} />
                          {rec.late && <Badge value="late" />}
                          {rec.partial && <Badge value="partial" />}
                          {rec.is_nil && <Badge value="nil" />}
                        </div>
                      </div>
                      <small>
                        Submitted: {formatIST(rec.submitted_at)} · Accepted:{" "}
                        {rec.accepted_at ? formatIST(rec.accepted_at) : "—"}
                      </small>
                      {rec.warnings.length > 0 && (
                        <small>Warnings: {rec.warnings.join(", ")}</small>
                      )}
                      {rec.positivity != null && (
                        <small>Positivity: {pct(rec.positivity)}</small>
                      )}
                      {rec.payload && (
                        <small>
                          {Object.entries(rec.payload)
                            .map(([k, v]) => `${k}: ${v ?? "null"}`)
                            .join(" · ")}
                        </small>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="stack">
                  {(drillHistoryQuery.data!.data as RejectedAttempt[]).map((rej, i) => (
                    <div key={`${rej.request_id}-${i}`} className="review">
                      <b>
                        Attempted Rev {rej.revision ?? "—"} · {rej.reason}
                      </b>
                      <small>
                        Recorded: {formatIST(rej.recorded_at)} · Request ID:{" "}
                        {rej.request_id}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </Panel>

        <Panel title="Start officer-led investigation (no alert required)">
          <small>
            Opens an investigation directly from reporting evidence pinned to{" "}
            <b>{s.run}</b> / <b>{s.pin}</b> with <code>alert_id = null</code>.
          </small>
          <form className="stack" onSubmit={openStandaloneInvestigation}>
            <label>
              <span>District</span>
              <select
                aria-label="Investigation district"
                value={invDistrict}
                onChange={(e) => setInvDistrict(e.target.value)}
              >
                {(admin ? s.rows.map((r) => r.id) : user.district_ids).map((id) => (
                  <option key={id} value={id}>
                    {name(id)} ({id})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Assigned officer ID</span>
              <input
                required
                aria-label="Investigation assignee"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              />
            </label>
            <label>
              <span>Observation & reporting notes</span>
              <textarea
                required
                maxLength={2000}
                aria-label="Investigation notes"
                placeholder="Explain reporting completeness, fever visits, positivity, or bed capacity observations…"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            {invError && (
              <p role="alert" className="warning">
                {invError}
              </p>
            )}
            {invCreated && (
              <div role="status" className="panel">
                <b>
                  Created {invCreated.investigation_id} ({invCreated.status}) · No alert linked
                </b>
                <Link to={"/bridge?case=" + encodeURIComponent(invCreated.investigation_id)} className="link">
                  Open & review in Bridge →
                </Link>
              </div>
            )}
            <button type="submit" className="primary" disabled={invPending}>
              {invPending ? "Creating…" : "Create standalone investigation"}
            </button>
          </form>
        </Panel>
      </div>
    </>
  );
}
