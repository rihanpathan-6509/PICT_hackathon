import { useEffect, useState, useRef } from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  Radio,
  Network,
  ChartNoAxesCombined,
  Layers,
  ShieldCheck,
  ClipboardCheck,
  ClipboardList,
  Database,
  LayoutDashboard,
  BookOpen,
  Settings,
  ChevronsLeft,
  Bell,
  Moon,
  Sun,
  Search,
  MapPin,
  ChevronLeft,
  ChevronRight,
  Play,
  Pause,
  History,
  LogOut,
  PanelLeft,
  ChevronDown,
  FileSpreadsheet,
  Users,
  MonitorCheck,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenuButton,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";
import { useTheme } from "@/components/watermelon/medesk-dashboard/components/medesk/theme-provider";
import { usePortalSpace, useSpace, useView } from "@/store/view";
import { shift, type User } from "@/model";
import { dateIST } from "@/services/api";
import { hasPermission, homeRouteForRole, isReporterRole } from "@/permissions";

export type NavItem = {
  label: string;
  path: string;
  icon: typeof LayoutDashboard;
  group: "Overview" | "Intelligence" | "Reporting" | "Response & governance" | "System";
  visible: (user: User) => boolean;
};

export const navItems: readonly NavItem[] = [
  {
    label: "Command Centre",
    path: "/",
    icon: LayoutDashboard,
    group: "Overview",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Reporting Portal",
    path: "/portal",
    icon: ClipboardList,
    group: "Reporting",
    visible: (u) => hasPermission(u, "portal:submit"),
  },
  {
    label: "CSV Import",
    path: "/portal/csv",
    icon: FileSpreadsheet,
    group: "Reporting",
    visible: (u) => hasPermission(u, "portal:submit"),
  },
  {
    label: "Submission History",
    path: "/portal/history",
    icon: History,
    group: "Reporting",
    visible: (u) => hasPermission(u, "portal:submit"),
  },
  {
    label: "Pulse",
    path: "/pulse",
    icon: Activity,
    group: "Intelligence",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Echo",
    path: "/echo",
    icon: Radio,
    group: "Intelligence",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Nexus",
    path: "/nexus",
    icon: Network,
    group: "Intelligence",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Horizon",
    path: "/horizon",
    icon: ChartNoAxesCombined,
    group: "Intelligence",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Prism",
    path: "/prism",
    icon: Layers,
    group: "Intelligence",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Reporting Monitor",
    path: "/monitoring",
    icon: MonitorCheck,
    group: "Response & governance",
    visible: (u) => hasPermission(u, "portal:monitor"),
  },
  {
    label: "Shield",
    path: "/shield",
    icon: ShieldCheck,
    group: "Response & governance",
    visible: (u) => hasPermission(u, "planning:simulate"),
  },
  {
    label: "Bridge",
    path: "/bridge",
    icon: ClipboardCheck,
    group: "Response & governance",
    visible: (u) => hasPermission(u, "investigations:read"),
  },
  {
    label: "Reporter Accounts",
    path: "/accounts",
    icon: Users,
    group: "Response & governance",
    visible: (u) => hasPermission(u, "accounts:manage"),
  },
  {
    label: "Data Trust",
    path: "/data-trust",
    icon: Database,
    group: "System",
    visible: (u) => hasPermission(u, "analytics:view"),
  },
  {
    label: "Settings",
    path: "/settings",
    icon: Settings,
    group: "System",
    visible: () => true,
  },
  {
    label: "Help & docs",
    path: "/help",
    icon: BookOpen,
    group: "System",
    visible: () => true,
  },
];

// Preserved legacy export for existing references
export const routes = navItems.map(
  (item) => [item.label, item.path, item.icon] as const,
);

function useShellIdentity() {
  const space = useSpace();
  const portal = usePortalSpace();
  if (space) {
    return {
      user: space.user,
      mock: space.mock,
      logout: space.logout,
      s: space.s,
      serviceLabel: space.serviceLabel ?? (space.mock ? "Local mock" : "Express API"),
    };
  }
  return {
    user: portal.user,
    mock: portal.mock,
    logout: portal.logout,
    s: undefined,
    serviceLabel: portal.serviceLabel,
  };
}

const descriptions: Record<string,string> = {
  "/pulse": "Unusual activity", "/echo": "Reporting gaps", "/nexus": "Clusters",
  "/horizon": "Forecasts", "/prism": "Risk ranking", "/shield": "Planning", "/bridge": "Investigations",
};

export function DashboardSidebar() {
  const { toggleSidebar, state, setOpenMobile, isMobile } = useSidebar();
  const { user, mock, logout } = useShellIdentity();
  const mini = !isMobile && state === "collapsed";
  const visibleItems = navItems.filter((item) => item.visible(user));
  let lastGroup = "";
  return (
    <Sidebar collapsible="icon" className="border-r-0!">
      <SidebarHeader className="brand">
        <button
          aria-label="Toggle sidebar"
          onClick={toggleSidebar}
          className={mini ? "brand-logo compact" : "brand-logo"}
        >
          <img
            className={mini ? "brand-mark" : "brand-lockup"}
            src={mini ? "/epiwatch-mark.png" : "/epiwatch-logo.webp"}
            alt="EpiWatch · Healthcare Intelligence"
          />
        </button>
        {!mini && (
          <button
            className="icon ml-auto"
            onClick={toggleSidebar}
            aria-label="Collapse navigation"
          >
            <ChevronsLeft />
          </button>
        )}
      </SidebarHeader>
      <SidebarContent className="navigation">
        {visibleItems.map((item) => {
          const showGroup = !mini && item.group !== lastGroup;
          lastGroup = item.group;
          const Icon = item.icon;
          return (
            <div key={item.path}>
              {showGroup && <div className="groupTitle">{item.group}</div>}
              <SidebarMenuButton asChild tooltip={item.label} className="navitem">
                <NavLink
                  to={item.path}
                  end={item.path === "/" || item.path === "/portal"}
                  onClick={() => setOpenMobile(false)}
                >
                  <Icon />
                  <span>{item.label}</span>
                  {descriptions[item.path] && !mini && <span aria-hidden="true" className="nav-hint">{descriptions[item.path]}</span>}
                </NavLink>
              </SidebarMenuButton>
            </div>
          );
        })}
      </SidebarContent>
      <SidebarFooter className="profile">
        <Link
          to="/settings"
          onClick={() => setOpenMobile(false)}
          className="avatar"
        >
          {mock && user.user_id === "demo"
            ? "SO"
            : user.email.slice(0, 2).toUpperCase()}
        </Link>
        {!mini && (
          <>
            <div>
              <b>{mock && user.user_id === "demo" ? "State officer" : user.user_id}</b>
              <small>{user.role.replaceAll("_", " ")}</small>
            </div>
            <button aria-label="Sign out" className="icon" onClick={logout}>
              <LogOut />
            </button>
          </>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}

export function DashboardTopbar() {
  const { s, user, mock, serviceLabel } = useShellIdentity(),
    { pathname } = useLocation(),
    { toggleSidebar } = useSidebar();
  const { resolvedTheme, setTheme } = useTheme(),
    { set } = useView();
  const [active, highlight] = useState(0);
  useEffect(()=>{query("");highlight(0);},[pathname]);
  const [q, query] = useState(""),
    ref = useRef<HTMLInputElement>(null),
    nav = useNavigate();

  const reporter = isReporterRole(user.role);
  const analyticsAllowed = hasPermission(user, "analytics:view");

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
      if (e.key === "Escape") { query(""); ref.current?.blur(); }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const cleanPath = pathname.replace(/\/+$/, "") || "/";
  const notificationsOpen = cleanPath === "/notifications";
  const matchedNav = navItems.find(
    (x) => x.path === cleanPath && x.visible(user),
  );
  const title =
    matchedNav?.label ??
    (cleanPath === "/notifications"
      ? "Notifications"
      : cleanPath.slice(1).split("/")[0] || "Workspace");

  const visibleRoutes = navItems.filter((item) => item.visible(user));
  const results = [
    ...visibleRoutes.map((r) => ({ label: r.label, hint: descriptions[r.path] || "Page", go: () => nav(r.path) })),
    ...(analyticsAllowed && s
      ? s.rows.map((r) => ({
          label: r.name, hint: "District",
          go: () => set({ district: r.id, detail: r.id }),
        }))
      : []),
  ]
    .filter((r) => (r.label+" "+r.hint).toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 8);

  const dataModeLabel = s?.mode ?? (mock ? "mock" : "connected");

  return (
    <header className="top">
      <button aria-label="Menu" className="mobile icon" onClick={toggleSidebar}>
        <PanelLeft />
      </button>
      <Link to={homeRouteForRole(user.role)} className="crumb">
        {reporter ? "Reporting Portal" : "Maharashtra"}
      </Link>
      <ChevronRight className="crumb" size={14} />
      <b>{title}</b>
      <div className="search" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)){query("");highlight(0);}}}>
        <Search size={16} />
        <input
          ref={ref}
          aria-label={reporter ? "Search portal pages" : "Search district or page"}
          placeholder={reporter ? "Search portal pages" : "Search district or page"}
          value={q}
          role="combobox"
          aria-expanded={!!q}
          aria-controls={q ? "workspace-results" : undefined}
          aria-activedescendant={q && results[active] ? "result-"+active : undefined}
          onChange={(e) => {highlight(0);query(e.target.value);}}
          onKeyDown={(e) => {
            if (!q) return;
            if (results.length && (e.key==="ArrowDown" || e.key==="ArrowUp")) {
              e.preventDefault();
              highlight((active+(e.key==="ArrowDown"?1:-1)+results.length)%results.length);
            }
            if (e.key === "Enter") {
              e.preventDefault();
              results[active]?.go();
              ref.current?.blur();
              query("");
            }
          }}
        />
        <kbd>Ctrl K</kbd>
        {q && (
          <div className="results" role="listbox" id="workspace-results" aria-label="Search results">
            {!results.length
              ? "No matches"
              : results.map((x,i) => (
                  <button
                    key={x.label+x.hint}
                    role="option"
                    id={"result-"+i}
                    aria-selected={i===active}
                    onMouseDown={e=>e.preventDefault()}
                    tabIndex={-1}
                    onMouseEnter={()=>highlight(i)}
                    onClick={() => {
                      x.go();
                      ref.current?.blur();
                      query("");
                    }}
                  >
                    {x.label}<small>{x.hint}</small>
                  </button>
                ))}

          </div>
        )}
      </div>
      {reporter && (
        <span
          className="mode"
          title={`Service: ${serviceLabel} · Data mode: ${dataModeLabel} (fictional demo)`}
        >
          {serviceLabel} · {dataModeLabel}
        </span>
      )}
      <button
        aria-label="Theme"
        className="icon"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      >
        {resolvedTheme === "dark" ? <Sun /> : <Moon />}
      </button>
      {analyticsAllowed && s && (
        <Link
          to={notificationsOpen ? "/" : "/notifications"}
          className="icon notify"
          aria-label={notificationsOpen ? "Back to Command Centre" : "Notifications"}
          title={notificationsOpen ? "Back to Command Centre" : "Notifications"}
        >
          <Bell />
          {s.alerts.length > 0 && <i />}
        </Link>
      )}
      <Link to="/settings" className="avatar" aria-label="Officer profile">
        {mock && user.user_id === "demo"
          ? "SO"
          : user.email.slice(0, 2).toUpperCase()}
      </Link>
    </header>
  );
}

export function Selector() {
  const { s, requestDistrictDetail } = useSpace(),
    { district, set } = useView();
  return (
    <label className="control district">
      <MapPin size={15} />
      <select
        aria-label="District"
        value={district}
        onChange={(e) => {
          const val = e.target.value;
          set({ district: val });
          if (val) requestDistrictDetail?.(val);
        }}
      >
        <option value="">All districts</option>
        {[...s.rows]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
      </select>
      <ChevronDown size={13} />
    </label>
  );
}

export function Replay() {
  const space = useSpace();
  const { playing, speed, set } = useView();
  if (!space) return null;
  const { s, runs, choose, busy, user, mock } = space;
  const run = runs.find((r) => r.simulation_run_id === s.run) ?? runs[0];
  if (!run) return null;
  const canReplay = hasPermission(user, "replay:run");
  const disabled = busy || (!mock && !canReplay);
  const forwardOnly = !!run.interactive && !mock;
  const fraction =
    (Date.parse(s.date) - Date.parse(run.start_date)) /
    Math.max(1, Date.parse(run.end_date) - Date.parse(run.start_date));
  return (
    <div className="replay">
      <div className="run">
        <History size={16} />
        <select
          aria-label="Simulation run"
          disabled={busy}
          value={s.run}
          onChange={(e) => {
            const r = runs.find((r) => r.simulation_run_id === e.target.value)!;
            choose(
              r,
              r.current_as_of_timestamp
                ? dateIST(r.current_as_of_timestamp)
                : r.start_date,
            );
          }}
        >
          {runs.map((r) => (
            <option key={r.simulation_run_id} value={r.simulation_run_id}>
              {r.simulation_run_id} replay
            </option>
          ))}
        </select>
      </div>
      <div className="steps">
        {forwardOnly ? <>
          {space.browseDate && <button className="icon" aria-label="Previous day" title="Previous day"
            disabled={busy || s.date <= run.start_date}
            onClick={() => space.browseDate?.(shift(s.date, -1))}><ChevronLeft /></button>}
          <input type="date" aria-label="Replay date" value={s.date}
            min={run.start_date} max={run.current_as_of_timestamp ? dateIST(run.current_as_of_timestamp) : s.date}
            readOnly={!space.browseDate} disabled={busy}
            onChange={(e) => space.browseDate?.(e.target.value)} />
          {space.viewingHistory && run.current_as_of_timestamp ? <button className="control" disabled={busy}
            onClick={() => space.browseDate?.(dateIST(run.current_as_of_timestamp!))}>Return to latest</button> : canReplay && <button className="primary" aria-label="Next day"
            disabled={disabled || s.date >= run.end_date}
            onClick={()=>choose(run,shift(s.date,1))}>
            {busy ? "Processing..." : s.date >= run.end_date ? "Replay complete" : "Next day"}
            <ChevronRight size={15}/>
          </button>}
        </> : <>
        <button
          className="icon"
          aria-label="Previous day"
          disabled={disabled || playing || s.date <= run.start_date}
          onClick={() => choose(run, shift(s.date, -1))}
        >
          <ChevronLeft />
        </button>
        <button
          className="play"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!playing && (disabled || s.date >= run.end_date)}
          onClick={() => {
            if (
              !playing &&
              !mock &&
              !confirm("Publish consecutive replay snapshots until paused?")
            )
              return;
            set({ playing: !playing });
          }}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <button
          className="icon"
          aria-label="Next day"
          disabled={disabled || playing || s.date >= run.end_date}
          onClick={() => choose(run, shift(s.date, 1))}
        >
          <ChevronRight />
        </button>
        <input
          type="date"
          disabled={disabled || playing}
          min={run.start_date}
          max={run.end_date}
          aria-label="Replay date"
          value={s.date}
          onChange={(e) => choose(run, e.target.value)}
        />
        <select
          value={speed}
          aria-label="Speed"
          onChange={(e) => set({ speed: Number(e.target.value) })}
        >
          {[1, 2, 4].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        </>}
      </div>
      <progress aria-label="Replay progress" value={fraction} max={1} />
      <small role="status" title={s.asOf}>
        {busy
          ? "Updating…"
          : "Snapshot · " +
            new Date(s.asOf).toLocaleTimeString("en-GB", {
              timeZone: "Asia/Kolkata",
              hour: "2-digit",
              minute: "2-digit",
            }) +
            " IST"}
      </small>
      <Selector />
    </div>
  );
}
