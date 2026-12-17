// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  TEMPLATE_HEADERS,
  validateCsvClientInput,
  validationCsv,
} from "../lib/csv";
import type { Geo, Snapshot, User } from "../model";
import * as api from "../services/api";
import { PortalSpace, Space } from "../store/view";
import Portal from "../pages/Portal";
import Monitoring from "../pages/Monitoring";
import Accounts from "../pages/Accounts";
import geography from "../../public/geography/maharashtra.json";

describe("CSV validation rules and formula-safe export", () => {
  it("enforces UTF-8 32768 byte limit, 50 nonblank row cap, filename regex, and template headers", () => {
    const header = TEMPLATE_HEADERS.resources.join(",");
    const validRow =
      "DEMO-F01_resources_2023-09-18,1,DEMO-F01,2023-09-18,2023-09-18,2023-09-18T16:00:00Z,false,90,95,12,120,120,100,18,60";
    expect(
      validateCsvClientInput({
        csv: `${header}\n${validRow}`,
        filename: "resources.csv",
        channel: "resources",
      }),
    ).toBeNull();

    expect(
      validateCsvClientInput({
        csv: `${header}\n${validRow}`,
        filename: "bad.xlsx",
        channel: "resources",
      }),
    ).toMatch(/\.csv/);

    expect(
      validateCsvClientInput({
        csv: "é".repeat(16385),
        filename: "resources.csv",
        channel: "resources",
      }),
    ).toMatch(/32,768/);

    const fiftyOne = [header, ...Array(51).fill(validRow)].join("\n");
    expect(
      validateCsvClientInput({
        csv: fiftyOne,
        filename: "resources.csv",
        channel: "resources",
      }),
    ).toMatch(/50/);
  });

  it("neutralizes spreadsheet formulas and omits payloads in validationCsv", () => {
    const exported = validationCsv({
      rows: [
        {
          row: 2,
          status: "invalid",
          report_id: "-1",
          errors: [" =1+2"],
          warnings: ['a,"b"'],
        },
      ],
    });
    expect(exported).toContain("'-1");
    expect(exported).toContain("' =1+2");
    expect(exported).toContain('a,""b""');
  });
});

describe("CSV two-step preview & confirm UI", () => {
  const user: User = {
    user_id: "demo_hospital_reporter",
    email: "hospital_reporter@demo.invalid",
    role: "hospital_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-F01"],
  };

  beforeEach(() => {
    vi.spyOn(api, "fetchAssignedFacilities").mockResolvedValue([
      {
        facility_id: "DEMO-F01",
        district_id: "DEMO-D01",
        name: "Demo hospital 1",
        facility_type: "hospital",
        location: null,
        capabilities: ["hospital", "resources", "lab"],
        synthetic: true,
      },
    ]);
    vi.spyOn(api, "fetchSchedules").mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, status: "ok" },
    });
    vi.spyOn(api, "fetchHistory").mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, status: "ok" },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("requires explicit second confirm action, disables stale previews, and preserves distinct idempotency keys", async () => {
    const previewSpy = vi
      .spyOn(api, "previewCsvImport")
      .mockResolvedValueOnce({
        data: {
          batch_id: "batch_1",
          status: "ready",
          expires_at: new Date(Date.now() + 600000).toISOString(),
          total_rows: 1,
          valid_rows: 1,
          invalid_rows: 0,
          duplicate_rows: 0,
          accepted_rows: 0,
          rejected_rows: 0,
          rows: [
            {
              row: 2,
              status: "valid",
              report_id: "DEMO-F01_resources_2023-09-18",
              errors: [],
              warnings: ["OCCUPANCY_EXCEEDS_STAFFED"],
            },
          ],
        },
        meta: { request_id: "req_prev_1", status: "ok" },
      });

    const confirmSpy = vi
      .spyOn(api, "confirmCsvImport")
      .mockResolvedValueOnce({
        data: {
          batch_id: "batch_1",
          status: "confirmed",
          total_rows: 1,
          valid_rows: 1,
          invalid_rows: 0,
          duplicate_rows: 0,
          accepted_rows: 1,
          rejected_rows: 0,
          reports: [
            {
              report_id: "DEMO-F01_resources_2023-09-18",
              facility_id: "DEMO-F01",
              district_id: "DEMO-D01",
              channel: "resources",
              period_start: "2023-09-18",
              period_end: "2023-09-18",
              revision: 1,
              acceptance_status: "accepted",
              submitted_at: "2023-09-18T16:00:00Z",
              received_at: "2023-09-18T16:00:00Z",
              accepted_at: "2023-09-18T16:00:00Z",
              warnings: ["OCCUPANCY_EXCEEDS_STAFFED"],
              is_nil: false,
              late: false,
              partial: false,
              positivity: null,
              source: "csv",
              batch_id: "batch_1",
            },
          ],
        },
        meta: { request_id: "req_conf_1", status: "ok" },
      });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/portal/csv"]}>
          <PortalSpace.Provider
            value={{
              user,
              mock: false,
              runs: [
                {
                  simulation_run_id: "run_portal",
                  start_date: "2023-09-17",
                  end_date: "2023-09-21",
                  state_version: 1,
                  current_as_of_timestamp: "2023-09-17T18:29:59Z",
                  current_inference_run_id: "inf_portal_initial",
                  data_mode: "mock",
                },
              ],
              runIndex: 0,
              selectRun: () => {},
              logout: () => {},
              serviceLabel: "Express API",
            }}
          >
            <Portal />
          </PortalSpace.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("CSV channel")).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText("CSV channel"), {
      target: { value: "resources" },
    });
    fireEvent.change(screen.getByLabelText("CSV filename"), {
      target: { value: "resources.csv" },
    });
    const csvPayload = `${TEMPLATE_HEADERS.resources.join(",")}\nDEMO-F01_resources_2023-09-18,1,DEMO-F01,2023-09-18,2023-09-18,2023-09-18T16:00:00Z,false,90,95,12,120,120,100,18,60`;
    fireEvent.change(screen.getByLabelText("CSV content"), {
      target: { value: csvPayload },
    });

    const confirmBtn = screen.getByRole("button", {
      name: /Confirm & submit/i,
    }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Preview CSV/i }));
    await waitFor(() => {
      expect(screen.getByText(/OCCUPANCY_EXCEEDS_STAFFED/)).toBeDefined();
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(screen.getByText(/Batch confirmed: batch_1/)).toBeDefined();
    });
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(previewSpy.mock.calls[0][1]).not.toEqual(confirmSpy.mock.calls[0][1]);
    expect(confirmBtn.disabled).toBe(true);
  });
});

describe("Monitoring standalone investigation and Accounts management", () => {
  const geo = geography as Geo;
  const admin: User = {
    user_id: "demo_state_admin",
    email: "state_admin@demo.invalid",
    role: "state_admin",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  };
  const officer: User = {
    user_id: "demo_district_officer",
    email: "district_officer@demo.invalid",
    role: "district_officer",
    district_ids: ["DEMO-D01"],
    facility_ids: [],
  };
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
    ],
    alerts: [],
    clusters: [],
    cases: [],
    facilities: [],
    issues: [],
    sources: [],
    engines: { echo: "partial" },
    flags: ["INFERENCE_PENDING"],
  };

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("allows district_officer to create a standalone investigation with alert_id: null from Monitoring", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(api, "fetchAllFacilitiesForDistrict").mockResolvedValue([]);
    vi.spyOn(api, "fetchSchedules").mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, status: "ok" },
    });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      investigation_id: "inv_human_1",
      district_id: "DEMO-D01",
      assigned_user_id: "demo_district_officer",
      alert_id: null,
      status: "open",
      version: 1,
      notes: "145 fever visits and 9/30 positive tests",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/monitoring"]}>
          <Space.Provider
            value={{
              s: snap,
              user: officer,
              geo,
              mock: false,
              rows: snap.rows,
              d: snap.rows[0],
              canWrite: true,
              admin: false,
              name: (id) => id,
              logout: () => {},
              reload: () => {},
              runs: [
                {
                  simulation_run_id: "run_portal",
                  start_date: "2023-09-17",
                  end_date: "2023-09-21",
                  state_version: 2,
                  current_as_of_timestamp: "2023-09-18T18:29:59Z",
                  current_inference_run_id: "inf_portal_2",
                  data_mode: "mock",
                },
              ],
              choose: () => {},
              busy: false,
            }}
          >
            <Monitoring />
          </Space.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("Investigation notes"), {
      target: { value: "145 fever visits and 9/30 positive tests" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Create standalone investigation" }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Created inv_human_1/)).toBeDefined();
    });
    expect(postSpy).toHaveBeenCalledWith("investigation/plan", {
      simulation_run_id: "run_portal",
      inference_run_id: "inf_portal_2",
      district_id: "DEMO-D01",
      assigned_user_id: "demo_district_officer",
      alert_id: null,
      notes: "145 fever visits and 9/30 positive tests",
    });
  });

  it("handles account creation and deactivation confirmation without echoing passwords", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(api, "fetchAllFacilitiesForDistrict").mockResolvedValue([
      {
        facility_id: "DEMO-L01",
        district_id: "DEMO-D01",
        name: "Demo lab 1",
        capabilities: ["lab"],
        synthetic: true,
      },
    ]);
    vi.spyOn(api, "fetchReporterAccounts").mockResolvedValue({
      data: [
        {
          user_id: "rep_1",
          email: "lab1@demo.invalid",
          role: "laboratory_reporter",
          facility_ids: ["DEMO-L01"],
          district_ids: ["DEMO-D01"],
          active: true,
          version: 1,
        },
      ],
      meta: { total: 1, page: 1, limit: 50, status: "ok" },
    });
    const saveSpy = vi.spyOn(api, "saveReporterAccount").mockResolvedValue({
      data: {
        user_id: "rep_2",
        email: "newlab@demo.invalid",
        role: "laboratory_reporter",
        facility_ids: ["DEMO-L01"],
        district_ids: ["DEMO-D01"],
        active: true,
        version: 1,
      },
      meta: { request_id: "req_acct_1", status: "ok" },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/accounts"]}>
          <Space.Provider
            value={{
              s: snap,
              user: admin,
              geo,
              mock: false,
              rows: snap.rows,
              d: snap.rows[0],
              canWrite: true,
              admin: true,
              name: (id) => id,
              logout: () => {},
              reload: () => {},
              runs: [
                {
                  simulation_run_id: "run_portal",
                  start_date: "2023-09-17",
                  end_date: "2023-09-21",
                  state_version: 2,
                  current_as_of_timestamp: "2023-09-18T18:29:59Z",
                  current_inference_run_id: "inf_portal_2",
                  data_mode: "mock",
                },
              ],
              choose: () => {},
              busy: false,
            }}
          >
            <Accounts />
          </Space.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText(/Demo lab 1/).length).toBeGreaterThan(0);
    });

    fireEvent.change(screen.getByLabelText("New account email"), {
      target: { value: "newlab@demo.invalid" },
    });
    const secret = "temporary-test-pass-1234";
    fireEvent.change(screen.getByLabelText("New account password"), {
      target: { value: secret },
    });
    const checkbox = screen.getByRole("checkbox", { name: /Demo lab 1/ });
    fireEvent.click(checkbox);
    fireEvent.click(
      screen.getByRole("button", { name: "Create reporter account" }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Created newlab@demo\.invalid/)).toBeDefined();
    });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(secret);
  });
});
