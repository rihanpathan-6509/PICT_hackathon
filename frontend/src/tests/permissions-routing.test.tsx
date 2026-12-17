// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import App from "../App";
import { ThemeProvider } from "../components/watermelon/medesk-dashboard/components/medesk/theme-provider";
import type { User } from "../model";
import {
  canAccessRoute,
  channelsForRoleAndFacility,
  hasPermission,
  homeRouteForRole,
  isReporterRole,
} from "../permissions";
import * as apiMod from "../services/api";

describe("named permissions and route guards", () => {
  const hospitalUser: User = {
    user_id: "demo_hospital_reporter",
    email: "hospital_reporter@demo.invalid",
    role: "hospital_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-F01"],
  };
  const labUser: User = {
    user_id: "demo_laboratory_reporter",
    email: "laboratory_reporter@demo.invalid",
    role: "laboratory_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-L01"],
  };
  const officerUser: User = {
    user_id: "demo_district_officer",
    email: "district_officer@demo.invalid",
    role: "district_officer",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  };
  const analystUser: User = {
    user_id: "demo_analyst",
    email: "analyst@demo.invalid",
    role: "analyst",
    district_ids: ["DEMO-D01", "DEMO-D02"],
    facility_ids: [],
  };
  const adminUser: User = {
    user_id: "demo_state_admin",
    email: "state_admin@demo.invalid",
    role: "state_admin",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  };

  it("enforces role permissions and home routes", () => {
    expect(isReporterRole("hospital_reporter")).toBe(true);
    expect(isReporterRole("laboratory_reporter")).toBe(true);
    expect(isReporterRole("analyst")).toBe(false);

    expect(homeRouteForRole("hospital_reporter")).toBe("/portal");
    expect(homeRouteForRole("laboratory_reporter")).toBe("/portal");
    expect(homeRouteForRole("district_officer")).toBe("/");
    expect(homeRouteForRole("analyst")).toBe("/");
    expect(homeRouteForRole("state_admin")).toBe("/");

    for (const reporter of [hospitalUser, labUser]) {
      expect(hasPermission(reporter, "portal:submit")).toBe(true);
      expect(hasPermission(reporter, "analytics:view")).toBe(false);
      expect(hasPermission(reporter, "investigations:read")).toBe(false);
      expect(canAccessRoute(reporter, "/portal")).toBe(true);
      expect(canAccessRoute(reporter, "/portal/csv")).toBe(true);
      expect(canAccessRoute(reporter, "/")).toBe(false);
      expect(canAccessRoute(reporter, "/pulse")).toBe(false);
      expect(canAccessRoute(reporter, "/bridge")).toBe(false);
      expect(canAccessRoute(reporter, "/monitoring")).toBe(false);
      expect(canAccessRoute(reporter, "/accounts")).toBe(false);
    }

    expect(hasPermission(analystUser, "analytics:view")).toBe(true);
    expect(hasPermission(analystUser, "investigations:read")).toBe(false);
    expect(hasPermission(analystUser, "planning:simulate")).toBe(false);
    expect(hasPermission(analystUser, "portal:monitor")).toBe(false);
    expect(canAccessRoute(analystUser, "/")).toBe(true);
    expect(canAccessRoute(analystUser, "/pulse")).toBe(true);
    expect(canAccessRoute(analystUser, "/shield")).toBe(false);
    expect(canAccessRoute(analystUser, "/bridge")).toBe(false);
    expect(canAccessRoute(analystUser, "/monitoring")).toBe(false);
    expect(canAccessRoute(analystUser, "/accounts")).toBe(false);
    expect(canAccessRoute(analystUser, "/portal")).toBe(false);

    expect(hasPermission(officerUser, "portal:monitor")).toBe(true);
    expect(hasPermission(officerUser, "planning:simulate")).toBe(true);
    expect(hasPermission(officerUser, "planning:allocate")).toBe(false);
    expect(hasPermission(officerUser, "accounts:manage")).toBe(false);
    expect(canAccessRoute(officerUser, "/monitoring")).toBe(true);
    expect(canAccessRoute(officerUser, "/accounts")).toBe(false);

    expect(hasPermission(adminUser, "accounts:manage")).toBe(true);
    expect(hasPermission(adminUser, "replay:run")).toBe(true);
    expect(canAccessRoute(adminUser, "/accounts")).toBe(true);
    expect(canAccessRoute(adminUser, "/portal")).toBe(false);
  });

  it("derives allowed channels from role and facility capabilities", () => {
    expect(
      channelsForRoleAndFacility("hospital_reporter", {
        capabilities: ["hospital", "resources", "lab"],
      }),
    ).toEqual(["hospital", "resources", "lab"]);
    expect(
      channelsForRoleAndFacility("hospital_reporter", {
        capabilities: ["lab"],
      }),
    ).toEqual([]);
    expect(
      channelsForRoleAndFacility("laboratory_reporter", {
        capabilities: ["hospital", "resources", "lab"],
      }),
    ).toEqual(["lab"]);
  });
});

describe("backend mode role routing, zero reporter analytics, and cache isolation", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it(
    "routes laboratory_reporter straight to portal with no analytics/geography queries even without a published snapshot, and clears cache on sign-out",
    async () => {
      const requestedPaths: string[] = [];
      const labIdentity: User = {
        user_id: "demo_laboratory_reporter",
        email: "laboratory_reporter@demo.invalid",
        role: "laboratory_reporter",
        district_ids: ["DEMO-D01"],
        facility_ids: ["DEMO-L01"],
      };

      vi.spyOn(apiMod, "get").mockImplementation(async (path: string) => {
        requestedPaths.push(path);
        if (path === "auth/me") return labIdentity;
        throw Error("Unexpected GET " + path);
      });
      vi.spyOn(apiMod, "post").mockImplementation(async (path: string) => {
        requestedPaths.push(path);
        if (path === "auth/logout") return { status: "ok" };
        throw Error("Unexpected POST " + path);
      });
      vi.spyOn(apiMod, "runs").mockImplementation(async () => {
        requestedPaths.push("simulation-runs");
        return [
          {
            simulation_run_id: "run_portal",
            start_date: "2023-09-17",
            end_date: "2023-09-21",
            state_version: 1,
            current_as_of_timestamp: null,
            current_inference_run_id: null,
            data_mode: "mock",
          },
        ];
      });
      vi.spyOn(apiMod, "fetchAssignedFacilities").mockImplementation(async () => {
        requestedPaths.push("facilities");
        return [
          {
            facility_id: "DEMO-L01",
            district_id: "DEMO-D01",
            name: "Demo laboratory 1",
            facility_type: "laboratory",
            location: null,
            capabilities: ["lab"],
            synthetic: true,
          },
        ];
      });
      vi.spyOn(apiMod, "fetchSchedules").mockImplementation(async () => {
        requestedPaths.push("reports/schedules");
        return {
          data: [
            {
              report_id: "DEMO-L01_lab_2023-09-18",
              facility_id: "DEMO-L01",
              district_id: "DEMO-D01",
              channel: "lab",
              period_start: "2023-09-18",
              period_end: "2023-09-18",
              due_at: "2023-09-18T17:00:00Z",
              clock: "2023-09-18T16:00:00Z",
              status: "due",
              latest_revision: 0,
              next_revision: 1,
              missing: true,
              late: false,
              can_submit: true,
            },
          ],
          meta: { total: 1, page: 1, limit: 20, status: "ok" },
        };
      });
      vi.spyOn(apiMod, "fetchHistory").mockImplementation(async () => {
        requestedPaths.push("reports/history");
        return { data: [], meta: { total: 0, page: 1, limit: 20, status: "ok" } };
      });

      const fetchMock = vi.fn(async (url: string) => {
        requestedPaths.push(String(url));
        return new Response("{}", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={qc}>
          <ThemeProvider defaultTheme="light">
            <MemoryRouter initialEntries={["/"]}>
              <App dataMode="backend" />
            </MemoryRouter>
          </ThemeProvider>
        </QueryClientProvider>,
      );

      await waitFor(
        () => {
          expect(
            screen.getByRole("heading", { name: "Laboratory Reporting Portal" }),
          ).toBeDefined();
        },
        { timeout: 10000 },
      );

      // Zero analytics, geography, or investigation requests were triggered
      expect(requestedPaths).not.toContain("/geography/maharashtra.json");
      expect(requestedPaths).not.toContain("overview");
      expect(requestedPaths).not.toContain("dashboard");
      expect(requestedPaths).not.toContain("investigations");
      expect(requestedPaths).not.toContain("alerts");
      expect(requestedPaths).not.toContain("clusters");

      // Analytical nav links are hidden
      expect(screen.queryByText("Command Centre")).toBeNull();
      expect(screen.queryByText("Shield")).toBeNull();
      expect(screen.queryByText("Bridge")).toBeNull();

      // Sign out clears React Query cache and navigates to login
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
      });
      expect(qc.getQueryCache().getAll()).toHaveLength(0);
    },
    15000,
  );

  it(
    "never queries investigations for analyst and redirects unauthenticated deep links through login",
    async () => {
      const requestedPaths: string[] = [];
      const analystIdentity: User = {
        user_id: "demo_analyst",
        email: "analyst@demo.invalid",
        role: "analyst",
        district_ids: ["DEMO-D01"],
        facility_ids: [],
      };
      let authed = false;
      vi.spyOn(apiMod, "get").mockImplementation(async (path: string) => {
        requestedPaths.push(path);
        if (path === "auth/me") {
          if (!authed) throw Error("401");
          return analystIdentity;
        }
        throw Error("Unexpected GET " + path);
      });
      vi.spyOn(apiMod, "post").mockImplementation(async (path: string) => {
        requestedPaths.push(path);
        if (path === "auth/login") {
          authed = true;
          return analystIdentity;
        }
        return { status: "ok" };
      });
      vi.spyOn(apiMod, "runs").mockResolvedValue([
        {
          simulation_run_id: "run_portal",
          start_date: "2023-09-17",
          end_date: "2023-09-21",
          state_version: 2,
          current_as_of_timestamp: "2023-09-18T18:29:59Z",
          current_inference_run_id: "inf_1",
          data_mode: "mock",
        },
      ]);
      const overviewSpy = vi
        .spyOn(apiMod, "loadOverviewSnapshot")
        .mockResolvedValue({
          run: "run_portal",
          pin: "inf_1",
          date: "2023-09-18",
          asOf: "2023-09-18T18:29:59Z",
          mode: "mock",
          rows: [
            {
              id: "DEMO-D01",
              name: "Demo district A",
              cases: null,
              risk: null,
              reliability: 1,
              priority: "Unknown",
              history: [],
              points: [],
              demands: [],
              beds: 90,
              occupied: 95,
              timeliness: 1,
              expected: 3,
              received: 3,
              blind: null,
              version: null,
              evidence: [],
              detailLoaded: true,
            },
          ],
          alerts: [],
          clusters: [],
          cases: [],
          facilities: [],
          issues: [],
          sources: [],
          engines: { echo: "partial", prism: "unavailable" },
          flags: ["INFERENCE_PENDING"],
        });
      vi.spyOn(apiMod, "tryDashboardBulk").mockResolvedValue({
        supported: true,
        districts: [],
      });

      const geoData = {
        type: "FeatureCollection",
        features: [],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify(geoData), { status: 200 })),
      );

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={qc}>
          <ThemeProvider defaultTheme="light">
            <MemoryRouter initialEntries={["/pulse"]}>
              <App dataMode="backend" />
            </MemoryRouter>
          </ThemeProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(screen.getByLabelText("Officer email")).toBeDefined();
      });
      fireEvent.change(screen.getByLabelText("Officer email"), {
        target: { value: "analyst@demo.invalid" },
      });
      fireEvent.change(screen.getByLabelText("Password"), {
        target: { value: "demo-pass-1234" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

      await waitFor(
        () => {
          expect(
            screen.getByRole("heading", { name: "Outbreak detection" }),
          ).toBeDefined();
        },
        { timeout: 10000 },
      );
      expect(overviewSpy).toHaveBeenCalledTimes(1);
      expect(requestedPaths).not.toContain("investigations");
      expect(screen.queryByText("Bridge")).toBeNull();
      expect(screen.queryByText("Shield")).toBeNull();
      expect(screen.queryByText("Reporting Monitor")).toBeNull();
    },
    15000,
  );
});
