// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import geography from "../../public/geography/maharashtra.json";
import type { Geo, Snapshot, User } from "../model";
import {
  fetchAllFacilitiesForDistrict,
  loadOverviewSnapshot,
  snapshot,
} from "../services/api";
import Atlas from "../components/Atlas";
import { Space } from "../store/view";

const geo = geography as Geo;

describe("36-district scalability, 203-facility pagination, and request reduction", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("loads 36 districts in 6 calls with /api/dashboard (and 11 in on-demand fallback) vs 221 legacy calls, and paginates 203 facilities", async () => {
    const districts36 = Array.from({ length: 36 }, (_, i) => ({
      district_id: `LOAD-${10 + i}`,
      name: geo.features[i].properties.name,
      reported_cases: 10 + i,
      risk_index: 50,
      reliability: 0.9,
      investigation_priority: "medium",
    }));

    const facilities203 = Array.from({ length: 203 }, (_, i) => ({
      facility_id: `FAC-${100 + i}`,
      district_id: "LOAD-10",
      name: `Site ${i}`,
      facility_type: "hospital",
      location: null,
      synthetic: true,
      capabilities: ["hospital"],
    }));

    const user: User = {
      user_id: "demo_state_admin",
      email: "state_admin@demo.invalid",
      role: "state_admin",
      district_ids: [],
      facility_ids: [],
    };
    const run = {
      simulation_run_id: "run_scale",
      start_date: "2023-09-17",
      end_date: "2023-09-19",
      state_version: 1,
      current_as_of_timestamp: "2023-09-17T18:29:59Z",
      current_inference_run_id: "inf_scale",
      data_mode: "mock",
    };

    const meta = {
      request_id: "req_scale",
      simulation_run_id: "run_scale",
      inference_run_id: "inf_scale",
      as_of_timestamp: "2023-09-17T18:29:59Z",
      data_mode: "mock",
      status: "ok",
      quality_flags: [],
    };

    let bulkEnabled = true;
    const calls: string[] = [];

    class MockXHR {
      method = "GET";
      url = "";
      status = 200;
      statusText = "OK";
      responseText = "";
      response = "";
      readyState = 0;
      listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
      onload: (() => void) | null = null;
      onloadend: (() => void) | null = null;
      onreadystatechange: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader() {}
      addEventListener(type: string, cb: (...args: unknown[]) => void) {
        (this.listeners[type] ??= []).push(cb);
      }
      removeEventListener(type: string, cb: (...args: unknown[]) => void) {
        this.listeners[type] = (this.listeners[type] ?? []).filter((x) => x !== cb);
      }
      getAllResponseHeaders() {
        return "content-type: application/json\r\n";
      }
      getResponseHeader(k: string) {
        return k.toLowerCase() === "content-type" ? "application/json" : null;
      }
      abort() {}
      send() {
        const parsed = new URL(this.url, "http://localhost");
        const path = parsed.pathname.replace(/^\/api\//, "");
        calls.push(path);

        const respond = (status: number, body: unknown) => {
          this.status = status;
          this.statusText = status === 200 ? "OK" : "Error";
          this.responseText = JSON.stringify(body);
          this.response = this.responseText;
          this.readyState = 4;
          queueMicrotask(() => {
            this.onreadystatechange?.();
            this.onload?.();
            this.onloadend?.();
            for (const fn of this.listeners.load ?? []) fn({});
            for (const fn of this.listeners.loadend ?? []) fn({});
          });
        };

        if (path === "overview") {
          return respond(200, {
            data: {
              summary: {
                reported_cases: 990,
                active_candidate_alerts: 2,
                blind_spot_districts: 1,
                high_priority_districts: 4,
              },
              districts: districts36,
            },
            meta,
          });
        }
        if (path === "alerts" || path === "clusters" || path === "investigations") {
          return respond(200, {
            data: [],
            meta: { ...meta, page: 1, limit: 200, total: 0 },
          });
        }
        if (path === "data-quality") {
          return respond(200, {
            data: {
              sources: [],
              quality_flags: [],
              coverage: { districts: 36, observed: 36 },
              model_statuses: {
                pulse: "ok",
                echo: "ok",
                nexus: "ok",
                horizon: "ok",
                prism: "ok",
                shield: "ok",
              },
            },
            meta,
          });
        }
        if (path === "dashboard") {
          if (!bulkEnabled) {
            return respond(404, {
              error: { code: "NOT_FOUND", message: "Unknown route", details: [] },
              meta: { request_id: "req_404" },
            });
          }
          return respond(200, {
            data: {
              model_statuses: {
                pulse: "ok",
                echo: "ok",
                nexus: "ok",
                horizon: "ok",
                prism: "ok",
                shield: "ok",
              },
              districts: districts36.map((d) => ({
                district_id: d.district_id,
                partial: false,
                surveillance: [],
                reporting: {
                  expected_reports: 1,
                  received_reports: 1,
                  completeness: 1,
                  timeliness: 1,
                  blind_spot: false,
                  affected_facility_ids: [],
                  history: [],
                },
                forecast: {
                  district_id: d.district_id,
                  target_definition: "reported_cases",
                  model_version: "v1",
                  points: [],
                },
                resources: {
                  district_id: d.district_id,
                  observed: { staffed_beds: 10, occupied_beds: 5 },
                  forecasts: [],
                },
                risk: {
                  district_id: d.district_id,
                  risk_index: 50,
                  reliability: 0.9,
                  investigation_priority: "medium",
                  model_version: "v1",
                  evidence: [],
                },
              })),
            },
            meta: { ...meta, page: 1, limit: 36, total: 36 },
          });
        }
        if (path === "facilities") {
          const page = Number(parsed.searchParams.get("page") || 1);
          const limit = Number(parsed.searchParams.get("limit") || 50);
          const slice = facilities203.slice((page - 1) * limit, page * limit);
          return respond(200, {
            data: slice,
            meta: { ...meta, page, limit, total: 203 },
          });
        }
        if (path.startsWith("surveillance/")) return respond(200, { data: [], meta });
        if (path.startsWith("reporting/"))
          return respond(200, {
            data: {
              expected_reports: 1,
              received_reports: 1,
              completeness: 1,
              timeliness: 1,
              blind_spot: false,
              affected_facility_ids: [],
              history: [],
            },
            meta,
          });
        if (path.startsWith("forecast/"))
          return respond(200, { data: { points: [], model_version: null }, meta });
        if (path.startsWith("resources/"))
          return respond(200, {
            data: { observed: { staffed_beds: 10, occupied_beds: 5 }, forecasts: [] },
            meta,
          });
        if (path.startsWith("risk/"))
          return respond(200, { data: { evidence: [], model_version: null }, meta });
        return respond(404, { error: { message: "Not found" }, meta });
      }
    }

    vi.stubGlobal("XMLHttpRequest", MockXHR);

    // 1. Bulk /api/dashboard path across 36 districts: 6 calls (vs 221 legacy calls!)
    const controller = new AbortController();
    const bulkSnap = await snapshot(run, user, controller.signal);
    expect(bulkSnap.rows).toHaveLength(36);
    expect(calls.length).toBe(6);
    expect(calls.filter((c) => c === "facilities")).toHaveLength(0);

    // 2. Fallback on-demand path when /api/dashboard returns 404 (no 216-call fan-out!)
    calls.length = 0;
    bulkEnabled = false;
    const fallbackSnap = await snapshot(run, user, controller.signal);
    expect(fallbackSnap.rows).toHaveLength(36);
    expect(fallbackSnap.rows.filter((r) => r.detailLoaded)).toHaveLength(1);
    expect(calls.length).toBe(11);
    expect(calls.filter((c) => c === "facilities")).toHaveLength(0);

    // 3. Server-side pagination past 200 (203 facilities in 2 pages)
    calls.length = 0;
    const all203 = await fetchAllFacilitiesForDistrict(
      "run_scale",
      "LOAD-10",
      "inf_scale",
      controller.signal,
    );
    expect(all203).toHaveLength(203);
    expect(calls.filter((c) => c === "facilities")).toHaveLength(2);
    expect(all203.at(-1)?.facility_id).toBe("FAC-302");
    expect(typeof loadOverviewSnapshot).toBe("function");
  });
});

describe("Atlas district ID matching and unmapped demo districts", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps unmatched ADM2 polygons neutral and renders selectable unmapped demo district buttons", async () => {
    const snap: Snapshot = {
      run: "run_portal",
      pin: "inf_portal_2",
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
        },
        {
          id: "DEMO-D02",
          name: "Demo district B",
          cases: 6,
          risk: null,
          reliability: 0.4,
          priority: "medium",
          history: [],
          points: [],
          demands: [],
          beds: 100,
          occupied: 60,
          timeliness: 1,
          expected: 2,
          received: 1,
          blind: true,
          version: null,
          evidence: [],
        },
      ],
      alerts: [],
      clusters: [],
      cases: [],
      facilities: [],
      issues: [],
      sources: [],
      engines: {},
      flags: [],
    };
    const user: User = {
      user_id: "demo_district_officer",
      email: "district_officer@demo.invalid",
      role: "district_officer",
      district_ids: ["DEMO-D01", "DEMO-D02"],
      facility_ids: [],
    };

    const requestDetailSpy = vi.fn();
    render(
      <MemoryRouter>
        <Space.Provider
          value={{
            s: snap,
            user,
            geo,
            mock: false,
            rows: snap.rows,
            d: snap.rows[0],
            canWrite: true,
            admin: false,
            name: (id) => id,
            logout: () => {},
            reload: () => {},
            runs: [],
            choose: () => {},
            busy: false,
            requestDistrictDetail: requestDetailSpy,
          }}
        >
          <Atlas />
        </Space.Provider>
      </MemoryRouter>,
    );

    const demoBtn = await screen.findByRole("button", {
      name: /Demo district A/,
    });
    expect(screen.getByText(/Unmapped demo districts/i)).toBeDefined();
    const picker = screen.getByRole("combobox", { name: "Real facility locations" });
    const url = "https://www.manipalhospitals.com/baner/contact-us/";
    fireEvent.change(picker, { target: { value: url } });
    expect(screen.getByRole("link", { name: /Provider source/ }).getAttribute("href")).toBe(url);
    expect(screen.getByText(/18.56625, 73.769639/)).toBeDefined();
    expect(requestDetailSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hospitals" }));
    expect(screen.queryByRole("link", { name: /Provider source/ })).toBeNull();
    fireEvent.click(demoBtn);
    expect(requestDetailSpy).toHaveBeenCalledWith("DEMO-D01");
  });
});
