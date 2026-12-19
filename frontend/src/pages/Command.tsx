import { Idsp } from "@/components/Idsp";
import { WhoNews } from "@/components/WhoNews";
import { Weather } from "@/components/Weather";
import { hasMoreAlerts, priorityLabel } from "@/services/pulsePriority";
import { lazy, useState } from "react";
import {
  TriangleAlert,
  CircleAlert,
  FileWarning,
  Clock,
  ChevronRight,
} from "lucide-react";
import {
  avg,
  burden,
  fmt,
  pct,
  short,
  sum,
  riskLabel,
  type District,
} from "../model";
import { hasPermission } from "../permissions";
import { useSpace, useView } from "../store/view";
import { Trend } from "../components/Trend";
import { Panel, More, Metric, Empty, Badge } from "../components/Common";

export const Atlas = lazy(() => import("../components/Atlas"));

export function DistrictLink({ d }: { d: District }) {
  const { requestDistrictDetail } = useSpace();
  const set = useView((x) => x.set);
  return (
    <button
      className="link"
      onClick={() => {
        set({ detail: d.id });
        requestDistrictDetail?.(d.id);
      }}
    >
      {d.name}
    </button>
  );
}

export function Alerts({
  limit = 50,
  pulseOnly = false,
}: {
  limit?: number;
  pulseOnly?: boolean;
}) {
  const { s, rows, requestDistrictDetail } = useSpace(),
    { cases, set } = useView();
  const events = [
    ...s.alerts.map((a) => ({
      id: a.district_id,
      key: a.alert_id,
      level: a.level,
      date: a.date,
      source: "Pulse",
      priority: priorityLabel(a),
    })),
    ...rows
      .filter((d) => d.blind && !pulseOnly)
      .map((d) => ({
        id: d.id,
        key: "echo_" + d.id,
        level: "Blind spot",
        date: s.date,
        source: "Echo",
          priority: null,
      })),
  ]
    .filter((e) => rows.some((d) => d.id === e.id))
    .sort(
      (a, b) =>
        Number(b.priority==="High priority") - Number(a.priority==="High priority") ||
        ["critical", "Blind spot", "high", "watch"].indexOf(a.level) -
          ["critical", "Blind spot", "high", "watch"].indexOf(b.level) ||
        b.date.localeCompare(a.date),
    );
  if (!events.length)
    return (
      <Empty>
        {s.issues.some((x) => x.startsWith("alerts"))
          ? "Alerts unavailable"
          : "No current signals"}
      </Empty>
    );
  return (
    <div className="alerts">
      {events.slice(0, limit).map((a) => {
        const d = rows.find((d) => d.id === a.id)!,
          echo = a.source === "Echo",
          severity = a.level.toLowerCase().replaceAll(" ", "-"),
          Icon = echo
            ? FileWarning
            : severity === "critical"
              ? TriangleAlert
              : severity === "watch"
                ? Clock
                : CircleAlert;
        return (
          <button
            className={"alert-row " + severity}
            key={a.key}
            onClick={() => {
              set({ alert: a.key });
              requestDistrictDetail?.(d.id);
            }}
          >
            <span className="flag" aria-hidden="true">
              <Icon size={18} strokeWidth={1.65} />
            </span>
            <div>
              <b>{d.name}</b> <Badge value={a.level} />
                {a.priority && <small>{a.priority}</small>}
              <p>
                {echo
                  ? "Incomplete reporting"
                  : fmt(d.cases) + " reported · unusual activity"}
              </p>
              <small title={s.asOf}>
                {a.source} · {short(a.date)} · {pct(d.reliability)} reliable ·{" "}
                {cases.find((c) => c.alert_id === a.key)?.status ?? "Review"}
              </small>
            </div>
            <ChevronRight
              className="alert-chevron"
              size={15}
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </button>
        );
      })}
    </div>
  );
}

export function Ranking() {
  const { rows } = useSpace();
  return (
    <div>
      {rows.slice(0, 6).map((d) => (
        <div className="rank" key={d.id}>
          <DistrictLink d={d} />
          <progress
            aria-label={d.name + " risk"}
            value={d.risk ?? 0}
            max={100}
          />
          <b>{fmt(d.risk)}</b>
          <Badge value={riskLabel(d.risk)} />
        </div>
      ))}
    </div>
  );
}

function ExternalSources(){
  const [tab, select]=useState(0);
  return <section className="sources" aria-label="External sources">
    <div className="row">
      <h2>External sources</h2>
      <div className="source-switch" role="group" aria-label="Choose source">
        {["Weather","WHO news","IDSP archive"].map((name,i)=>
          <button key={name} aria-pressed={tab===i} onClick={()=>select(i)}>{name}</button>)}
      </div>
    </div>
    {tab===0 ? <Weather/> : tab===1 ? <WhoNews/> : <Idsp/>}
  </section>
}

export default function Command() {
  const { s, rows, user, mock, loadingDistrict, runs, viewingHistory } = useSpace(),
    { cases } = useView();

  const known = rows.filter((d) => d.cases != null);
  const allScope = rows.length === s.rows.length;
  const totalCases =
    allScope && s.summary ? s.summary.reported_cases : sum(known.map((d) => d.cases));
  const detailLoadedRows = rows.filter((d) => d.detailLoaded !== false);
  const partialDetail = detailLoadedRows.length < rows.length;

  const dates = (rows[0]?.history ?? []).slice(-8).map((h) => h.date);
  const hist = dates.map((date) =>
    rows.map((d) => d.history.find((h) => h.date === date)),
  );
  const beds = sum(detailLoadedRows.map((d) => d.beds)),
    occupied = sum(detailLoadedRows.map((d) => d.occupied));
  const signals = s.alerts.filter((a) =>
    rows.some((d) => d.id === a.district_id),
  );
  const signalCount = s.issues.some((x) => x.startsWith("alerts"))
    ? "—"
    : allScope && s.summary?.active_candidate_alerts != null
      ? s.summary.active_candidate_alerts
      : signals.length;

  const highRiskCount =
    allScope && s.summary?.high_priority_districts != null && rows.every((d) => d.risk == null)
      ? s.summary.high_priority_districts
      : rows.every((d) => d.risk == null)
        ? "—"
        : rows.filter((d) => (d.risk ?? 0) >= 65).length;

  const covered = detailLoadedRows.filter((d) => burden(d) != null);
  const coverage = avg(
    detailLoadedRows.map((d) => d.history.at(-1)?.coverage ?? null),
  );

  // Reporting-only surveillance fields (present on run_portal)
  const observedReportingRows = detailLoadedRows.filter(
    (d) =>
      d.feverCases != null ||
      d.positiveTests != null ||
      d.validTests != null ||
      d.received != null,
  );
  const totalFever = sum(observedReportingRows.map((d) => d.feverCases ?? null));
  const totalSuspected = sum(
    observedReportingRows.map((d) => d.suspectedDengueVisits ?? null),
  );
  const totalPositive = sum(
    observedReportingRows.map((d) => d.positiveTests ?? null),
  );
  const totalValid = sum(observedReportingRows.map((d) => d.validTests ?? null));
  const totalExpectedRep = sum(
    observedReportingRows.map((d) => d.expected ?? null),
  );
  const totalReceivedRep = sum(
    observedReportingRows.map((d) => d.received ?? null),
  );
  const canSeeInvestigations = hasPermission(user, "investigations:read");
  const canSeeMonitor = hasPermission(user, "portal:monitor");

  return (
    <>
      {!viewingHistory && s.run === "sim_001" && !mock && user.role === "state_admin" &&
        runs.some(r => r.simulation_run_id === s.run && r.interactive && r.data_mode === "simulation") && (
          <p className="report-window" role="status">{s.date === "2024-10-21"
            ? "Solapur reporting is open. Submit hospital and lab reports, then select Next day to run the analysis."
            : "Solapur reporting is closed. Fever and lab signals use submitted reports. Case counts and resources are simulated."}</p>
        )}
      <div className="metrics">
        <Metric
          title="Reported cases"
          value={fmt(totalCases)}
          note={known.length + "/" + rows.length + " reporting"}
          values={hist.map((v) => sum(v.map((x) => x?.cases ?? null)))}
        />
        <Metric
          title="Outbreak signals"
          value={signalCount}
          note={
            hasMoreAlerts(s)
              ? `Partial (${s.alertRowsLoaded ?? s.alerts.length}/${s.alertsTotal})`
              : "Active candidates"
          }
          tone="#da5b4d"
          values={hist.map((v) =>
            v.every((x) => x?.signal === undefined)
              ? null
              : v.filter((x) => x?.signal != null).length,
          )}
        />
        <Metric
          title="High-risk districts"
          value={highRiskCount}
          note="Index ≥ 65"
          values={hist.map((v) =>
            v.every((h) => h?.risk == null)
              ? null
              : v.filter((h) => (h?.risk ?? -1) >= 65).length,
          )}
          tone="#d89723"
        />
        <Metric
          title="Completeness"
          value={pct(coverage)}
          note={
            partialDetail
              ? `Partial (${detailLoadedRows.length}/${rows.length} districts)`
              : "District mean"
          }
          values={hist.map((v) => avg(v.map((x) => x?.coverage ?? null)))}
        />
        <Metric
          title="Staffed beds used"
          value={pct(beds && occupied != null ? occupied / beds : null)}
          note={
            (beds != null || occupied != null
              ? fmt(occupied) + " of " + fmt(beds)
              : loadingDistrict
                ? "Loading…"
                : "Unavailable") +
            (partialDetail ? ` · ${detailLoadedRows.length}/${rows.length}` : "")
          }
          tone="#776bc4"
        />
        <Metric
          title="7-day forecast"
          value={fmt(sum(covered.map((d) => burden(d))))}
          note={
            covered.length +
            "/" +
            rows.length +
            (partialDetail ? " districts (partial)" : " districts")
          }
          values={covered[0]?.points
            .slice(0, 7)
            .map((_, i) =>
              sum(covered.map((d) => d.points[i]?.predicted_cases ?? null)),
            )}
          tone="#4286da"
        />
      </div>

      <div className="split">
        <Atlas />
        <Panel title="Priority alerts" action={<More to="/notifications" />}>
          <Alerts limit={5} />
        </Panel>
      </div>
      {!mock && observedReportingRows.length > 0 && (
        <Panel
          title="Published reporting & clinical observations"
          action={
            canSeeMonitor ? (
              <More to="/monitoring" />
            ) : undefined
          }
        >
          <div className="tiles">
            <Metric
              title="Accepted reports"
              value={
                totalReceivedRep != null && totalExpectedRep != null
                  ? `${totalReceivedRep}/${totalExpectedRep}`
                  : "—"
              }
              note={
                rows.every((d) => d.blind == null)
                  ? "Blind spot unknown"
                  : `${rows.filter((d) => d.blind).length} blind spots`
              }
            />
            <Metric
              title="Fever visits"
              value={fmt(totalFever)}
              note={
                totalSuspected != null
                  ? `${fmt(totalSuspected)} suspected dengue visits`
                  : "Clinical aggregate"
              }
            />
            <Metric
              title="Diagnostic tests"
              value={
                totalPositive != null && totalValid != null
                  ? `${totalPositive}/${totalValid}`
                  : "—"
              }
              note={
                totalValid && totalPositive != null
                  ? `${pct(totalPositive / totalValid)} positivity (tests, not unique patients)`
                  : "Lab denominator unavailable"
              }
            />
            <Metric
              title="Confirmed / Risk"
              value={totalCases == null ? "Unknown" : fmt(totalCases)}
              note={
                rows.every((d) => d.risk == null)
                  ? "Risk index unknown · inference pending"
                  : "Published risk available"
              }
            />
          </div>
        </Panel>
      )}

      <div className="split">
        <Panel title="Disease trends" action={<More to="/horizon" />}>
          <Trend rows={covered.length ? covered : detailLoadedRows.length ? detailLoadedRows : rows} />
          <small>
            {covered.length
              ? covered.length + " districts with forecasts"
              : "Reported history only"}
            . Gaps indicate incomplete observations.
          </small>
        </Panel>
        <Panel title="Risk ranking" action={<More to="/prism" />}>
          <Ranking />
        </Panel>
      </div>
      <div className="pair">
        <Panel title="Capacity and reporting" action={<More to="/echo" />}>
          <p>
            {fmt(beds != null && occupied != null ? beds - occupied : null)}{" "}
            staffed beds free ·{" "}
            {rows.every((d) => d.blind == null)
              ? "Unknown"
              : rows.filter((d) => d.blind).length}{" "}
            reporting blind spots
            {partialDetail ? ` · ${detailLoadedRows.length}/${rows.length} districts loaded` : ""}
          </p>
          {detailLoadedRows.slice(0, 4).map((d) => (
            <div className="rank" key={d.id}>
              <DistrictLink d={d} />
              <progress
                aria-label={d.name + " bed utilization"}
                value={d.occupied ?? 0}
                max={d.beds || 1}
              />
              <span>{fmt(d.occupied)}</span>
              <small>of {fmt(d.beds)}</small>
            </div>
          ))}
        </Panel>
        <Panel
          title="Response activity"
          action={canSeeInvestigations ? <More to="/bridge" /> : undefined}
        >
          {!canSeeInvestigations ? (
            <Empty>
              Investigations and response decisions are restricted to district officers and state admins.
            </Empty>
          ) : (
            <>
              {cases
                .filter((c) => rows.some((d) => d.id === c.district_id))
                .map((c) => (
                  <p key={c.investigation_id}>
                    {c.investigation_id} · {c.assigned_user_id} · {c.status}
                  </p>
                ))}
              {!cases.length && <Empty />}
            </>
          )}
        </Panel>
      </div>
      <ExternalSources />
    </>
  );
}
