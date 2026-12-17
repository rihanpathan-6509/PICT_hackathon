// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import geography from "../../public/geography/maharashtra.json";
import { SidebarProvider } from "../components/ui/sidebar";
import { ThemeProvider } from "../components/watermelon/medesk-dashboard/components/medesk/theme-provider";
import { DashboardTopbar } from "../layouts/Shell";
import { type Geo } from "../model";
import { demo, demoRuns } from "../services/mock";
import { Space, type Context } from "../store/view";

const geo = geography as Geo;
const s = demo(geo, "Monsoon", "2023-09-19");
const context: Context = {
  s,
  user: {
    user_id: "demo",
    email: "officer@demo.local",
    role: "state_admin",
    district_ids: [],
    facility_ids: [],
  },
  geo,
  mock: true,
  rows: s.rows,
  d: s.rows[0],
  canWrite: true,
  admin: true,
  name: (id) => s.rows.find((row) => row.id === id)?.name ?? id,
  logout: () => {},
  reload: () => {},
  runs: demoRuns,
  choose: () => {},
  busy: false,
};

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

function renderTopbar(path = "/") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ThemeProvider defaultTheme="light">
        <SidebarProvider>
          <Space.Provider value={context}>
            <DashboardTopbar />
            <CurrentPath />
          </Space.Provider>
        </SidebarProvider>
      </ThemeProvider>
    </MemoryRouter>,
  );
}

describe("notification bell navigation", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens notifications and returns to Command Centre on the next click", () => {
    renderTopbar();
    fireEvent.click(screen.getByRole("link", { name: "Notifications" }));
    expect(screen.getByTestId("current-path").textContent).toBe("/notifications");
    fireEvent.click(screen.getByRole("link", { name: "Back to Command Centre" }));
    expect(screen.getByTestId("current-path").textContent).toBe("/");
    expect(screen.getByRole("link", { name: "Notifications" })).toBeDefined();
  });

  it("returns to Command Centre when notifications is entered directly", () => {
    renderTopbar("/notifications/");
    fireEvent.click(screen.getByRole("link", { name: "Back to Command Centre" }));
    expect(screen.getByTestId("current-path").textContent).toBe("/");
  });
});
