// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import geography from "../../public/geography/maharashtra.json";
import { demo } from "../services/mock";
import { type Geo, burden, sum, fmt, avg, peak, riskLabel } from "../model";
import { Table } from "../components/Common";
import { dateIST } from "../services/api";
const geo = geography as Geo;
const make = (date = "2023-09-19") => demo(geo, "Monsoon", date);
afterEach(cleanup);
describe("shared historical views", () => {
  it("keeps real geographical IDs unique and shared borders reciprocal", () => {
    expect(new Set(geo.features.map((f) => f.properties.id)).size).toBe(36);
    for (const f of geo.features)
      for (const n of f.properties.adjacent) {
        expect(
          geo.features.find((g) => g.properties.name === n)?.properties
            .adjacent,
        ).toContain(f.properties.name);
      }
  });
  it("replays deterministically, with no future observations", () => {
    const s = make();
    make("2023-09-25");
    expect(s).toEqual(make());
    expect(
      s.rows.every(
        (d) =>
          d.history.every((x) => x.date <= s.date) &&
          d.points.every((p) => p.target_date > s.date),
      ),
    ).toBe(true);
  });
  it("separates runs and dates", () => {
    expect(make().pin).not.toBe(demo(geo, "Recovery", "2023-09-19").pin);
    expect(make("2023-09-02").alerts).toHaveLength(0);
    expect(make().alerts.length).toBeGreaterThan(1);
  });
  it("withholds missing observations and incomplete forecast totals", () => {
    const d = make().rows.find((d) => d.name === "Jalna")!;
    expect(d.cases).toBeNull();
    expect(d.blind).toBe(true);
    expect(d.risk).toBeNull();
    expect(burden(d)).toBeNull();
    expect(peak(d)).toBeUndefined();
    expect(sum([1, null])).toBeNull();
    expect(avg([null])).toBeNull();
    expect(fmt(0)).toBe("0");
    expect(fmt(null)).toBe("—");
    expect(riskLabel(null)).toBe("Unknown");
  });
  it("matches received reports to facility observations", () => {
    const s = make();
    for (const d of s.rows) {
      const sites = s.facilities.filter((f) => f.district_id === d.id);
      expect(sites).toHaveLength(d.expected!);
      expect(sites.filter((f) => f.states?.at(-1) !== "Missing")).toHaveLength(
        d.received!,
      );
    }
  });
  it("links investigations, alerts, clusters and watch lists", () => {
    const s = make();
    for (const c of s.cases)
      expect(
        s.alerts.some(
          (a) => a.alert_id === c.alert_id && a.district_id === c.district_id,
        ),
      ).toBe(true);
    for (const c of s.clusters) {
      for (const id of c.district_ids)
        expect(s.alerts.some((a) => a.district_id === id)).toBe(true);
      expect(
        c.watch_district_ids.some((id) =>
          s.alerts.some((a) => a.district_id === id),
        ),
      ).toBe(false);
    }
  });
  it("checks future estimates, uncertainty and gaps", () => {
    const d = make().rows[0];
    expect(d.points).toHaveLength(14);
    expect(burden(d, 14)!).toBeGreaterThan(burden(d, 7)!);
    expect(peak(d).gap).toBeGreaterThan(0);
    expect(
      d.points.every(
        (p) => p.lower! <= p.predicted_cases! && p.predicted_cases! <= p.upper!,
      ),
    ).toBe(true);
    for (const r of d.demands)
      expect(r.gap).toBe(
        r.available_capacity == null
          ? null
          : Math.max(0, r.projected_demand! - r.available_capacity),
      );
  });
  it("uses Maharashtra day rollover", () =>
    expect(dateIST("2023-09-18T18:30:00Z")).toBe("2023-09-19"));
});
describe("accessible data table", () => {
  it("filters, sorts and pages pinned rows", () => {
    render(
      <Table
        label="Districts"
        head={["Name", "Count"]}
        body={Array.from({ length: 11 }, (_, i) => ["Test " + i, 10 - i])}
      />,
    );
    fireEvent.click(screen.getByText("Count"));
    expect(screen.getAllByRole("cell")[1].textContent).toBe("0");
    fireEvent.click(screen.getByLabelText("Next page"));
    expect(screen.getAllByRole("cell")).toHaveLength(6);
    fireEvent.change(screen.getByLabelText("Filter Districts"), {
      target: { value: "Test 10" },
    });
    expect(screen.getAllByRole("cell")).toHaveLength(2);
  });
  it("shows an empty state for an empty result", () => {
    render(<Table label="Queue" head={["Case"]} body={[]} />);
    expect(screen.getByText(/No records/)).toBeDefined();
  });
});
