import { Link, useLocation } from "react-router-dom";
import { useTheme } from "@/components/watermelon/medesk-dashboard/components/medesk/theme-provider";
import { Panel, Table, Badge, Metric } from "@/components/Common";
import { useSpace } from "@/store/view";
export default function Support() {
  const { pathname } = useLocation(),
    { s, user, mock, logout, reload, rows } = useSpace(),
    { theme, setTheme } = useTheme();
  if (pathname === "/data-trust")
    return (
      <>
        <h1>Data trust & provenance</h1>
        <div className="tiles">
          <Metric title="Data mode" value={s.mode} note="Historical snapshot" />
          <Metric
            title="Observed districts"
            value={
              rows.filter((r) => r.cases != null).length + "/" + rows.length
            }
            note="Non-null reports"
          />
          <Metric
            title="Duplicate IDs"
            value={rows.length - new Set(rows.map((r) => r.id)).size}
            note="Visible districts only"
          />
          <Metric
            title="Unavailable scores"
            value={rows.filter((r) => r.risk == null).length}
            note="Risk index missing"
          />
        </div>
        <div className="pair">
          <Panel title="Publication details">
            <p>Run · {s.run}</p>
            <p>Inference · {s.pin}</p>
            <p>Cutoff · {s.asOf}</p>
            <p>
              Feature pipeline ·{" "}
              {mock ? "Demo only" : "No per-stage health in v1"}
            </p>
            <p>
              {mock
                ? "Local scenarios use fictional operational observations and illustrative forecasts. No model runs in this browser."
                : "Published Express data. Pipeline validation and training metrics are unavailable in v1."}
            </p>
            <p>{s.flags.join(" · ") || "No quality flags supplied"}</p>
            <button className="control" onClick={reload}>
              Reload snapshot
            </button>
          </Panel>
          <Panel title="Engine availability">
            {Object.entries(s.engines).map(([name, status]) => (
              <div className="row" key={name}>
                <b>{name}</b>
                <Badge value={status} />
              </div>
            ))}
            <small>
              Versions in view ·{" "}
              {[
                ...new Set(
                  [
                    ...rows.flatMap((d) => [d.model, d.version]),
                    ...s.alerts.map((a) => a.model_version),
                  ].filter(Boolean),
                ),
              ].join(" · ") || "Unavailable"}
            </small>
          </Panel>
        </div>
        <Panel title="Source registry">
          <Table
            label="Sources"
            head={["Source", "Version", "Limitations"]}
            body={s.sources.map((v) => [
              v.source_name,
              v.version,
              v.limitations.join(", "),
            ])}
          />
          {s.issues.map((issue, i) => (
            <p key={i}>{issue}</p>
          ))}
        </Panel>
      </>
    );
  if (pathname === "/settings")
    return (
      <Panel title="Officer settings">
        <p>
          {user.email} · {user.role}
        </p>
        <h2>Appearance</h2>
        <div className="actions">
          {(["light", "dark", "system"] as const).map((t) => (
            <button
              key={t}
              className={theme === t ? "primary" : "control"}
              onClick={() => setTheme(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <p>
          {mock ? "Local demo" : "Connected to Express"} · To change source, set
          VITE_DATA_MODE in the local environment and restart the application.
        </p>
        <button className="control" onClick={logout}>
          Sign out
        </button>
      </Panel>
    );
  if (pathname === "/help")
    return (
      <Panel title="Using EpiWatch">
        <h2>Replay a historical day</h2>
        <p>
          Choose a run, date and district. Use the arrows for daily steps. Ctrl
          K opens search. Escape closes details. In connected mode only a state
          admin may publish a replay.
        </p>
        <h2>Read the evidence</h2>
        <p>
          Pulse suggests unusual activity. Echo checks reporting. Nexus groups
          neighbouring candidates. Horizon projects demand. Prism displays an
          index, separate from reliability. Shield proposes resources for human
          review in Bridge.
        </p>
        <p>
          Risk display bands use 40, 65 and 80 as illustrative cut points.
          Unknown is shown in grey or with a dash. Missing observations never
          mean zero cases.
        </p>
        <p>
          Local changes last for this snapshot only. All local activity is
          fictional. Geography uses geoBoundaries India ADM2 2021, Pathways Data
          and lgdirectory.gov.in, under ODbL 1.0.
        </p>
        <Link to="/data-trust">View sources →</Link>
      </Panel>
    );
  if (pathname.startsWith("/facilities/")) {
    const f = s.facilities.find(
      (v) => pathname === "/facilities/" + v.facility_id,
    );
    if (f)
      return (
        <Panel title={f.name}>
          <p>
            {f.synthetic ? "Synthetic facility" : "Reference facility"} ·{" "}
            {f.facility_id}
          </p>
          <p>{f.capabilities.join(", ")}</p>
          <Link to="/echo">Back to reporting →</Link>
        </Panel>
      );
  }
  return (
    <Panel title={pathname === "/denied" ? "Access denied" : "Page not found"}>
      <Link to="/">Back to Command Centre</Link>
    </Panel>
  );
}
