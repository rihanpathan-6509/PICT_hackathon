import { lazy } from "react";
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
import { useSpace, useView } from "../store/view";
import { Trend } from "../components/Trend";
import { Panel, More, Metric, Empty, Badge } from "../components/Common";
export const Atlas = lazy(() => import("../components/Atlas"));
export function DistrictLink({ d }: { d: District }) {
  const set = useView((x) => x.set);
  return (
    <button className="link" onClick={() => set({ detail: d.id })}>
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
  const { s, rows } = useSpace(),
    { cases, set } = useView();
  const events = [
    ...s.alerts.map((a) => ({
      id: a.district_id,
      key: a.alert_id,
      level: a.level,
      date: a.date,
      source: "Pulse",
    })),
    ...rows
      .filter((d) => d.blind && !pulseOnly)
      .map((d) => ({
        id: d.id,
        key: "echo_" + d.id,
        level: "Blind spot",
        date: s.date,
        source: "Echo",
      })),
  ]
    .filter((e) => rows.some((d) => d.id === e.id))
    .sort(
      (a, b) =>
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
            onClick={() => set({ alert: a.key })}
          >
            <span className="flag" aria-hidden="true">
              <Icon size={18} strokeWidth={1.65} />
            </span>
            <div>
              <b>{d.name}</b> <Badge value={a.level} />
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
export default function Command() {
  const { s, rows } = useSpace(),
    { cases } = useView();
  const known = rows.filter((d) => d.cases != null),
    total = sum(known.map((d) => d.cases));
  const dates = rows[0].history.slice(-8).map((h) => h.date);
  const hist = dates.map((date) =>
    rows.map((d) => d.history.find((h) => h.date === date)),
  );
  const beds = sum(rows.map((d) => d.beds)),
    occupied = sum(rows.map((d) => d.occupied));
  const signals = s.alerts.filter((a) =>
    rows.some((d) => d.id === a.district_id),
  );
  const covered = rows.filter((d) => burden(d) != null);
  const coverage = avg(rows.map((d) => d.history.at(-1)?.coverage ?? null));
  return (
    <>
      <div className="metrics">
        <Metric
          title="Reported cases"
          value={fmt(total)}
          note={known.length + "/" + rows.length + " reporting"}
          values={hist.map((v) => sum(v.map((x) => x?.cases ?? null)))}
        />
        <Metric
          title="Outbreak signals"
          value={
            s.issues.some((x) => x.startsWith("alerts")) ? "—" : signals.length
          }
          note="Active candidates"
          tone="#da5b4d"
          values={hist.map((v) =>
            v.every((x) => x?.signal === undefined)
              ? null
              : v.filter((x) => x?.signal != null).length,
          )}
        />
        <Metric
          title="High-risk districts"
          value={
            rows.every((d) => d.risk == null)
              ? "—"
              : rows.filter((d) => (d.risk ?? 0) >= 65).length
          }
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
          note="District mean"
          values={hist.map((v) => avg(v.map((x) => x?.coverage ?? null)))}
        />
        <Metric
          title="Staffed beds used"
          value={pct(beds && occupied != null ? occupied / beds : null)}
          note={fmt(occupied) + " of " + fmt(beds)}
          tone="#776bc4"
        />
        <Metric
          title="7-day forecast"
          value={fmt(sum(covered.map((d) => burden(d))))}
          note={covered.length + "/" + rows.length + " districts"}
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
      <div className="split">
        <Panel title="Disease trends" action={<More to="/horizon" />}>
          <Trend rows={covered.length ? covered : rows} />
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
          </p>
          {rows.slice(0, 4).map((d) => (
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
        <Panel title="Response activity" action={<More to="/bridge" />}>
          {cases
            .filter((c) => rows.some((d) => d.id === c.district_id))
            .map((c) => (
              <p key={c.investigation_id}>
                {c.investigation_id} · {c.assigned_user_id} · {c.status}
              </p>
            ))}
          {!cases.length && <Empty />}
        </Panel>
      </div>
    </>
  );
}
