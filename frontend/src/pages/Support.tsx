import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "@/components/watermelon/medesk-dashboard/components/medesk/theme-provider";
import { Panel, Table, Badge, Metric } from "@/components/Common";
import { homeRouteForRole } from "@/permissions";
import { fetchAllFacilitiesForDistrict } from "@/services/api";
import { usePortalSpace, useSpace } from "@/store/view";

export default function Support() {
  const { pathname } = useLocation();
  const space = useSpace();
  const portal = usePortalSpace();
  const { theme, setTheme } = useTheme();

  const user = space?.user ?? portal?.user;
  const mock = space?.mock ?? portal?.mock ?? false;
  const logout = space?.logout ?? portal?.logout;
  const serviceLabel =
    space?.serviceLabel ?? portal?.serviceLabel ?? (mock ? "Local mock" : "Express API");
  const s = space?.s;
  const rows = space?.rows ?? [];

  const facilityId = pathname.startsWith("/facilities/")
    ? pathname.slice("/facilities/".length).split("/")[0]
    : "";

  const facilityLookupQuery = useQuery({
    queryKey: ["facility-detail", user?.user_id, s?.run, s?.pin, facilityId],
    enabled: Boolean(
      facilityId &&
        s &&
        !mock &&
        !s.facilities.some((v) => v.facility_id === facilityId),
    ),
    queryFn: async ({ signal }) => {
      if (!s) return null;
      for (const r of s.rows) {
        const sites = await fetchAllFacilitiesForDistrict(
          s.run,
          r.id,
          s.pin,
          signal,
        );
        const match = sites.find((f) => f.facility_id === facilityId);
        if (match) return match;
      }
      return null;
    },
  });

  if (pathname === "/data-trust" && s)
    return (
      <>
        <h1>Data trust & provenance</h1>
        <div className="tiles">
          <Metric
            title="Data mode"
            value={s.mode}
            note={serviceLabel + " · Historical snapshot"}
          />
          <Metric
            title="Observed districts"
            value={
              rows.filter((r) => r.cases != null).length + "/" + rows.length
            }
            note={
              s.coverage
                ? `${s.coverage.observed}/${s.coverage.districts} server observed`
                : "Non-null reports"
            }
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
            <p>Service · {serviceLabel}</p>
            <p>Data mode · {s.mode} (fictional demonstration)</p>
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
            <button className="control" onClick={space.reload}>
              Reload snapshot
            </button>
          </Panel>
          <Panel title="Engine availability">
            {Object.entries(s.engines).map(([name, status]) => (
              <div className="row" key={name}>
                <div>
                  <b>{name}</b>
                  {s.engineReasons?.[name] && (
                    <small>{s.engineReasons[name]}</small>
                  )}
                </div>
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

  if (pathname === "/settings" && user)
    return (
      <Panel title="Officer settings">
        <p>
          {user.email} · {user.role.replaceAll("_", " ")}
        </p>
        <p>
          <b>Districts:</b>{" "}
          {user.district_ids.length ? user.district_ids.join(", ") : "All / none"}
          {" · "}
          <b>Facilities:</b>{" "}
          {(user.facility_ids ?? []).length
            ? user.facility_ids.join(", ")
            : "None"}
        </p>
        <h2>Service & data mode</h2>
        <p>
          Connected service: <b>{serviceLabel}</b> · Data mode:{" "}
          <b>{s?.mode ?? (mock ? "mock" : "connected")}</b> (all activity is
          fictional demonstration data). To change service mode, set{" "}
          <code>VITE_DATA_MODE</code> in the local environment and restart.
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
        <button className="control" onClick={logout}>
          Sign out
        </button>
      </Panel>
    );

  if (pathname === "/help")
    return (
      <Panel title="Using EpiWatch">
        <h2>Reporting portals & monitoring</h2>
        <p>
          Hospital and laboratory reporters submit daily clinical, resource, and
          diagnostic counts directly via manual forms or two-step CSV preview and
          confirmation. District officers and state admins monitor live reporting
          obligations separately from published analytical snapshots.
        </p>
        <h2>Replay a historical day</h2>
        <p>
          Choose a run, date and district. Use the arrows for daily steps. Ctrl K
          opens search. Escape closes details. In connected mode only a state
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
          mean zero cases. Positive test counts never establish unique confirmed
          patients.
        </p>
        {user && (
          <Link to={homeRouteForRole(user.role)}>
            Return to {homeRouteForRole(user.role) === "/portal" ? "Portal" : "Command Centre"} →
          </Link>
        )}
      </Panel>
    );

  if (facilityId && s) {
    const f =
      s.facilities.find((v) => v.facility_id === facilityId) ??
      facilityLookupQuery.data;
    if (facilityLookupQuery.isLoading) {
      return <div className="panel skeleton">Loading facility…</div>;
    }
    if (f)
      return (
        <Panel title={f.name}>
          <p>
            {f.synthetic ? "Synthetic facility" : "Reference facility"} ·{" "}
            {f.facility_id} · {f.district_id}
          </p>
          <p>Capabilities: {f.capabilities.join(", ")}</p>
          <Link to="/echo">Back to reporting →</Link>
        </Panel>
      );
  }

  const home = user ? homeRouteForRole(user.role) : "/";
  return (
    <Panel title={pathname === "/denied" ? "Access denied" : "Page not found"}>
      <p>
        {pathname === "/denied"
          ? "Your current role does not have permission to open that page."
          : "The requested route is unavailable."}
      </p>
      <Link to={home}>
        Back to {home === "/portal" ? "Reporting Portal" : "Command Centre"}
      </Link>
    </Panel>
  );
}
