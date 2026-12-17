// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  buildAndValidatePayload,
  computeLabPositivity,
  emptyDraft,
  nilDraft,
} from "../lib/portalValidation";
import type { Schedule, User } from "../model";
import { ApiClientError } from "../services/api";
import * as api from "../services/api";
import { PortalSpace } from "../store/view";
import Portal from "../pages/Portal";

describe("reporting payload validation (NIL vs null, clinical, bed, and lab invariants)", () => {
  it("keeps blank required fields as null and omits blank optional fields", () => {
    const draft = emptyDraft("hospital", false);
    draft.fever_visits = "145";
    const result = buildAndValidatePayload({
      channel: "hospital",
      draft,
      isNil: false,
      canReportDeaths: false,
    });
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual({
      fever_visits: 145,
      suspected_dengue_visits: null,
      admissions: null,
      discharges: null,
    });
    expect("outpatient_visits" in result.payload!).toBe(false);
    expect("deaths" in result.payload!).toBe(false);
  });

  it("enforces NIL zero counts and null lab IDs, while allowing negative-only non-NIL lab reports", () => {
    const labNil = nilDraft("lab", {
      ...emptyDraft("lab"),
      test_order_id: "ORD-99",
      positive_tests: "5",
    });
    const nilRes = buildAndValidatePayload({
      channel: "lab",
      draft: labNil,
      isNil: true,
    });
    expect(nilRes.errors).toEqual({});
    expect(nilRes.payload).toEqual({
      test_order_id: null,
      confirmation_event_id: null,
      valid_tests: 0,
      positive_tests: 0,
    });

    const negativeOnly = emptyDraft("lab");
    negativeOnly.test_order_id = "ORD-NEG";
    negativeOnly.valid_tests = "10";
    negativeOnly.positive_tests = "0";
    negativeOnly.negative_tests = "10";
    const negRes = buildAndValidatePayload({
      channel: "lab",
      draft: negativeOnly,
      isNil: false,
    });
    expect(negRes.errors).toEqual({});
    expect(computeLabPositivity(negativeOnly).ratio).toBe(0);
    expect(computeLabPositivity(emptyDraft("lab")).ratio).toBeNull();
  });

  it("validates clinical, bed hierarchy, lab balances, overlapping methods, and occupancy warnings", () => {
    const resDraft = emptyDraft("resources");
    Object.assign(resDraft, {
      staffed_beds: "90",
      occupied_beds: "95",
      dengue_occupied_beds: "12",
      stock_units: "120",
      physical_beds: "120",
      operational_beds: "100",
    });
    const okWarning = buildAndValidatePayload({
      channel: "resources",
      draft: resDraft,
      isNil: false,
    });
    expect(okWarning.errors).toEqual({});
    expect(okWarning.warnings[0]).toContain("OCCUPANCY_EXCEEDS_STAFFED");

    const badBeds = buildAndValidatePayload({
      channel: "resources",
      draft: { ...resDraft, staffed_beds: "105" },
      isNil: false,
    });
    expect(badBeds.errors.staffed_beds).toBeDefined();

    // Lab overlapping methods > tests_ordered is permitted as long as each method <= tests_ordered
    const lab = emptyDraft("lab");
    Object.assign(lab, {
      test_order_id: "ORD-01",
      confirmation_event_id: "EVT-01",
      test_type: "mixed",
      tests_ordered: "36",
      tests_completed: "32",
      pending_tests: "4",
      valid_tests: "30",
      positive_tests: "9",
      negative_tests: "21",
      invalid_tests: "1",
      inconclusive_tests: "1",
      ns1_tests: "20",
      igm_tests: "10",
      elisa_tests: "10",
      rt_pcr_tests: "5",
    });
    expect(
      buildAndValidatePayload({ channel: "lab", draft: lab, isNil: false }).errors,
    ).toEqual({});
    expect(computeLabPositivity(lab).ratio).toBeCloseTo(0.3, 6);

    // Imbalanced ordered / completed / missing confirmation ref
    const badLab = buildAndValidatePayload({
      channel: "lab",
      draft: { ...lab, confirmation_event_id: "", tests_completed: "31" },
      isNil: false,
    });
    expect(badLab.errors.confirmation_event_id).toBeDefined();
    expect(badLab.errors.tests_completed).toBeDefined();
  });
});

describe("Portal UI 422 field focus, 409 conflict preservation, and corrections", () => {
  const user: User = {
    user_id: "demo_hospital_reporter",
    email: "hospital_reporter@demo.invalid",
    role: "hospital_reporter",
    district_ids: ["DEMO-D01"],
    facility_ids: ["DEMO-F01"],
  };

  const baseSchedule: Schedule = {
    report_id: "DEMO-F01_hospital_2023-09-18",
    facility_id: "DEMO-F01",
    district_id: "DEMO-D01",
    channel: "hospital",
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
    vi.spyOn(api, "fetchHistory").mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, status: "ok" },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function renderPortal() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/portal"]}>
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
  }

  it("focuses the invalid field on server 422 and preserves edits on 409 conflict before correction", async () => {
    let rev = 1;
    vi.spyOn(api, "fetchSchedules").mockImplementation(async () => ({
      data: [
        {
          ...baseSchedule,
          latest_revision: rev - 1,
          next_revision: rev,
        },
      ],
      meta: { total: 1, page: 1, limit: 20, status: "ok" },
    }));

    const submitSpy = vi
      .spyOn(api, "submitReport")
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: "VALIDATION_ERROR",
          message: "Invalid request fields",
          requestId: "req_422_test",
          details: [
            {
              field: "payload.fever_visits",
              code: "custom",
              message: "Server check failed on fever visits",
            },
          ],
        }),
      )
      .mockImplementationOnce(async () => {
        rev = 2;
        throw new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "Revision conflict",
          requestId: "req_409_test",
        });
      })
      .mockResolvedValueOnce({
        data: {
          report_id: baseSchedule.report_id,
          facility_id: "DEMO-F01",
          district_id: "DEMO-D01",
          channel: "hospital",
          period_start: "2023-09-18",
          period_end: "2023-09-18",
          revision: 2,
          acceptance_status: "accepted",
          submitted_at: "2023-09-18T16:00:00Z",
          received_at: "2023-09-18T16:00:00Z",
          accepted_at: "2023-09-18T16:00:00Z",
          warnings: [],
          is_nil: false,
          late: false,
          partial: false,
          positivity: null,
          source: "manual",
          batch_id: null,
        },
        meta: { request_id: "req_200_ok", status: "ok" },
      });

    renderPortal();

    await waitFor(() => {
      expect(screen.getByLabelText(/Fever visits/i)).toBeDefined();
    });

    const feverInput = screen.getByLabelText(/Fever visits/i) as HTMLInputElement;
    fireEvent.change(feverInput, { target: { value: "145" } });
    fireEvent.change(screen.getByLabelText(/Suspected dengue visits/i), {
      target: { value: "46" },
    });
    fireEvent.change(screen.getByLabelText(/^All admissions/i), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText(/Discharges/i), {
      target: { value: "9" },
    });

    // 1. Trigger 422 -> focuses invalid field & displays request ID
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => {
      expect(screen.getByText(/Server check failed on fever visits/)).toBeDefined();
      expect(screen.getByText(/req_422_test/)).toBeDefined();
    });
    expect(document.activeElement).toBe(feverInput);

    // 2. Trigger 409 -> reloads revision 2 while preserving edited value 145
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => {
      expect(screen.getByText(/Revision conflict \(409\)/)).toBeDefined();
    });
    expect(feverInput.value).toBe("145");

    // 3. Review updated revision & resubmit successfully at revision 2
    fireEvent.click(
      screen.getByRole("button", { name: /Review & update to Rev 2/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Submit correction \(Rev 2\)/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Accepted · DEMO-F01_hospital_2023-09-18 \(Rev 2\)/)).toBeDefined();
    });
    expect(submitSpy).toHaveBeenCalledTimes(3);
    expect(submitSpy.mock.calls[2][1]).toMatchObject({ revision: 2 });
  }, 15000);
});
