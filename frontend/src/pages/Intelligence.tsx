import { candidateCount } from "@/services/coverage";
import { hasMoreAlerts, priorityLabel, comparePriority } from "@/services/pulsePriority";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useSpace, useView } from "@/store/view";
import { Panel, Metric, Table, Empty, Badge, cell } from "@/components/Common";
import { Trend } from "@/components/Trend";
import {
  fmt,
  avg,
  pct,
  short,
  burden,
  peak,
  riskLabel,
  statusNames,
  type District,
  sum,
} from "@/model";
import { fetchFacilitiesPage } from "@/services/api";
import { Alerts, Atlas, DistrictLink } from "./Command";

const districtCell = (d: District) => cell(d.name, <DistrictLink d={d} />);
const badge = (s: string) => cell(s, <Badge value={s} />);

function Pulse() {
  const { rows, s, d } = useSpace(),
    { set, cases } = useView();
  const signals = s.alerts
    .filter((a) => rows.some((x) => x.id === a.district_id))
    .sort(comparePriority);
  const duration = (a: (typeof signals)[number]) =>
    Number(a.evidence.find((e) => e.metric === "consecutive_days")?.value ?? 0);
  const today = d.history.at(-1),
    prior = d.history.at(-2);
  const pulseUnavailable = s.engines.pulse === "unavailable";
  return (
    <>
      {pulseUnavailable && (
        <div role="status" className="warning">
          Pulse detection unavailable for this snapshot
          {s.engineReasons?.pulse ? ` (${s.engineReasons.pulse})` : ""}.
        </div>
      )}
      <div className="tiles">
        <Metric
          title="Candidate alerts"
          value={
            candidateCount(s,rows) ?? "—"
          }
          note={
            hasMoreAlerts(s)
              ? `Showing ${s.alertRowsLoaded ?? s.alerts.length} of ${s.alertsTotal} alert rows`
              : "Human review required"
          }
        />
        <Metric
          title="New today"
          value={
            signals.filter(
              (a) => duration(a) === 1 || (!duration(a) && a.date === s.date),
            ).length
          }
          note="First detection"
        />
        <Metric
          title="Persistent"
          value={signals.filter((a) => duration(a) > 1).length}
          note="Consecutive evidence"
        />
        <Metric
          title={d.name + " · daily change"}
          value={
            today?.cases != null && prior?.cases != null
              ? fmt(today.cases - prior.cases)
              : "—"
          }
          note="Cases vs previous day"
        />
      </div>
      <div className="split">
        <Panel title={d.name + " · anomaly history"}>
          <Trend rows={[d]} kind="pulse" />
          <small>
            {today?.baseline == null
              ? "Baseline and thresholds unavailable for this series."
              : "Prior EWMA · α 0.25. Illustrative threshold. Missing and flagged days do not update the baseline."}
          </small>
        </Panel>
        <Panel title="Priority signals">
          <Alerts pulseOnly limit={4} />
        </Panel>
      </div>
      <Panel title="Candidate ranking">
        <Table
          label="Pulse"
          partialNote={
            hasMoreAlerts(s)
              ? `Partial view: displaying ${s.alertRowsLoaded ?? s.alerts.length} of ${s.alertsTotal} alert rows.`
              : undefined
          }
          head={[
            "District",
            "Priority",
            "Severity",
            "Score",
            "Signal date",
            "Streak",
            "Investigation",
            "Evidence",
          ]}
          body={signals.map((a) => [
            districtCell(rows.find((x) => x.id === a.district_id)!),
            priorityLabel(a),
            badge(a.level),
            a.anomaly_score,
            a.date,
            duration(a) || null,
            cases.find((c) => c.alert_id === a.alert_id)?.status ?? "Unlinked",
            cell(
              "Inspect",
              <button
                className="link"
                onClick={() => set({ alert: a.alert_id })}
              >
                Inspect →
              </button>,
            ),
          ])}
        />
      </Panel>
    </>
  );
}

function Echo() {
  const { rows, d, s, mock, user } = useSpace();
  const [facPage, setFacPage] = useState(1);
  const facLimit = 50;

  useEffect(() => {
    setFacPage(1);
  }, [d.id, s.pin]);

  const facilitiesQuery = useQuery({
    queryKey: ["echo-facilities", user.user_id, s.run, s.pin, d.id, facPage, facLimit],
    enabled: !mock && Boolean(d.id),
    queryFn: ({ signal }) =>
      fetchFacilitiesPage(s.run, d.id, facPage, facLimit, s.pin, signal),
  });

  const facilities = mock
    ? s.facilities.filter((f) => f.district_id === d.id)
    : (facilitiesQuery.data?.data ?? []);
  const facilitiesTotal = mock
    ? facilities.length
    : (facilitiesQuery.data?.meta.total ?? facilities.length);

  const matrix = facilities.filter((f) => f.states);
  const states = matrix.flatMap((f) => f.states ?? []);
  const delays = matrix
    .flatMap((f) => f.delays ?? [])
    .filter((x) => x != null && x > 0);
  const detailLoaded = rows.filter((r) => r.detailLoaded !== false);

  return (
    <>
      <div className="tiles">
        <Metric
          title="Completeness"
          note={
            detailLoaded.length < rows.length
              ? `Partial (${detailLoaded.length}/${rows.length} districts)`
              : "Mean of known districts"
          }
          value={pct(avg(detailLoaded.map((r) => r.history.at(-1)?.coverage ?? null)))}
        />
        <Metric
          title="Timeliness"
          note="Received on time"
          value={pct(avg(detailLoaded.map((r) => r.timeliness)))}
        />
        <Metric
          title="Blind spots"
          note="Echo reporting flags"
          value={
            detailLoaded.every((x) => x.blind == null)
              ? "Unknown"
              : detailLoaded.filter((r) => r.blind).length
          }
        />
        <Metric
          title="Reports missing"
          note="Expected less received"
          value={fmt(
            sum(
              detailLoaded.map((r) =>
                r.expected != null && r.received != null
                  ? r.expected - r.received
                  : null,
              ),
            ),
          )}
        />
      </div>

      {!mock && (d.feverCases != null || d.validTests != null || d.received != null) && (
        <Panel title={`${d.name} · published reporting & observed counts`}>
          <div className="tiles">
            <Metric
              title="Reports received"
              value={
                d.received != null && d.expected != null
                  ? `${d.received}/${d.expected}`
                  : "—"
              }
              note={`Timeliness ${pct(d.timeliness)} · Blind spot ${d.blind == null ? "Unknown" : d.blind ? "Yes" : "No"}`}
            />
            <Metric
              title="Fever visits"
              value={fmt(d.feverCases)}
              note={
                d.suspectedDengueVisits != null
                  ? `${fmt(d.suspectedDengueVisits)} suspected dengue`
                  : "Clinical report"
              }
            />
            <Metric
              title="Positive / Valid tests"
              value={
                d.positiveTests != null && d.validTests != null
                  ? `${d.positiveTests}/${d.validTests}`
                  : "—"
              }
              note={
                d.positivity != null
                  ? `${pct(d.positivity)} positivity (tests, not unique patients)`
                  : "Lab denominator unavailable"
              }
            />
            <Metric
              title="Observed beds"
              value={
                d.occupied != null && d.beds != null
                  ? `${d.occupied}/${d.beds}`
                  : "—"
              }
              note="Occupied / staffed beds"
            />
          </div>
          {d.affectedFacilities && d.affectedFacilities.length > 0 && (
            <small>
              Missing/affected facilities in snapshot:{" "}
              {d.affectedFacilities.join(", ")}
            </small>
          )}
        </Panel>
      )}

      <div className="pair">
        <Panel title="Reporting completeness">
          <Trend kind="echo" rows={detailLoaded.length ? detailLoaded : rows} />
        </Panel>
        <Panel title={d.name + " · report status"}>
          {matrix.length ? (
            statusNames.map((state) => (
              <div className="rank" key={state}>
                <span>{state}</span>
                <progress
                  value={states.filter((x) => x === state).length}
                  max={states.length}
                />
                <b>{states.filter((x) => x === state).length}</b>
              </div>
            ))
          ) : (
            <Empty>
              Facility daily matrix unavailable in snapshot; use Reporting Monitor for live facility obligations.
            </Empty>
          )}
        </Panel>
      </div>
      <Panel title="District reporting heatmap">
        <Table
          label="Echo"
          partialNote={
            detailLoaded.length < rows.length
              ? `Partial district detail: ${detailLoaded.length} of ${rows.length} districts loaded.`
              : undefined
          }
          head={[
            "District",
            "Previous 14 days",
            "Reliability",
            "On time",
            "Received",
            "Expected",
            "Blind spot",
          ]}
          body={rows.map((r) => [
            districtCell(r),
            cell(
              r.name,
              <div className="heat">
                {r.history.slice(-14).map((v) => (
                  <span
                    key={v.date}
                    tabIndex={0}
                    title={v.date + " · " + pct(v.coverage)}
                    style={{
                      background:
                        v.coverage == null
                          ? "#bcc2c7"
                          : v.coverage < 0.6
                            ? "#e87570"
                            : v.coverage < 0.9
                              ? "#efbf60"
                              : "#59b697",
                    }}
                  >
                    {v.coverage == null
                      ? "?"
                      : v.coverage < 0.6
                        ? "!"
                        : v.coverage < 0.9
                          ? "~"
                          : "✓"}
                  </span>
                ))}
              </div>,
            ),
            pct(r.reliability),
            pct(r.timeliness),
            r.received,
            r.expected,
            r.blind == null ? "Unknown" : r.blind ? "Yes" : "No",
          ])}
        />
        <small>
          ✓ ≥90% · ~ 60–89% · ! below 60% · ? unavailable. Weak reporting can
          conceal a Pulse signal. Interpret Prism risk with its reliability.
        </small>
      </Panel>
      <Panel title={`${d.name} · facilities (${facilitiesTotal} total)`}>
        {facilitiesQuery.error && (
          <p role="alert" className="warning">
            {String(facilitiesQuery.error)}
          </p>
        )}
        {facilitiesQuery.isLoading && !mock ? (
          <div className="skeleton" role="status">
            Loading facilities…
          </div>
        ) : facilities.length ? (
          <Table
            label="Facilities"
            partialNote={
              facilitiesTotal > facilities.length
                ? `Server page ${facPage}: showing ${facilities.length} of ${facilitiesTotal} facilities.`
                : undefined
            }
            head={[
              "Facility",
              ...(matrix.length
                ? d.history.slice(-7).map((v) => short(v.date))
                : ["Facility ID", "Capabilities"]),
            ]}
            body={facilities.map((f) => [
              cell(
                f.name,
                <Link className="link" to={"/facilities/" + f.facility_id}>
                  {f.name}
                </Link>,
              ),
              ...(f.states ?? [f.facility_id, f.capabilities.join(", ")]),
            ])}
          />
        ) : (
          <Empty />
        )}
        {!mock && facilitiesTotal > facLimit && (
          <div className="pager">
            <small>
              Server page {facPage} of{" "}
              {Math.max(1, Math.ceil(facilitiesTotal / facLimit))} ({facilitiesTotal}{" "}
              facilities)
            </small>
            <button
              type="button"
              className="control"
              disabled={facPage <= 1}
              onClick={() => setFacPage((p) => Math.max(1, p - 1))}
            >
              Previous server page
            </button>
            <button
              type="button"
              className="control"
              disabled={facPage * facLimit >= facilitiesTotal}
              onClick={() => setFacPage((p) => p + 1)}
            >
              Next server page
            </button>
          </div>
        )}
        {matrix.length > 0 && (
          <p>
            Delayed submissions ·{" "}
            {[1, 2, 3]
              .map((n) => n + "d — " + delays.filter((v) => v === n).length)
              .join(" / ")}
          </p>
        )}
        <small>
          Missing means unreported. Verified NIL means a report explicitly
          recorded zero.
        </small>
      </Panel>
    </>
  );
}

function Nexus() {
  const { s, name, rows, requestDistrictDetail } = useSpace(),
    { set } = useView();
  const [key, choose] = useState("");
  const list = s.clusters.filter((c) =>
    rows.some(
      (d) =>
        c.district_ids.includes(d.id) || c.watch_district_ids.includes(d.id),
    ),
  );
  const active = list.find((c) => c.cluster_id === key) ?? list[0];
  const nexusUnavailable = s.clustersAvailable === false || s.engines.nexus === "unavailable";
  return (
    <>
      {nexusUnavailable && (
        <div role="status" className="warning">
          Nexus spatial clustering unavailable for this snapshot
          {s.engineReasons?.nexus ? ` (${s.engineReasons.nexus})` : ""}.
        </div>
      )}
      <div className="tiles">
        <Metric
          title="Active clusters"
          value={
            nexusUnavailable ? "—" : list.length
          }
          note={s.engines.nexus==="partial" ? "Partial district evidence" : "Selected scope"}
        />
        <Metric
          title="Member districts"
          value={nexusUnavailable ? "—" : new Set(list.flatMap((c) => c.district_ids)).size}
          note="Observed candidates"
        />
        <Metric
          title="New today"
          value={nexusUnavailable ? "—" : list.filter((c) => c.start_date === s.date).length}
          note="First detected today"
        />
        <Metric
          title="Persisting"
          value={nexusUnavailable ? "—" : list.filter((c) => c.start_date < s.date).length}
          note="Earlier formation"
        />
      </div>
      <div className="split">
        <Atlas spatial />
        <Panel title="Spatial evidence">
          {active ? (
            <>
              <div className="row">
                <b>{active.cluster_id}</b>
                <Badge value={active.severity} />
              </div>
              <p>Observed members</p>
              <div className="actions">
                {active.district_ids.map((id) => (
                  <button
                    className="control"
                    key={id}
                    onClick={() => {
                      set({ detail: id });
                      requestDistrictDetail?.(id);
                    }}
                  >
                    {name(id)}
                  </button>
                ))}
              </div>
              <p>Watch districts</p>
              <b>{active.watch_district_ids.map(name).join(", ") || "None"}</b>
              <p>
                {short(active.start_date)} — {short(active.end_date)} ·{" "}
                {1 +
                  (Date.parse(active.end_date) -
                    Date.parse(active.start_date)) /
                    86400000}{" "}
                days
              </p>
              <p>
                Dashed links show shared borders between current members.
                Adjacency alone cannot establish transmission.
              </p>
              <small>
                Step through replay to inspect membership over time.
              </small>
            </>
          ) : (
            <Empty />
          )}
        </Panel>
      </div>
      <Panel title="Cluster evolution">
        <Table
          label="Clusters"
          head={[
            "Cluster",
            "Members",
            "First / last detected",
            "Signals",
            "Severity",
            "Priority",
          ]}
          body={list.map((c) => [
            cell(
              c.cluster_id,
              <button className="link" onClick={() => choose(c.cluster_id)}>
                {c.cluster_id}
              </button>,
            ),
            c.district_ids.map(name).join(", "),
            short(c.start_date) + " – " + short(c.end_date),
            s.alerts.filter((a) => c.district_ids.includes(a.district_id))
              .length,
            badge(c.severity),
            s.rows
              .filter((d) => c.district_ids.includes(d.id))
              .map((d) => d.priority)
              .join(", "),
          ])}
        />
      </Panel>
    </>
  );
}

function Horizon() {
  const { d, s, mock } = useSpace(),
    { days, set } = useView();
  const dates = d.points.slice(0, days).map((p) => p.target_date);
  const demand = d.demands.filter((x) => dates.includes(x.target_date));
  const admissions = demand.filter((x) => x.resource_type === "admissions");
  const shortages = demand.filter((x) => x.gap != null && x.gap > 0);
  const horizonUnavailable = s.engines.horizon === "unavailable";
  return (
    <>
      {horizonUnavailable && (
        <div role="status" className="warning">
          Horizon forecast unavailable for this snapshot
          {s.engineReasons?.horizon ? ` (${s.engineReasons.horizon})` : ""}. Observed bed counts remain separate.
        </div>
      )}
      <div className="tiles">
        {[7, 14].map((h) => (
          <Metric
            key={h}
            title={h + "-day forecast"}
            note="Reported dengue cases"
            value={fmt(burden(d, h))}
          />
        ))}
        <Metric
          title="Admissions"
          value={fmt(
            admissions.length === days
              ? sum(admissions.map((a) => a.projected_demand))
              : null,
          )}
          note={"Next " + days + " days"}
        />
        <Metric
          title="Peak bed need"
          value={fmt(peak(d, "total_beds", days)?.projected_demand)}
          note={fmt(d.beds) + " staffed beds"}
        />
      </div>
      <Panel
        title={d.name + " · forecast"}
        action={
          <div className="actions">
            {([7, 14] as const).map((v) => (
              <button
                className={v === days ? "primary" : "control"}
                key={v}
                onClick={() => set({ days: v })}
              >
                {v} days
              </button>
            ))}
          </div>
        }
      >
        <Trend rows={[d]} h={days} />
        <small>
          {d.version ?? "Model unavailable"} ·{" "}
          {d.points.some((p) => p.lower != null)
            ? "Shaded range shows supplied uncertainty."
            : "No intervals available."}{" "}
          {mock
            ? "Illustrative trajectory and range. No clinical calibration."
            : "Forecasts are model projections, never observations."}
        </small>
      </Panel>
      <Panel title="Daily trajectory">
        <Table
          label="Case forecast"
          head={[
            "Date",
            "Predicted cases",
            "Lower",
            "Upper",
            "Admissions",
            "Occupancy",
            "Discharges",
          ]}
          body={d.points
            .slice(0, days)
            .map((p) => [
              p.target_date,
              fmt(p.predicted_cases),
              fmt(p.lower),
              fmt(p.upper),
              ...["admissions", "occupancy", "discharges"].map((k) =>
                fmt(
                  demand.find(
                    (r) =>
                      r.target_date === p.target_date && r.resource_type === k,
                  )?.projected_demand,
                ),
              ),
            ])}
        />
      </Panel>
      <Panel title="Resource requirements">
        {!!shortages.length && (
          <p>
            First projected gap · {shortages[0].target_date} ·{" "}
            {shortages[0].resource_type}
          </p>
        )}
        <Table
          label="Horizon"
          head={[
            "Target date",
            "Resource",
            "Demand",
            "Capacity",
            "Gap",
            "Unit",
          ]}
          body={demand.map((p) => [
            p.target_date,
            p.resource_type,
            fmt(p.projected_demand),
            fmt(p.available_capacity),
            fmt(p.gap),
            p.unit,
          ])}
        />
      </Panel>
    </>
  );
}

function Prism() {
  const { d, rows, s, requestDistrictDetail } = useSpace(),
    { set } = useView();
  const prismUnavailable = s.engines.prism === "unavailable";
  return (
    <>
      {prismUnavailable && (
        <div role="status" className="warning">
          Prism risk scoring unavailable for this snapshot
          {s.engineReasons?.prism ? ` (${s.engineReasons.prism})` : ""}.
        </div>
      )}
      <div className="split">
        <Panel title="Investigation ranking">
          <Table
            label="Prism"
            head={["District", "Index", "Band", "Reliability", "Priority"]}
            body={rows.map((r) => [
              cell(
                r.name,
                <button
                  className="link"
                  onClick={() => {
                    set({ district: r.id, detail: r.id });
                    requestDistrictDetail?.(r.id);
                  }}
                >
                  {r.name}
                </button>,
              ),
              r.risk,
              badge(riskLabel(r.risk)),
              pct(r.reliability),
              badge(r.priority),
            ])}
          />
        </Panel>
        <Panel title={d.name + " · evidence"}>
          <Metric
            title="Risk index"
            value={d.risk == null ? "Unknown" : fmt(d.risk)}
            note="Index out of 100 · not a probability"
            values={d.history.map((h) => h.risk ?? null)}
          />
          {d.history.at(-8)?.risk != null && d.risk != null && (
            <p>
              Seven-day change · {fmt(d.risk - d.history.at(-8)!.risk!)} index
              points
            </p>
          )}
          {["Pulse", "Echo", "Nexus", "Horizon", "Resources"].map((k, i) => (
            <div className="row" key={k}>
              <b>{k}</b>
              <span>
                {
                  [
                    s.alerts.find((a) => a.district_id === d.id)?.level ??
                      "No linked signal",
                    pct(d.reliability),
                    s.clusters.find((c) => c.district_ids.includes(d.id))
                      ?.cluster_id ?? "No linked cluster",
                    fmt(burden(d)) + " cases",
                    fmt(peak(d)?.gap) + " bed gap",
                  ][i]
                }
              </span>
            </div>
          ))}
          <p>
            {d.model ?? "Version unavailable"} · Inspect a district for supplied
            evidence. Contribution weights are shown only when supplied.
          </p>
          <button
            className="control"
            onClick={() => {
              set({ detail: d.id });
              requestDistrictDetail?.(d.id);
            }}
          >
            Inspect evidence
          </button>
        </Panel>
      </div>
    </>
  );
}

export default function Intelligence({ page }: { page: string }) {
  const { d, requestDistrictDetail } = useSpace();
  useEffect(() => {
    if (d && d.detailLoaded === false) {
      requestDistrictDetail?.(d.id);
    }
  }, [d?.id, d?.detailLoaded]);

  return (
    <>
      <h1>
        {
          {
            pulse: "Outbreak detection",
            echo: "Reporting intelligence",
            nexus: "Spatial intelligence",
            horizon: "Disease and resource forecast",
            prism: "Risk assessment",
          }[page]
        }
      </h1>
      {page === "pulse" ? (
        <Pulse />
      ) : page === "echo" ? (
        <Echo />
      ) : page === "nexus" ? (
        <Nexus />
      ) : page === "horizon" ? (
        <Horizon />
      ) : (
        <Prism />
      )}
      <small>
        District detail · {d.name}. Use the district selector to change focus.
      </small>
    </>
  );
}
