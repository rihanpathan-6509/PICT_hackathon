import { Eye, EyeOff } from "lucide-react";
import { useState, useLayoutEffect, useEffect, useMemo, useRef, Suspense, lazy } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Navigate, Route, Routes, Link, useLocation, useNavigate } from "react-router-dom";
import {
  type User,
  type Run,
  type Snapshot,
  type Geo,
  type Role,
  type District,
  shift,
} from "./model";
import * as api from "./services/api";
import { demo, demoRuns } from "./services/mock";
import { MOCK_ACCOUNTS, MOCK_PORTAL_RUN } from "./services/mockPortal";
import { initial, PortalSpace, Space, useView } from "./store/view";
import {
  canAccessRoute,
  hasPermission,
  homeRouteForRole,
  isReporterRole,
} from "./permissions";
import DashboardLayout from "./components/watermelon/medesk-dashboard/dashboard-layout";
import { Pages, Drawers } from "./pages/Pages";
import { Panel } from "./components/Common";

const Portal = lazy(() => import("./pages/Portal"));
const Support = lazy(() => import("./pages/Support"));

const defaultMode = import.meta.env.VITE_DATA_MODE || "mock";

function Login({
  accept,
  mock,
  serviceLabel,
}: {
  accept: (u: User) => void;
  mock: boolean;
  serviceLabel: string;
}) {
  const {
    register,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<{ email: string; password: string }>();
  const [reveal, showPassword] = useState(false);
  const [mockRole, setMockRole] = useState<Role>("state_admin");
  const [error, fail] = useState("");
  return (
    <div className="medesk-dashboard center login-screen">
      <form
        className="login panel"
        onSubmit={handleSubmit(async (data) => {
          fail("");
          try {
            if (mock) {
              accept(MOCK_ACCOUNTS[mockRole]);
            } else {
              accept(await api.post<User>("auth/login", data));
            }
          } catch (e) {
            fail(String(e));
          }
        })}
      >
        <h1 className="login-brand">
          <img
            className="brand-lockup"
            src="/epiwatch-logo.webp"
            alt="EpiWatch · Healthcare Intelligence"
          />
        </h1>
        <div className="signin-title">
          <h2>Maharashtra surveillance</h2>
          <small>{serviceLabel} &middot; Fictional demonstration</small>
        </div>
        {mock ? (
          <>
            <p>Local demonstration with fictional activity.</p>
            <label>
              Demonstration account
              <select
                aria-label="Demonstration account"
                value={mockRole}
                onChange={(e) => setMockRole(e.target.value as Role)}
              >
                <option value="state_admin">State admin (state_admin)</option>
                <option value="district_officer">District officer (district_officer)</option>
                <option value="analyst">Analyst (analyst)</option>
                <option value="hospital_reporter">Hospital reporter (hospital_reporter)</option>
                <option value="laboratory_reporter">Laboratory reporter (laboratory_reporter)</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              Officer email
              <input
                type="email"
                required
                autoComplete="username"
                {...register("email")}
              />
            </label>
            <div className="password-field">
              <label htmlFor="login-password">Password</label>
              <input id="login-password" required type={reveal ? "text" : "password"}
                autoComplete="current-password" {...register("password")} />
              <button type="button" className="icon" aria-label={reveal ? "Hide password" : "Show password"}
                onClick={()=>showPassword(!reveal)}>{reveal ? <EyeOff/> : <Eye/>}</button>
            </div>
          </>
        )}
        <button className="primary" disabled={isSubmitting}>
          {isSubmitting ? "Signing in..." : mock ? "Open demonstration" : "Sign in"}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </div>
  );
}

function ReporterWorkspace({
  user,
  logout,
  mock,
  serviceLabel,
}: {
  user: User;
  logout: () => void;
  mock: boolean;
  serviceLabel: string;
}) {
  const [runIndex, setRunIndex] = useState(0);
  const runsQuery = useQuery({
    queryKey: ["portal-runs", user.user_id, user.role],
    queryFn: ({ signal }) =>
      mock ? Promise.resolve([MOCK_PORTAL_RUN]) : api.runs(signal),
  });
  const list = runsQuery.data ?? [];

  useEffect(() => {
    if (!list.length) return;
    const portalIdx = list.findIndex(
      (r) => r.simulation_run_id === "run_portal",
    );
    if (portalIdx >= 0) setRunIndex(portalIdx);
  }, [list.length]);

  const effectiveIndex = Math.min(runIndex, Math.max(0, list.length - 1));

  if (runsQuery.isLoading && !list.length) {
    return (
      <div className="center" aria-live="polite">
        <div className="skeleton" />
        Loading reporting runs…
      </div>
    );
  }

  if (runsQuery.error && !list.length) {
    return (
      <div className="center" aria-live="polite">
        <p role="alert">{String(runsQuery.error)}</p>
        <div className="actions">
          <button onClick={() => runsQuery.refetch()}>Retry</button>
          <button onClick={logout}>Sign out</button>
        </div>
      </div>
    );
  }

  return (
    <PortalSpace.Provider
      value={{
        user,
        mock,
        runs: list,
        runIndex: effectiveIndex,
        selectRun: setRunIndex,
        logout,
        serviceLabel,
      }}
    >
      <DashboardLayout showReplay={false}>
        <Suspense
          fallback={
            <div className="panel skeleton" role="status">
              Loading reporting portal…
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<Navigate to="/portal" replace />} />
            <Route path="/portal/*" element={<Portal />} />
            <Route path="/settings" element={<Support />} />
            <Route path="/help" element={<Support />} />
            <Route
              path="*"
              element={
                <Panel title="Access denied">
                  <p>
                    Analytical dashboards and administrative screens are unavailable for{" "}
                    {user.role.replaceAll("_", " ")} accounts.
                  </p>
                  <Link className="primary" to="/portal">
                    Open Reporting Portal
                  </Link>
                </Panel>
              }
            />
          </Routes>
        </Suspense>
      </DashboardLayout>
    </PortalSpace.Provider>
  );
}

function AnalyticsWorkspace({
  user,
  logout,
  generation,
  mock,
  serviceLabel,
}: {
  user: User;
  logout: () => void;
  generation: React.MutableRefObject<number>;
  mock: boolean;
  serviceLabel: string;
}) {
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  // Retain only the run ID, scoped to the signed-in user and data mode.
  // Resolve it against the authorized run list before loading any snapshot.
  const runStorageKey = `epi_run_${mock ? "mock" : "backend"}_${user.user_id}`;
  const [selectedRunId, setSelectedRunId] = useState(() => {
    try {
      const link = new URLSearchParams(window.location.hash.slice(1));
      if (!mock && link.get("snapshot") && link.get("run")) return link.get("run")!;
      return sessionStorage.getItem(runStorageKey) ?? "";
    } catch {
      return "";
    }
  });
  function selectRun(id: string) {
    setSelectedRunId(id);
    try {
      sessionStorage.setItem(runStorageKey, id);
    } catch {
      // Storage is optional.
    }
  }
  const [remote, publish] = useState<Snapshot>(),
    [date, simulate] = useState("2023-09-19");
  const [requestedDistrict, setRequestedDistrict] = useState<string>("");
  const [extraDetails, setExtraDetails] = useState<Record<string, District>>({});
  const view = useView(),
    client = useQueryClient();
  const lock = useRef(false);

  const geography = useQuery({
    queryKey: ["geo"],
    queryFn: async () => {
      const r = await fetch("/geography/maharashtra.json");
      if (!r.ok) throw Error("Map unavailable");
      return r.json() as Promise<Geo>;
    },
    staleTime: Infinity,
  });

  const runs = useQuery({
    queryKey: ["runs", user.user_id, user.role],
    queryFn: ({ signal }) => (mock ? demoRuns : api.runs(signal)),
  });
  const list = runs.data ?? [],
    run = list.find((r) => r.simulation_run_id === selectedRunId) ?? list[0];

  const { pathname } = useLocation();
  const historyPage = ["/", "/pulse", "/echo", "/nexus", "/horizon", "/prism", "/data-trust"].includes(pathname);
  const [past, setPast] = useState<{ runId: string; pin: string } | undefined>(() => {
    const link = new URLSearchParams(window.location.hash.slice(1));
    const runId = link.get("run"), pin = link.get("snapshot");
    return !mock && runId && pin ? { runId, pin } : undefined;
  });
  const historyPin = historyPage && past?.runId === run?.simulation_run_id ? past?.pin : undefined;
  useEffect(() => {
    if (!historyPage || (run && past?.runId !== run.simulation_run_id)) setPast(undefined);
    if (new URLSearchParams(window.location.hash.slice(1)).has("snapshot"))
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }, [historyPage, run?.simulation_run_id, past?.runId]);
  const selectedPin = historyPin ?? run?.current_inference_run_id;

  // Mock mode builds full snapshot synchronously
  const mockSnap = useQuery<Snapshot>({
    placeholderData: (previous) => previous,
    queryKey: [
      "mock-snapshot",
      user.user_id,
      user.role,
      run?.simulation_run_id,
      date,
    ],
    enabled: Boolean(mock && run && geography.data),
    queryFn: () => demo(geography.data!, run!.simulation_run_id, date),
  });

  // Backend mode: Stage 1 (Overview first!)
  const overviewQuery = useQuery<Snapshot>({
    queryKey: [
      "overview",
      user.user_id,
      user.role,
      run?.simulation_run_id,
      selectedPin,
    ],
    enabled: Boolean(!mock && run && geography.data),
    queryFn: ({ signal }) => api.loadOverviewSnapshot({ ...run!, current_inference_run_id: selectedPin ?? null }, user, signal),
  });

  const baseSnap = mock ? mockSnap.data : overviewQuery.data;
  const activeRunId = baseSnap?.run ?? "";
  const activePin = baseSnap?.pin ?? "";

  // Stage 2: Optional /api/dashboard bulk read (36 districts/page) with 404 fallback
  const bulkQuery = useQuery({
    queryKey: ["dashboard-bulk", user.user_id, user.role, activeRunId, activePin],
    enabled: Boolean(!mock && activeRunId && activePin),
    queryFn: ({ signal }) =>
      api.tryDashboardBulk(activeRunId, activePin, signal),
  });

  const bulkSupported = bulkQuery.data?.supported ?? true;
  const focusDistrictId =
    requestedDistrict || view.detail || view.district || baseSnap?.rows[0]?.id || "";

  // Reset per-pin detail cache when published pin changes
  useEffect(() => {
    setExtraDetails({});
    setRequestedDistrict("");
  }, [activeRunId, activePin]);

  // Stage 2 Fallback: Fetch ONLY the active district on demand when /api/dashboard is unsupported (404)
  const districtDetailQuery = useQuery({
    queryKey: [
      "district-detail",
      user.user_id,
      user.role,
      activeRunId,
      activePin,
      focusDistrictId,
    ],
    enabled: Boolean(
      !mock &&
        activeRunId &&
        activePin &&
        focusDistrictId &&
        bulkQuery.isFetched &&
        !bulkSupported &&
        !extraDetails[focusDistrictId],
    ),
    queryFn: ({ signal }) =>
      api.fetchDistrictDetail(activeRunId, activePin, focusDistrictId, signal),
  });

  useEffect(() => {
    if (!districtDetailQuery.data || !baseSnap || !focusDistrictId) return;
    const baseRow = baseSnap.rows.find((r) => r.id === focusDistrictId);
    if (!baseRow) return;
    const merged = api.mergeDistrictDetail(baseRow, districtDetailQuery.data);
    setExtraDetails((prev) => ({
      ...prev,
      [focusDistrictId]: merged,
    }));
  }, [districtDetailQuery.data, focusDistrictId, activePin]);

  const composedBackendSnap = useMemo<Snapshot | undefined>(() => {
    if (mock || !overviewQuery.data) return undefined;
    const base = overviewQuery.data;
    if (bulkQuery.data?.supported && bulkQuery.data.districts.length) {
      const byId = new Map(
        bulkQuery.data.districts.map((d) => [d.district_id, d]),
      );
      return {
        ...base,
        dashboardBulk: true,
        rows: base.rows.map((row) => {
          const d = byId.get(row.id);
          return d ? api.mergeDistrictDetail(row, d) : row;
        }),
      };
    }
    const detailIssues = districtDetailQuery.data?.issues ?? [];
    return {
      ...base,
      issues: [...new Set([...base.issues, ...detailIssues])],
      rows: base.rows.map((row) => extraDetails[row.id] ?? row),
    };
  }, [
    mock,
    overviewQuery.data,
    bulkQuery.data,
    extraDetails,
    districtDetailQuery.data,
  ]);

  useEffect(() => {
    if (!mock && composedBackendSnap) {
      publish(composedBackendSnap);
    }
  }, [composedBackendSnap]);

  const s = mock ? mockSnap.data : (composedBackendSnap ?? (remote?.pin === selectedPin && remote?.run === run?.simulation_run_id ? remote : undefined));

  useLayoutEffect(() => {
    view.set({
      alert: "",
      detail: "",
      plan: undefined,
      cases: s?.cases ?? [],
    });
  }, [s?.pin, s?.cases]);

  async function browseDate(target: string) {
    if (!run?.current_as_of_timestamp || !historyPage || lock.current) return;
    const latest = api.dateIST(run.current_as_of_timestamp);
    if (!target || target < run.start_date || target > latest) return;
    fail("");
    if (target === latest) { setPast(undefined); return; }
    lock.current = true;
    wait(true);
    try {
      const prefix = ["overview", user.user_id, user.role, run.simulation_run_id];
      const cached = client.getQueriesData<Snapshot>({ queryKey: prefix })
        .find(([, snap]) => snap?.date === target)?.[1];
      const pin = cached?.pin ?? (await api.get<{ inference_run_id: string }>("replay/snapshot", {
        simulation_run_id: run.simulation_run_id, date: target,
      })).inference_run_id;
      await client.fetchQuery({
        queryKey: [...prefix, pin],
        queryFn: ({ signal }) => api.loadOverviewSnapshot({ ...run, current_inference_run_id: pin }, user, signal),
      });
      setPast({ runId: run.simulation_run_id, pin });
    } catch (e) {
      fail(String(e));
    } finally {
      lock.current = false;
      wait(false);
    }
  }

  async function choose(r: Run, target: string) {
    if (
      lock.current ||
      !s ||
      target < r.start_date ||
      target > r.end_date
    )
      return;
    const switching = r.simulation_run_id !== s.run;
    if (mock) {
      if (switching) {
        selectRun(r.simulation_run_id);
        view.set({ ...initial });
      }
      simulate(target);
      return;
    }
    if (
      !switching &&
      (!hasPermission(user, "replay:run") ||
        (!view.playing &&
          !confirm(r.interactive && r.data_mode === "simulation" && r.simulation_run_id === "sim_001"
            ? "Close Solapur reporting and run the analysis for " + target + "? Missing reports may leave the district unscored."
            : "Publish a new simulation snapshot for " + target + "?")))
    )
      return;
    const epoch = generation.current;
    lock.current = true;
    wait(true);
    fail("");
    try {
      let updated = r;
      if (!switching) {
        const job = await api.post<{
          job_id: string;
          inference_run_id: string;
        }>("replay/day", {
          simulation_run_id: r.simulation_run_id,
          target_date: target,
          expected_state_version: r.state_version,
        });
        for (let attempt = 0; attempt < 90; attempt++) {
          if (generation.current !== epoch) return;
          const result = await client.fetchQuery({
            queryKey: ["job", user.user_id, job.job_id],
            staleTime: 0,
            queryFn: ({ signal }) =>
              api.get<{ status: string; error_summary: string }>(
                "jobs/" + job.job_id,
                { simulation_run_id: r.simulation_run_id },
                signal,
              ),
          });
          if (result.status === "failed")
            throw Error(result.error_summary || "Replay failed");
          if (["succeeded", "partial"].includes(result.status)) break;
          if (attempt === 89)
            throw Error("Polling timed out. Check the run before retrying.");
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        const current = await api.runs();
        const found = current.find(
          (x) => x.simulation_run_id === r.simulation_run_id,
        );
        if (!found || found.current_inference_run_id !== job.inference_run_id)
          throw Error("Published pointer changed. Reload the run.");
        updated = found;
      }
      const nextOverview = await client.fetchQuery({
        queryKey: [
          "overview",
          user.user_id,
          user.role,
          updated.simulation_run_id,
          updated.current_inference_run_id,
        ],
        staleTime: 0,
        queryFn: ({ signal }) => api.loadOverviewSnapshot(updated, user, signal),
      });
      if (generation.current !== epoch) return;
      client.setQueryData(
        ["runs", user.user_id, user.role],
        list.map((x) => (x === r ? updated : x)),
      );
      if (switching) {
        selectRun(r.simulation_run_id);
        view.set(initial);
      }
      publish(nextOverview);
    } catch (e) {
      fail(String(e));
      view.set({ playing: false });
    } finally {
      lock.current = false;
      wait(false);
    }
  }

  useEffect(() => {
    if (!view.playing || busy || !s || !run) return;
    if (s.date >= run.end_date) {
      view.set({ playing: false });
      return;
    }
    const timer = setTimeout(
      () => choose(run, shift(s.date, 1)),
      2500 / view.speed,
    );
    return () => clearTimeout(timer);
  }, [view.playing, view.speed, s?.pin, busy]);

  const failure = runs.error || overviewQuery.error || mockSnap.error || geography.error;
  if (!s || !geography.data || !s.rows.length) {
    return (
      <div className="center" aria-live="polite">
        {!failure && !s && <div className="skeleton" />}
        <p>
          {failure?.message ??
            (runs.data && !list.length
              ? "No runs available"
              : s
                ? "No districts available"
                : "Loading surveillance snapshot…")}
        </p>
        <div className="actions">
          <button className="control" onClick={() => window.location.reload()}>
            Reload
          </button>
          <button className="control" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const d = s.rows.find((x) => x.id === view.district) ?? s.rows[0];
  const rows = view.district ? [d] : s.rows;
  const admin = user.role === "state_admin";

  return (
    <Space.Provider
      value={{
        s,
        user,
        mock,
        rows,
        d,
        geo: geography.data,
        admin,
        canWrite: !historyPin && hasPermission(user, "investigations:write"),
        browseDate: historyPage && !mock && run?.interactive ? browseDate : undefined,
        viewingHistory: Boolean(historyPin),
        name: (id) => s.rows.find((x) => x.id === id)?.name ?? id,
        logout,
        runs: list,
        choose,
        busy,
        serviceLabel,
        loadingDistrict:
          districtDetailQuery.isFetching || bulkQuery.isFetching,
        requestDistrictDetail: (id: string) => {
          if (id && !mock && !bulkSupported && !extraDetails[id]) {
            setRequestedDistrict(id);
          }
        },
        reload: () => {
          void overviewQuery.refetch();
          void bulkQuery.refetch();
        },
      }}
    >
      <DashboardLayout>
        {(error || failure) && (
          <div role="alert" className="warning">
            {error || failure?.message}{" "}
            <button
              className="control"
              onClick={() => {
                fail("");
                void runs.refetch();
                void overviewQuery.refetch();
              }}
            >
              Refresh state
            </button>
          </div>
        )}
        <Suspense
          fallback={
            <div className="panel skeleton" role="status">
              Loading workspace…
            </div>
          }
        >
          <Pages />
        </Suspense>
      </DashboardLayout>
      <Drawers />
    </Space.Provider>
  );
}

export default function App({
  dataMode = defaultMode,
}: {
  dataMode?: string;
} = {}) {
  const mode = dataMode;
  const mock = mode === "mock";
  const serviceLabel = mock ? "Local mock" : "Express API";
  const [user, accept] = useState<User | null>(
    mock ? MOCK_ACCOUNTS.state_admin : null,
  );
  const [checking, check] = useState(!mock);
  const view = useView(),
    navigate = useNavigate(),
    location = useLocation(),
    client = useQueryClient();
  const generation = useRef(0);

  function clear() {
    generation.current++;
    api.clearSessionState();
    void client.cancelQueries();
    client.clear();
    accept(null);
    view.set(initial);
    navigate("/login", { replace: true });
  }

  async function logout() {
    try {
      if (!mock) await api.post("auth/logout", {});
    } catch {
      // Clear local state regardless of remote logout response
    } finally {
      clear();
    }
  }

  useEffect(() => {
    if (mode === "backend") {
      api
        .get<User>("auth/me")
        .then(accept)
        .catch(() => accept(null))
        .finally(() => check(false));
    }
    window.addEventListener("session-ended", clear);
    return () => window.removeEventListener("session-ended", clear);
  }, [mode]);

  useEffect(() => {
    if (!user || mock) return;
    const timer = setInterval(
      () => api.rotate().catch(() => clear()),
      240000,
    );
    return () => clearInterval(timer);
  }, [user, mock]);

  if (!["backend", "mock"].includes(mode)) return <p>Invalid VITE_DATA_MODE</p>;
  if (checking) return <div className="center">Checking session…</div>;

  if (!user) {
    if (location.pathname !== "/login") {
      return (
        <Navigate
          to="/login"
          replace
          state={{ from: location.pathname + location.search }}
        />
      );
    }
    return (
      <Login
        mock={mock}
        serviceLabel={serviceLabel}
        accept={(u) => {
          generation.current++;
          void client.cancelQueries();
          client.clear();
          view.set(initial);
          accept(u);
        }}
      />
    );
  }

  if (location.pathname === "/login") {
    const from = (location.state as { from?: string } | null)?.from;
    const dest =
      from && from !== "/login" && canAccessRoute(user, from)
        ? from
        : homeRouteForRole(user.role);
    return <Navigate to={dest} replace />;
  }

  if (isReporterRole(user.role)) {
    return (
      <ReporterWorkspace
        user={user}
        logout={logout}
        mock={mock}
        serviceLabel={serviceLabel}
      />
    );
  }

  return (
    <AnalyticsWorkspace
      user={user}
      logout={logout}
      generation={generation}
      mock={mock}
      serviceLabel={serviceLabel}
    />
  );
}
