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
import { useSpace, useView } from "@/store/view";
import { shift } from "@/model";
import { dateIST } from "@/services/api";
export const routes = [
  ["Command Centre", "/", LayoutDashboard],
  ["Pulse", "/pulse", Activity],
  ["Echo", "/echo", Radio],
  ["Nexus", "/nexus", Network],
  ["Horizon", "/horizon", ChartNoAxesCombined],
  ["Prism", "/prism", Layers],
  ["Shield", "/shield", ShieldCheck],
  ["Bridge", "/bridge", ClipboardCheck],
  ["Data Trust", "/data-trust", Database],
  ["Settings", "/settings", Settings],
  ["Help & docs", "/help", BookOpen],
] as const;
export function DashboardSidebar() {
  const { toggleSidebar, state, setOpenMobile, isMobile } = useSidebar();
  const { user, mock, logout } = useSpace();
  const mini = !isMobile && state === "collapsed";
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
        {routes.map(([label, path, Icon], i) =>
          user.role === "hospital_reporter" && [6, 7].includes(i) ? null : (
            <div key={label}>
              {[0, 1, 7, 9].includes(i) && !mini && (
                <div className="groupTitle">
                  {
                    (
                      {
                        0: "Overview",
                        1: "Intelligence",
                        7: "Response & governance",
                        9: "System",
                      } as Record<number, string>
                    )[i]
                  }
                </div>
              )}
              <SidebarMenuButton asChild tooltip={label} className="navitem">
                <NavLink to={path} onClick={() => setOpenMobile(false)}>
                  <Icon />
                  <span>{label}</span>
                </NavLink>
              </SidebarMenuButton>
            </div>
          ),
        )}
      </SidebarContent>
      <SidebarFooter className="profile">
        <Link
          to="/settings"
          onClick={() => setOpenMobile(false)}
          className="avatar"
        >
          {mock ? "SO" : user.email.slice(0, 2).toUpperCase()}
        </Link>
        {!mini && (
          <>
            <div>
              <b>{mock ? "State officer" : user.user_id}</b>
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
  const { s, user, mock } = useSpace(),
    { pathname } = useLocation(),
    { toggleSidebar } = useSidebar();
  const { resolvedTheme, setTheme } = useTheme(),
    { set } = useView();
  const [q, query] = useState(""),
    ref = useRef<HTMLInputElement>(null),
    nav = useNavigate();
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
      if (e.key === "Escape") query("");
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const notificationsOpen = pathname.replace(/\/+$/, "") === "/notifications";
  const title =
    routes.find((x) => x[1] === pathname)?.[0] ??
    pathname.slice(1).split("/")[0];
  const results = [
    ...routes
      .filter(
        (r) =>
          user.role !== "hospital_reporter" ||
          !["Bridge", "Shield"].includes(r[0]),
      )
      .map((r) => ({ label: r[0], go: () => nav(r[1]) })),
    ...s.rows.map((r) => ({
      label: r.name,
      go: () => set({ district: r.id, detail: r.id }),
    })),
  ]
    .filter((r) => r.label.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 8);
  return (
    <header className="top">
      <button aria-label="Menu" className="mobile icon" onClick={toggleSidebar}>
        <PanelLeft />
      </button>
      <Link to="/" className="crumb">
        Maharashtra
      </Link>
      <ChevronRight className="crumb" size={14} />
      <b>{title}</b>
      <div className="search">
        <Search size={16} />
        <input
          ref={ref}
          aria-label="Search district or page"
          placeholder="Search district or page"
          value={q}
          onChange={(e) => query(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              results[0]?.go();
              query("");
            }
          }}
        />
        <kbd>Ctrl K</kbd>
        {q && (
          <div className="results">
            {!results.length
              ? "No matches"
              : results.map((x) => (
                  <button
                    key={x.label}
                    onClick={() => {
                      x.go();
                      query("");
                    }}
                  >
                    {x.label}
                  </button>
                ))}
            <button onClick={() => query("")}>Close</button>
          </div>
        )}
      </div>
      {!mock && (
        <span className="mode" title={"Express · " + s.mode}>
          {s.mode}
        </span>
      )}
      <button
        aria-label="Theme"
        className="icon"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      >
        {resolvedTheme === "dark" ? <Sun /> : <Moon />}
      </button>
      <Link
        to={notificationsOpen ? "/" : "/notifications"}
        className="icon notify"
        aria-label={notificationsOpen ? "Back to Command Centre" : "Notifications"}
        title={notificationsOpen ? "Back to Command Centre" : "Notifications"}
      >
        <Bell />
        {s.alerts.length > 0 && <i />}
      </Link>
      <Link to="/settings" className="avatar" aria-label="Officer profile">
        {mock ? "SO" : user.email.slice(0, 2).toUpperCase()}
      </Link>
    </header>
  );
}
export function Selector() {
  const { s } = useSpace(),
    { district, set } = useView();
  return (
    <label className="control district">
      <MapPin size={15} />
      <select
        aria-label="District"
        value={district}
        onChange={(e) => set({ district: e.target.value })}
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
  const { s, runs, choose, busy, admin, mock } = useSpace(),
    { playing, speed, set } = useView();
  const run = runs.find((r) => r.simulation_run_id === s.run)!;
  const disabled = busy || (!mock && !admin);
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
        <button
          className="icon"
          aria-label="Previous day"
          disabled={disabled || playing || s.date === run.start_date}
          onClick={() => choose(run, shift(s.date, -1))}
        >
          <ChevronLeft />
        </button>
        <button
          className="play"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!playing && (disabled || s.date === run.end_date)}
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
          disabled={disabled || playing || s.date === run.end_date}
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
      </div>
      <progress aria-label="Replay progress" value={fraction} max={1} />
      <small title={s.asOf}>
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
