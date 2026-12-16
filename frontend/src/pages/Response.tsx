import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useSpace, useView } from "@/store/view";
import { get, post } from "@/services/api";
import { Panel, Table, cell, Badge, Empty, Metric } from "@/components/Common";
import { fmt, peak, type Case, type Plan } from "@/model";
import { DistrictLink } from "./Command";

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
  const { s, d, mock, canWrite, admin, name } = useSpace(),
    { plan, set, days } = useView();
  const { execute, error, pending } = useAction();
  const [extra, adjust] = useState(3),
    [stock, supply] = useState(12),
    [reserve, protect] = useState(3);
  const [comparison, show] = useState<Scenario>();
  const pin = { simulation_run_id: s.run, inference_run_id: s.pin };
  const unavailable = Object.entries(s.engines).some(
    ([k, v]) =>
      ["shield", "horizon"].includes(k.toLowerCase()) && v === "unavailable",
  );
  const gap = peak(d, "staff", days)?.gap;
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
          set({ plan: { ...r, version: 1 } });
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
        <div className="warning">
          Planning is unavailable for this snapshot.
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
          {canWrite && (
            <button
              className="primary"
              disabled={
                pending || unavailable || extra < 0 || !Number.isInteger(extra)
              }
              onClick={evaluate}
            >
              Compare scenario
            </button>
          )}
          {comparison && (
            <>
              <Table
                label="Scenario"
                head={["Measure", "Before", "After"]}
                body={Object.keys(comparison.result).map((k) => [
                  k,
                  String(comparison.baseline[k] ?? "—"),
                  String(comparison.result[k] ?? "—"),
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
            Physical beds remain fixed. Source districts and delivery tracking
            are unavailable in v1.
          </p>
          {admin ? (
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
            <Link to="/bridge" className="link">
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
  const [params] = useSearchParams(),
    alert =
      s.alerts.find(
        (a) => a.alert_id === params.get("alert") && a.district_id === d.id,
      ) ?? s.alerts.find((a) => a.district_id === d.id);
  const { pending, error, execute } = useAction();
  const [selected, pick] = useState(""),
    [reason, write] = useState("");
  const { register, handleSubmit, reset } = useForm<{
    assigned_user_id: string;
    notes: string;
  }>({ defaultValues: { assigned_user_id: user.user_id } });
  const pin = { simulation_run_id: s.run, inference_run_id: s.pin };
  const queue = cases.filter((c) => rows.some((r) => r.id === c.district_id));
  const target = queue.find((c) => c.investigation_id === selected) ?? queue[0];
  const detail = useQuery({
    queryKey: ["review", s.pin, target?.investigation_id, target?.version],
    enabled: !!target && !mock,
    queryFn: ({ signal }) =>
      get<Case>("investigations/" + target.investigation_id, pin, signal),
  });
  const info = mock ? target : detail.data;
  const create = handleSubmit((fields) =>
    execute(
      "Assign this investigation to " + fields.assigned_user_id + "?",
      async () => {
        const body = {
          ...pin,
          ...fields,
          district_id: d.id,
          alert_id: alert?.alert_id ?? null,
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
        reset();
      },
    ),
  );
  function decide(decision: string, allocation = false) {
    const id = allocation ? plan!.plan_id : target.investigation_id;
    execute(
      "Record “" + decision.replaceAll("_", " ") + "” for " + id + "?",
      async () => {
        const version = allocation ? plan!.version : target.version;
        const next: Record<string, string> = {
          investigate: "investigating",
          confirm: "confirmed",
          reject: "rejected",
          approve: "approved",
          reopen: "investigating",
          request_information: "insufficient_evidence",
          note: target?.status,
        };
        const r = mock
          ? { version: version + 1, status: next[decision] }
          : await post<{ status: string; version: number }>("reviews", {
              ...pin,
              target_type: allocation ? "allocation_plan" : "investigation",
              target_id: id,
              decision,
              reason: reason.trim(),
              expected_version: version,
            });
        if (allocation)
          set({ plan: { ...plan!, version: r.version, status: r.status } });
        else
          set({
            cases: cases.map((c) =>
              c !== target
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
      },
    );
  }
  const decisions = (items: string[], allocation = false) => (
    <div className="actions">
      {items.map((x) => (
        <button
          className="control"
          key={x}
          disabled={pending || !reason.trim()}
          onClick={() => decide(x, allocation)}
        >
          {x.replaceAll("_", " ")}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <h1>Investigations & response</h1>
      <Panel title="Investigation queue">
        <Table
          label="Investigations"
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
            c.alert_id,
            c.assigned_user_id,
            s.alerts.find((a) => a.alert_id === c.alert_id)?.level ?? null,
            cell(c.status, <Badge value={c.status} />),
            c.version,
          ])}
        />
      </Panel>
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <div className="pair">
        <Panel title="Review history">
          {detail.error && <p>{detail.error.message}</p>}
          {target ? (
            <>
              <b>
                {target.investigation_id} · {target.status}
              </b>
              <p>{info?.notes}</p>
              {info?.reviews?.map((r, i) => (
                <div className="review" key={i}>
                  <b>
                    {r.reviewer_id} · {r.decision}
                  </b>
                  <p>{r.reason}</p>
                  <small>{r.reviewed_at}</small>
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
              {target &&
                decisions([
                  ...(transitions[target.status] ?? ["reopen"]),
                  "note",
                ])}
            </>
          )}
          {plan && (
            <>
              <h2>
                {plan.plan_id} · {plan.status}
              </h2>
              <p>
                {plan.allocations.length} destinations · state staff pool ·{" "}
                {plan.constraints.minimum_reserve} reserve
              </p>
              <Link to="/shield">Inspect proposal →</Link>
              {admin &&
                plan.status === "proposed" &&
                decisions(transitions.proposed, true)}
            </>
          )}
        </Panel>
        <Panel title="New investigation">
          <p>
            {d.name} · {alert?.alert_id ?? "No linked alert"}
          </p>
          {canWrite ? (
            <form className="stack" onSubmit={create}>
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
          <p>
            Reassignment, delivery and proposal edits require backend
            extensions. Approving a proposal does not dispatch resources.
          </p>
        </Panel>
      </div>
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
