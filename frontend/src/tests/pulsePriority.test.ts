import { it, expect } from "vitest";
import { comparePriority, priorityLabel, hasMoreAlerts } from "../services/pulsePriority";

const watch = { candidate: true, anomaly_score: .99,
  evidence: [{engine: "pulse", metric: "priority_tier", value: "watch"}] };
const high = { candidate: true, anomaly_score: .81, evidence: [], priority_tier: "high" };

it("puts corroborated alerts before higher scoring watchlist entries", () => {
  expect([watch, high].sort(comparePriority).map(priorityLabel)).toEqual(["High priority","Watchlist"]);
});
it("keeps conflicting or legacy evidence unclassified", () => {
  expect(priorityLabel({...watch, priority_tier:"high"})).toBe("Priority unavailable");
  expect(priorityLabel({...watch, evidence:[]})).toBe("Priority unavailable");
});
it("checks pagination before filtering candidates", () => {
  const page = {alerts:[watch], alertRowsLoaded:36, alertsTotal:36};
  expect(hasMoreAlerts(page)).toBe(false);
  expect(hasMoreAlerts({...page,alertsTotal:37})).toBe(true);
});
