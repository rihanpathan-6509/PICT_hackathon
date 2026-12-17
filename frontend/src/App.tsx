import { useState, useLayoutEffect, useEffect, useRef, Suspense } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useNavigate, useLocation } from "react-router-dom";
import { type User, type Run, type Snapshot, type Geo, shift } from "./model";
import * as api from "./services/api";
import { demo, demoRuns } from "./services/mock";
import { initial, Space, useView } from "./store/view";
import DashboardLayout from "./components/watermelon/medesk-dashboard/dashboard-layout";
import { Pages, Drawers } from "./pages/Pages";

const mockUser: User = {
  user_id: "demo",
  email: "officer@demo.local",
  role: "state_admin",
  district_ids: [],
};
const mode = import.meta.env.VITE_DATA_MODE || "mock";
const mock = mode === "mock";
function Login({ accept }: { accept: (u: User) => void }) {
  const {
    register,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<{ email: string; password: string }>();
  const [error, fail] = useState("");
  return (
    <div className="medesk-dashboard center">
      <form
        className="login panel"
        onSubmit={handleSubmit(async (data) => {
          try {
            accept(mock ? mockUser : await api.post<User>("auth/login", data));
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
        <p>Maharashtra · Surveillance workspace</p>
        {mock ? (
          <p>Local demonstration with fictional activity.</p>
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
            <label>
              Password
              <input
                required
                type="password"
                autoComplete="current-password"
                {...register("password")}
              />
            </label>
          </>
        )}
        <button className="primary" disabled={isSubmitting}>
          {mock ? "Open demonstration" : "Sign in"}
        </button>
        <p role="alert">{error}</p>
      </form>
    </div>
  );
}
export default function App() {
  const [user, accept] = useState<User | null>(mock ? mockUser : null);
  const [checking, check] = useState(!mock),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [remote, publish] = useState<Snapshot>(),
    [index, select] = useState(0),
    [date, simulate] = useState("2023-09-19");
  const view = useView(),
    navigate = useNavigate(),
    location = useLocation(),
    client = useQueryClient();
  const lock = useRef(false),
    generation = useRef(0);
  function clear() {
    generation.current++;
    accept(null);
    publish(undefined);
    client.clear();
    view.set(initial);
    select(0);
    simulate("2023-09-19");
    navigate("/login");
  }
  async function logout() {
    try {
      if (!mock) await api.post("auth/logout", {});
      clear();
    } catch (e) {
      fail(String(e));
    }
  }
  useEffect(() => {
    if (mode === "backend")
      api
        .get<User>("auth/me")
        .then(accept)
        .catch(() => accept(null))
        .finally(() => check(false));
    window.addEventListener("session-ended", clear);
    return () => window.removeEventListener("session-ended", clear);
  }, []);
  useEffect(() => {
    if (!user || mock) return;
    const timer = setInterval(
      () => api.rotate().catch(() => fail("Session refresh failed")),
      240000,
    );
    return () => clearInterval(timer);
  }, [user]);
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
    queryKey: ["runs", user?.user_id],
    queryFn: ({ signal }) => (mock ? demoRuns : api.runs(signal)),
    enabled: !!user,
  });
  const list = runs.data ?? [],
    run = list[index];
  const snap = useQuery<Snapshot>({
    placeholderData: mock ? (previous) => previous : undefined,
    queryKey: [
      "snapshot",
      user?.user_id,
      run?.simulation_run_id,
      run?.current_inference_run_id,
      mock ? date : "",
    ],
    enabled: !!(user && run && geography.data),
    queryFn: ({ signal }) =>
      mock
        ? demo(geography.data!, run.simulation_run_id, date)
        : api.snapshot(run, user!, signal),
  });
  const s = mock ? snap.data : (remote ?? snap.data);
  useEffect(() => {
    if (!mock && snap.data) publish(snap.data);
  }, [snap.data]);
  useLayoutEffect(() => {
    view.set({ alert: "", detail: "", plan: undefined, cases: s?.cases ?? [] });
  }, [s?.pin, s?.cases]);
  async function choose(r: Run, target: string) {
    if (
      lock.current ||
      !s ||
      !user ||
      target < r.start_date ||
      target > r.end_date
    )
      return;
    const switching = r.simulation_run_id !== s.run;
    if (mock) {
      if (switching) {
        select(list.indexOf(r));
        view.set({ ...initial });
      }
      simulate(target);
      return;
    }
    if (
      !switching &&
      (user.role !== "state_admin" ||
        (!view.playing &&
          !confirm("Publish a new simulation snapshot for " + target + "?")))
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
            queryKey: ["job", job.job_id],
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
      const next = await client.fetchQuery({
        queryKey: [
          "snapshot",
          user.user_id,
          updated.simulation_run_id,
          updated.current_inference_run_id,
          "",
        ],
        staleTime: 0,
        queryFn: ({ signal }) => api.snapshot(updated, user, signal),
      });
      if (generation.current !== epoch) return;
      client.setQueryData(
        ["runs", user.user_id],
        list.map((x) => (x === r ? updated : x)),
      );
      if (switching) {
        select(list.indexOf(r));
        view.set(initial);
      }
      publish(next);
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
  if (!["backend", "mock"].includes(mode)) return <p>Invalid VITE_DATA_MODE</p>;
  if (checking) return <div className="center">Checking session…</div>;
  if (!user || location.pathname === "/login")
    return (
      <Login
        accept={(u) => {
          accept(u);
          navigate("/");
        }}
      />
    );
  const failure = runs.error || snap.error || geography.error;
  if (!s || !geography.data || !s.rows.length)
    return (
      <div className="center" aria-live="polite">
        {!failure && !s && <div className="skeleton" />}
        {failure?.message ??
          (runs.data && !list.length
            ? "No runs available"
            : s
              ? "No districts available"
              : "Loading surveillance snapshot…")}
        <button onClick={() => window.location.reload()}>Reload</button>
        <button onClick={logout}>Sign out</button>
      </div>
    );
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
        canWrite: admin || user.role === "district_officer",
        name: (id) => s.rows.find((x) => x.id === id)?.name ?? id,
        logout,
        runs: list,
        choose,
        busy,
        reload: () => snap.refetch(),
      }}
    >
      <DashboardLayout>
        {(error || failure) && (
          <div role="alert" className="warning">
            {error || failure?.message}{" "}
            <button
              onClick={() => {
                fail("");
                runs.refetch();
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
