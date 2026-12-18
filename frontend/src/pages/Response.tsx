import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useSpace, useView } from "@/store/view";
import {
  fetchBridgeAudit,
  fetchBridgeProgress,
  get,
  getEnvelope,
  post,
} from "@/services/api";
import { Panel, Table, cell, Badge, Empty, Metric } from "@/components/Common";
import { fmt, formatIST, peak, type Case, type Plan } from "@/model";
import { hasPermission } from "@/permissions";
import { DistrictLink } from "./Command";

const scenarioValue = (v: unknown) => typeof v === "number" ? v : String(v ?? "—");
type Scenario = {
  baseline: Record<string, unknown>;
  result: Record<string, unknown>;
  limitations: string[];
};

const transitions: Record<string, string[]> = {
  open: ["investigate"],
  investigating: ["request_information", "confirm", "reject"],
  proposed: ["approve", "reject"],
};

function useAction() {
  const [error, fail] = useState(""),
    [pending, wait] = useState(false);
  async function execute(message: string, job: () => Promise<void>) {
    if (pending || !window.confirm(message)) return;
    wait(true);
    fail("");
    try {
      await job();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return { execute, pending, error };
}

function Shield() {
  const { s, d, user, mock, name } = useSpace(),
    { plan, set, days } = useView();
  const { execute, error, pending } = useAction();
  const [extra, adjust] = useState(3),
    [stock, supply] = useState(12),
    [reserve, protect] = useState(3);
  const [comparison, show] = useState<Scenario>();
  const pin = { simulation_run_id: s.run, inference_run_id: s.pin };
  const unavailableEngines = Object.entries(s.engines).filter(
    ([k, v]) => ["shield", "horizon"].includes(k.toLowerCase()) && v === "unavailable",
  );
  const unavailable = unavailableEngines.length > 0;
  const unavailableReason = unavailableEngines
    .map(([k]) => `${k}: ${s.engineReasons?.[k] ?? "unavailable"}`)
    .join(" · ");

  const canSimulate = hasPermission(user, "planning:simulate");
  const canAllocate = hasPermission(user, "planning:allocate");
  const gap = peak(d, "staff", days)?.gap;
  const detailLoadedRows = s.rows.filter((r) => r.detailLoaded !== false);

  const evaluate = () =>
    execute("Run this staffing scenario for " + d.name + "?", async () => {
      if (mock) {
        if (gap == null) throw Error("No staffing forecast");
        show({
          baseline: { staff_gap: gap },
          result: { staff_gap: Math.max(0, gap - extra) },
          limitations: ["Conditional illustration. Capacity changes only."],
        });
      } else
        show(
          await post<Scenario>("simulate", {
            ...pin,
            district_id: d.id,
            horizon_days: days,
            assumptions: { additional_staff: extra },
          }),
        );
    });

  const propose = () =>
    execute(
      "Submit a state staffing proposal for Bridge review? No staff will be dispatched.",
      async () => {
        if (!mock) {
          const r = await post<Plan>("allocate", {
            ...pin,
            resource_type: "staff",
            available_units: stock,
            minimum_reserve: reserve,
          });
          const saved = { ...r, version: 1 };
          set({ plan: saved });
          try {
            sessionStorage.setItem(
              `epi_plan_${user.user_id}_${s.pin}`,
              saved.plan_id,
            );
          } catch {
            // ignore storage errors
          }
          return;
        }
        let free = stock - reserve;
        const allocations = s.rows.flatMap((r) => {
          const need = Math.ceil(peak(r, "staff")?.gap ?? 0);
          if (!need) return [];
          const qty = Math.min(need, free);
          free -= qty;
          return [
            {
              district_id: r.id,
              requested_units: need,
              allocated_units: qty,
              unmet_units: need - qty,
            },
          ];
        });
        if (!allocations.length) throw Error("No available demand gaps");
        set({
          plan: {
            plan_id: "DEMO-" + s.pin,
            version: 1,
            status: "proposed",
            constraints: { available_units: stock, minimum_reserve: reserve },
            allocations,
          },
        });
      },
    );

  return (
    <>
      <h1>Resource planning</h1>
      {unavailable && (
        <div className="warning" role="status">
          Planning is unavailable for this snapshot ({unavailableReason}).
        </div>
      )}
      <div className="tiles">
        {[
          ["Physical beds", d.physical],
          ["Operational beds", d.operational],
          ["Staffed beds", d.beds],
          ["Peak staff gap", gap],
        ].map(([label, n]) => (
          <Metric
            key={label}
            title={String(label)}
            value={fmt(n as number)}
            note={d.name}
          />
        ))}
      </div>
      <div className="pair">
        <Panel title="What if staffing increases?">
          <p>
            {d.name} · {days}-day horizon
          </p>
          <label>
            Additional staff
            <input
              type="number"
              min={0}
              value={extra}
              onChange={(e) => {
                show(undefined);
                adjust(+e.target.value);
              }}
            />
          </label>
          {canSimulate ? (
            <button
              className="primary"
              disabled={
                pending || unavailable || extra < 0 || !Number.isInteger(extra)
              }
              title={
                unavailable
                  ? `Scenario comparison disabled: ${unavailableReason}`
                  : "Evaluate additional staff scenario"
              }
              onClick={evaluate}
            >
              Compare scenario
            </button>
          ) : (
            <small>Officer or state admin role required to evaluate scenarios.</small>
          )}
          {comparison && (
            <>
              <Table
                label="Scenario"
                head={["Measure", "Before", "After"]}
                body={Object.keys(comparison.result).map((k) => [
                  k,
                  scenarioValue(comparison.baseline[k]),
                  scenarioValue(comparison.result[k]),
                ])}
              />
              <p>{comparison.limitations.join(" ")}</p>
            </>
          )}
        </Panel>
        <Panel title="State staffing reserve">
          <div className="pair">
            <label>
              Available units
              <input
                type="number"
                min={0}
                value={stock}
                onChange={(e) => supply(+e.target.value)}
              />
            </label>
            <label>
              Minimum reserve
              <input
                type="number"
                min={0}
                value={reserve}
                onChange={(e) => protect(+e.target.value)}
              />
            </label>
          </div>
          <p>
            State pool · {Math.max(0, stock - reserve)} deployable staff.
            Physical beds remain fixed. Approval and dispatch require explicit human review in Bridge.
          </p>
          {canAllocate ? (
            <button
              className="primary"
              disabled={
                pending ||
                unavailable ||
                reserve > stock ||
                reserve < 0 ||
                ![reserve, stock].every(Number.isInteger) ||
                plan?.status === "proposed"
              }
              title={
                unavailable
                  ? `Allocation disabled: ${unavailableReason}`
                  : plan?.status === "proposed"
                    ? "Review or revise existing proposed plan in Bridge"
                    : "Create staffing proposal for human review"
              }
              onClick={propose}
            >
              Submit for review
            </button>
          ) : (
            <small>State admin required to propose allocations.</small>
          )}
        </Panel>
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {plan && (
        <Panel
          title="Allocation proposal"
          action={
            <Link to={"/bridge?plan=" + encodeURIComponent(plan.plan_id)} className="link">
              Review in Bridge →
            </Link>
          }
        >
          <p>
            {plan.plan_id} · {plan.status} · {plan.constraints.available_units}{" "}
            available · {plan.constraints.minimum_reserve} reserved
          </p>
          <Table
            label="Allocation"
            head={["Destination", "Requested", "Proposed", "Unmet"]}
            body={plan.allocations.map((r) => [
              name(r.district_id),
              r.requested_units,
              r.allocated_units,
              r.unmet_units,
            ])}
          />
        </Panel>
      )}
      <Panel title="Projected resource pressure">
        <Table
          label="Pressure"
          partialNote={
            detailLoadedRows.length < s.rows.length
              ? `Partial district demands: ${detailLoadedRows.length} of ${s.rows.length} districts loaded.`
              : undefined
          }
          head={["District", "Staff demand", "Capacity", "Shortage", "Bed gap"]}
          body={s.rows.map((r) => {
            const p = peak(r, "staff");
            return [
              cell(r.name, <DistrictLink d={r} />),
              fmt(p?.projected_demand),
              fmt(p?.available_capacity),
              fmt(p?.gap),
              fmt(peak(r)?.gap),
            ];
          })}
        />
      </Panel>
    </>
  );
}

function Bridge() {
  const { s, d, user, name, mock, canWrite, admin, rows } = useSpace(),
    { cases, set, plan } = useView();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const districtAlerts = s.alerts.filter((a) => a.district_id === d.id);
  const initialAlert =
    params.get("alert") &&
    districtAlerts.some((a) => a.alert_id === params.get("alert"))
      ? params.get("alert")!
      : "";
  const [selectedAlertId, setSelectedAlertId] = useState<string>(initialAlert);
  const { pending, error, execute } = useAction();
  const selected = params.get("case") ?? "";
  function pick(id: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("case", id);
      return next;
    }, { replace: true });
  }
  const [reason, write] = useState("");
  const [casePage, setCasePage] = useState(1);
  const [reassignUser, setReassignUser] = useState("");
  const [reassignReason, setReassignReason] = useState("");

  // Bridge allocation plan state (tracks active plan across reload when stored in sessionStorage or query)
  const storedPlanId = (() => {
    try {
      return sessionStorage.getItem(`epi_plan_${user.user_id}_${s.pin}`) || "";
    } catch {
      return "";
    }
  })();
  const [planIdInput, setPlanIdInput] = useState(
    params.get("plan") || plan?.plan_id || storedPlanId,
  );
  const [activePlanId, setActivePlanId] = useState(
    params.get("plan") || plan?.plan_id || storedPlanId,
  );
  const [planReason, setPlanReason] = useState("");
  const [movementDistrict, setMovementDistrict] = useState(d.id);
  const [movementUnits, setMovementUnits] = useState(1);
  const [reviseDraft, setReviseDraft] = useState<Record<string, number>>({});
  const [auditPage, setAuditPage] = useState(1);

  useEffect(() => {
    if (plan?.plan_id) {
      setActivePlanId(plan.plan_id);
      setPlanIdInput(plan.plan_id);
    }
  }, [plan?.plan_id]);

  useEffect(() => {
    setSelectedAlertId(initialAlert);
  }, [d.id, initialAlert]);

  const { register, handleSubmit, reset } = useForm<{
    assigned_user_id: string;
    notes: string;
  }>({ defaultValues: { assigned_user_id: user.role === "district_officer" ? user.user_id : "" } });

  const pin = { simulation_run_id: s.run, inference_run_id: s.pin };

  // Server-paginated investigations queue when beyond initial 50
  const casesPageQuery = useQuery({
    queryKey: ["bridge-cases", user.user_id, s.run, s.pin, casePage],
    enabled: !mock && hasPermission(user, "investigations:read"),
    queryFn: ({ signal }) =>
      getEnvelope<Case[]>(
        "investigations",
        { ...pin, page: casePage, limit: 50 },
        signal,
      ),
  });

  const allCases = mock ? cases : (casesPageQuery.data?.data ?? cases);
  const totalCases = mock
    ? cases.length
    : (casesPageQuery.data?.meta.total ?? s.casesTotal ?? allCases.length);

  const queue = allCases.filter((c) => rows.some((r) => r.id === c.district_id));
  const queuedTarget = selected
    ? queue.find((c) => c.investigation_id === selected)
    : queue[0];
  const targetId = selected || queuedTarget?.investigation_id;
  const detail = useQuery({
    queryKey: ["review", user.user_id, s.run, s.pin, targetId, queuedTarget?.version],
    enabled: !!targetId && !mock,
    queryFn: ({ signal }) =>
      get<Case>("investigations/" + targetId!, pin, signal),
  });
  // A deep-linked case may not appear on the current server page.
  // Never silently select another case if the requested ID is unavailable.
  const target = queuedTarget ?? (!mock && detail.data?.investigation_id === targetId ? detail.data : undefined);
  const info = mock ? target : detail.data;

  const caseAuditQuery = useQuery({
    queryKey: ["bridge-case-audit", user.user_id, s.run, s.pin, target?.investigation_id, auditPage],
    enabled: Boolean(!mock && target),
    queryFn: ({ signal }) =>
      fetchBridgeAudit(
        {
          ...pin,
          target_type: "investigation",
          target_id: target!.investigation_id,
          page: auditPage,
          limit: 20,
        },
        signal,
      ),
  });

  const planProgressQuery = useQuery({
    queryKey: ["bridge-plan-progress", user.user_id, s.run, s.pin, activePlanId],
    enabled: Boolean(!mock && activePlanId),
    queryFn: ({ signal }) =>
      fetchBridgeProgress({ ...pin, target_id: activePlanId }, signal),
  });

  const planProgress = planProgressQuery.data?.data;

  useEffect(() => {
    if (planProgress) {
      setReviseDraft(
        Object.fromEntries(
          planProgress.allocations.map((a) => [a.district_id, a.allocated_units]),
        ),
      );
      if (!planProgress.allocations.some((a) => a.district_id === movementDistrict)) {
        setMovementDistrict(planProgress.allocations[0]?.district_id ?? d.id);
      }
    }
  }, [planProgress?.target_id, planProgress?.version]);

  const create = handleSubmit((fields) =>
    execute(
      "Assign this investigation to " + fields.assigned_user_id + "?",
      async () => {
        const body = {
          ...pin,
          ...fields,
          district_id: d.id,
          alert_id: selectedAlertId || null,
        };
        const result = mock
          ? {
              ...body,
              investigation_id: "INV-" + (143 + cases.length),
              version: 1,
              status: "open",
              reviews: [],
            }
          : await post<Case>("investigation/plan", body);
        set({ cases: [result, ...cases] });
        pick(result.investigation_id);
        reset({ assigned_user_id: user.role === "district_officer" ? user.user_id : "", notes: "" });
        if (!mock) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["bridge-cases"] }),
            queryClient.invalidateQueries({ queryKey: ["snapshot-panels"] }),
          ]);
        }
      },
    ),
  );

  function decide(decision: string, allocation = false) {
    const decisionReason = allocation && !mock ? planReason : reason;
    const id = allocation
      ? (planProgress?.target_id ?? plan!.plan_id)
      : target!.investigation_id;
    execute(
      "Record “" + decision.replaceAll("_", " ") + "” for " + id + "?",
      async () => {
        const version = allocation
          ? (planProgress?.version ?? plan!.version)
          : target!.version;
        const next: Record<string, string> = {
          investigate: "investigating",
          confirm: "confirmed",
          reject: "rejected",
          approve: "approved",
          reopen: "investigating",
          request_information: "insufficient_evidence",
          note: target?.status ?? "open",
        };
        const r = mock
          ? { version: version + 1, status: next[decision] }
          : await post<{ status: string; version: number }>("reviews", {
              ...pin,
              target_type: allocation ? "allocation_plan" : "investigation",
              target_id: id,
              decision,
              reason: decisionReason.trim(),
              expected_version: version,
            });
        if (allocation) {
          if (plan) set({ plan: { ...plan, version: r.version, status: r.status } });
          if (mock) write("");
          else setPlanReason("");
          await queryClient.invalidateQueries({ queryKey: ["bridge-plan-progress"] });
        } else {
          set({
            cases: cases.map((c) =>
              c.investigation_id !== target!.investigation_id
                ? c
                : {
                    ...c,
                    status: r.status,
                    version: r.version,
                    reviews: [
                      ...(c.reviews ?? []),
                      {
                        reason,
                        reviewer_id: user.user_id,
                        decision,
                        reviewed_at: s.asOf,
                      },
                    ],
                  },
            ),
          });
          write("");
          if (!mock) {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["bridge-cases"] }),
              queryClient.invalidateQueries({ queryKey: ["review"] }),
              queryClient.invalidateQueries({ queryKey: ["bridge-case-audit"] }),
              queryClient.invalidateQueries({ queryKey: ["snapshot-panels"] }),
            ]);
          }
        }
      },
    );
  }

  function reassignCase() {
    if (!target || !reassignUser.trim() || !reassignReason.trim()) return;
    execute(
      `Reassign ${target.investigation_id} to ${reassignUser.trim()}?`,
      async () => {
        if (!mock) {
          await post("bridge/reassign", {
            ...pin,
            target_id: target.investigation_id,
            expected_version: target.version,
            assigned_user_id: reassignUser.trim(),
            reason: reassignReason.trim(),
          });
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["bridge-cases"] }),
            queryClient.invalidateQueries({ queryKey: ["review"] }),
            queryClient.invalidateQueries({ queryKey: ["bridge-case-audit"] }),
          ]);
        } else {
          set({
            cases: cases.map((c) =>
              c.investigation_id === target.investigation_id
                ? {
                    ...c,
                    assigned_user_id: reassignUser.trim(),
                    version: c.version + 1,
                  }
                : c,
            ),
          });
        }
        setReassignUser("");
        setReassignReason("");
      },
    );
  }

  function revisePlan() {
    if (!planProgress || !planReason.trim()) return;
    execute(`Revise allocation plan ${planProgress.target_id}?`, async () => {
      await post("bridge/revise", {
        ...pin,
        target_id: planProgress.target_id,
        expected_version: planProgress.version,
        reason: planReason.trim(),
        allocations: planProgress.allocations.map((a) => ({
          district_id: a.district_id,
          allocated_units: reviseDraft[a.district_id] ?? a.allocated_units,
        })),
      });
      setPlanReason("");
      await queryClient.invalidateQueries({ queryKey: ["bridge-plan-progress"] });
    });
  }

  function moveUnits(kind: "dispatch" | "receive") {
    if (!planProgress || !planReason.trim() || movementUnits < 1) return;
    execute(
      `${kind === "dispatch" ? "Dispatch" : "Confirm receipt of"} ${movementUnits} units for ${movementDistrict}?`,
      async () => {
        await post(`bridge/${kind}`, {
          ...pin,
          target_id: planProgress.target_id,
          expected_version: planProgress.version,
          district_id: movementDistrict,
          units: movementUnits,
          reason: planReason.trim(),
        });
        setPlanReason("");
        await queryClient.invalidateQueries({ queryKey: ["bridge-plan-progress"] });
      },
    );
  }

  const decisions = (items: string[], allocation = false) => (
    <div className="actions">
      {items.map((x) => (
        <button
          className="control"
          key={x}
          disabled={pending || !(allocation && !mock ? planReason : reason).trim()}
          onClick={() => decide(x, allocation)}
        >
          {x.replaceAll("_", " ")}
        </button>
      ))}
    </div>
  );

  const canReceive = hasPermission(user, "bridge:receive");
  const canManagePlan = hasPermission(user, "bridge:plan_manage");

  return (
    <>
      <h1>Investigations & response</h1>
      <Panel
        title={`Investigation queue (${totalCases} total)`}
        action={
          !mock ? (
            <button
              type="button"
              className="control"
              onClick={() =>
                queryClient.invalidateQueries({ queryKey: ["bridge-cases"] })
              }
            >
              Refresh queue
            </button>
          ) : undefined
        }
      >
        <Table
          label="Investigations"
          partialNote={
            totalCases > allCases.length
              ? `Server page ${casePage}: showing ${allCases.length} of ${totalCases} investigations.`
              : undefined
          }
          head={[
            "Case",
            "District",
            "Alert",
            "Officer",
            "Severity",
            "Status",
            "Version",
          ]}
          body={queue.map((c) => [
            cell(
              c.investigation_id,
              <button className="link" onClick={() => pick(c.investigation_id)}>
                {c.investigation_id}
              </button>,
            ),
            name(c.district_id),
            c.alert_id ?? "Officer-led (none)",
            c.assigned_user_id,
            s.alerts.find((a) => a.alert_id === c.alert_id)?.level ?? null,
            cell(c.status, <Badge value={c.status} />),
            c.version,
          ])}
        />
        {!mock && totalCases > 50 && (
          <div className="pager">
            <small>
              Server page {casePage} of {Math.max(1, Math.ceil(totalCases / 50))}
            </small>
            <button
              type="button"
              className="control"
              disabled={casePage <= 1}
              onClick={() => setCasePage((p) => Math.max(1, p - 1))}
            >
              Previous server page
            </button>
            <button
              type="button"
              className="control"
              disabled={casePage * 50 >= totalCases}
              onClick={() => setCasePage((p) => p + 1)}
            >
              Next server page
            </button>
          </div>
        )}
      </Panel>

      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}

      <div className="pair">
        <Panel title="Review history & case actions">
          {detail.error && <p>{detail.error.message}</p>}
          {target ? (
            <>
              <b>
                {target.investigation_id} · {target.status} (v{target.version})
              </b>
              <p>{info?.notes}</p>
              {info?.reviews?.map((r, i) => (
                <div className="review" key={i}>
                  <b>
                    {r.reviewer_id} · {r.decision}
                  </b>
                  <p>{r.reason}</p>
                  <small>{formatIST(r.reviewed_at)}</small>
                </div>
              ))}
            </>
          ) : (
            <Empty />
          )}
          {canWrite && (
            <>
              <label>
                Review reason
                <textarea
                  maxLength={2000}
                  value={reason}
                  onChange={(e) => write(e.target.value)}
                />
              </label>
              {target && (
                <>
                  {decisions([
                    ...(transitions[target.status] ?? ["reopen"]),
                    "note",
                  ])}
                  {["open", "investigating"].includes(target.status) && (
                <div className="stack">
                  <h3>Reassign case</h3>
                  <div className="pair">
                    <label>
                      New district officer ID
                      <input
                        aria-label="Reassign officer ID"
                        value={reassignUser}
                        onChange={(e) => setReassignUser(e.target.value)}
                      />
                    </label>
                    <label>
                      Reassignment reason
                      <input
                        aria-label="Reassignment reason"
                        value={reassignReason}
                        onChange={(e) => setReassignReason(e.target.value)}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="control"
                    disabled={
                      pending || !reassignUser.trim() || !reassignReason.trim()
                    }
                    onClick={reassignCase}
                  >
                    Reassign investigation
                  </button>
                </div>
              )}
                </>
              )}
            </>
          )}

          {!mock && target && (caseAuditQuery.data?.data?.length ?? 0) > 0 && (
            <div className="stack">
              <h3>Case audit trail ({caseAuditQuery.data?.meta.total ?? 0})</h3>
              {caseAuditQuery.data!.data.map((ev) => (
                <small key={ev.audit_id}>
                  {formatIST(ev.created_at)} · {ev.action} · {ev.actor_id} · v
                  {ev.version ?? "—"} · {ev.result}
                </small>
              ))}
              {(caseAuditQuery.data?.meta.total ?? 0) > 20 && (
                <div className="pager">
                  <button
                    type="button"
                    className="control"
                    disabled={auditPage <= 1}
                    onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  >
                    Prev audit
                  </button>
                  <button
                    type="button"
                    className="control"
                    disabled={
                      auditPage * 20 >= (caseAuditQuery.data?.meta.total ?? 0)
                    }
                    onClick={() => setAuditPage((p) => p + 1)}
                  >
                    Next audit
                  </button>
                </div>
              )}
            </div>
          )}
        </Panel>

        <Panel title="New investigation">
          <p>
            {d.name} ·{" "}
            {selectedAlertId ? `Linked alert ${selectedAlertId}` : "Officer-led (no alert)"}
          </p>
          {canWrite ? (
            <form className="stack" onSubmit={create}>
              <label>
                Linked Pulse alert (optional)
                <select
                  aria-label="Linked alert"
                  value={selectedAlertId}
                  onChange={(e) => setSelectedAlertId(e.target.value)}
                >
                  <option value="">No linked alert — human-led review</option>
                  {districtAlerts.map((a) => (
                    <option key={a.alert_id} value={a.alert_id}>
                      {a.alert_id} ({a.level} · {a.date})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Assigned officer ID
                <input
                  required
                  {...register("assigned_user_id", {
                    required: true,
                    pattern: /^[A-Za-z0-9_.:-]+$/,
                  })}
                />
              </label>
              <label>
                Review notes
                <textarea
                  required
                  maxLength={2000}
                  {...register("notes", { required: true })}
                />
              </label>
              <button className="primary" disabled={pending}>
                Assign investigation
              </button>
            </form>
          ) : (
            <p>Read only</p>
          )}
          <small>
            Human-led investigations can be opened with or without an automatic Pulse alert.
          </small>
        </Panel>
      </div>

      <Panel
        title="Allocation plans & delivery progress"
        action={
          !mock ? (
            <form
              className="actions"
              onSubmit={(e) => {
                e.preventDefault();
                setActivePlanId(planIdInput.trim());
                if (planIdInput.trim()) {
                  try {
                    sessionStorage.setItem(
                      `epi_plan_${user.user_id}_${s.pin}`,
                      planIdInput.trim(),
                    );
                  } catch {
                    // ignore
                  }
                }
              }}
            >
              <input
                aria-label="Load allocation plan ID"
                placeholder="plan_..."
                value={planIdInput}
                onChange={(e) => setPlanIdInput(e.target.value)}
              />
              <button type="submit" className="control">
                Load plan
              </button>
            </form>
          ) : undefined
        }
      >
        {mock && plan ? (
          <>
            <h2>
              {plan.plan_id} · {plan.status} (v{plan.version})
            </h2>
            <p>
              {plan.allocations.length} destinations · state staff pool ·{" "}
              {plan.constraints.minimum_reserve} reserve
            </p>
            <Link to="/shield">Inspect proposal →</Link>
            {admin && plan.status === "proposed" && (
              <>
                <small className="subtle">
                  Uses the Review reason entered in the investigation panel before approving or rejecting.
                </small>
                {decisions(transitions.proposed, true)}
              </>
            )}
          </>
        ) : !mock && planProgress ? (
          <div className="stack">
            <div className="row">
              <b>
                {planProgress.target_id} · {planProgress.status} (v
                {planProgress.version})
              </b>
              <Badge value={planProgress.progress.replaceAll("_", " ")} />
            </div>
            <Table
              label="Plan progress"
              head={[
                "District",
                "Requested",
                "Allocated",
                "Dispatched",
                "Received",
                "Pending dispatch",
                "In transit",
              ]}
              body={planProgress.allocations.map((a) => [
                name(a.district_id),
                a.requested_units,
                a.allocated_units,
                a.dispatched_units,
                a.received_units,
                a.pending_dispatch,
                a.in_transit,
              ])}
            />
            {(canManagePlan || canReceive) && (
              <div className="stack">
                <label>
                  Action reason
                  <input
                    aria-label="Plan action reason"
                    value={planReason}
                    onChange={(e) => setPlanReason(e.target.value)}
                  />
                </label>
                {canManagePlan && planProgress.status === "proposed" && (
                  <>
                    <div className="actions">
                      {planProgress.allocations.map((a) => (
                        <label key={a.district_id} className="control">
                          <span>{name(a.district_id)}</span>
                          <input
                            type="number"
                            min={0}
                            aria-label={`Revise ${a.district_id}`}
                            value={reviseDraft[a.district_id] ?? a.allocated_units}
                            onChange={(e) =>
                              setReviseDraft((prev) => ({
                                ...prev,
                                [a.district_id]: Number(e.target.value),
                              }))
                            }
                          />
                        </label>
                      ))}
                      <button
                        type="button"
                        className="control"
                        disabled={pending || !planReason.trim()}
                        onClick={revisePlan}
                      >
                        Revise allocations
                      </button>
                    </div>
                    {decisions(transitions.proposed, true)}
                  </>
                )}
                {planProgress.status === "approved" && (
                  <div className="actions">
                    <select
                      aria-label="Movement district"
                      value={movementDistrict}
                      onChange={(e) => setMovementDistrict(e.target.value)}
                    >
                      {planProgress.allocations.map((a) => (
                        <option key={a.district_id} value={a.district_id}>
                          {name(a.district_id)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      aria-label="Movement units"
                      value={movementUnits}
                      onChange={(e) => setMovementUnits(Number(e.target.value))}
                    />
                    {canManagePlan && (
                      <button
                        type="button"
                        className="primary"
                        disabled={pending || !planReason.trim() || movementUnits < 1}
                        onClick={() => moveUnits("dispatch")}
                      >
                        Dispatch units
                      </button>
                    )}
                    {canReceive && (
                      <button
                        type="button"
                        className="primary"
                        disabled={pending || !planReason.trim() || movementUnits < 1}
                        onClick={() => moveUnits("receive")}
                      >
                        Confirm receipt
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <Empty>
            {planProgressQuery.error
              ? String(planProgressQuery.error)
              : "No active allocation proposal in this snapshot. Propose one in Shield or enter a plan ID above."}
          </Empty>
        )}
      </Panel>
    </>
  );
}

export default function Response({ page }: { page: string }) {
  const { s, d } = useSpace();
  return page === "shield" ? (
    <Shield key={s.pin + d.id} />
  ) : (
    <Bridge key={s.pin + d.id} />
  );
}
