import {
  days,
  shift,
  statusNames,
  type Alert,
  type Cluster,
  type District,
  type Geo,
  type Run,
  type Snapshot,
  type Facility,
  type Case,
} from "../model";
export const demoRuns: Run[] = ["Monsoon", "Recovery"].map((name, i) => ({
  simulation_run_id: name,
  start_date: "2023-09-01",
  end_date: "2023-09-30",
  state_version: 1,
  current_as_of_timestamp: "2023-09-" + (i ? "28" : "19") + "T12:30:00Z",
  current_inference_run_id: null,
  data_mode: "mock",
}));
const order = ["Pune", "Satara", "Solapur", "Nashik", "Nagpur", "Wardha"];
export function demo(geo: Geo, run: string, date: string): Snapshot {
  const alerts: Alert[] = [],
    facilities: Facility[] = [],
    cases: Case[] = [],
    clusters: Cluster[] = [];
  const t = Number(date.slice(-2)),
    recovery = run === "Recovery";
  const rows: District[] = geo.features
    .map(({ properties: { name, id } }, i) => {
      const ix = order.indexOf(name),
        hot = ix >= 0;
      const onset = hot ? [12, 15, 17, 14, 16, 18][ix] : 40;
      const active = (day: number) =>
        day >= onset && day <= (recovery ? 20 : 25);
      const missing = (day: number) =>
        name === "Jalna" && day >= 17 && day <= 21;
      const dailyRisk = (n: number) =>
        missing(n)
          ? null
          : active(n)
            ? [94, 84, 77, 72, 70, 67][ix]
            : 15 + ((i * 17 + Math.floor(n / 4)) % 47);
      let average = 7 + ((i * 11) % 23);
      const hist = days(28).map((j) => {
        const n = t + j - 27,
          baseline =
            7 + ((i * 11) % 23) + Math.round(3 * Math.sin((n + i) * 0.45));
        const excess = active(n)
          ? Math.round((65 - ix * 9) * Math.min(1, (n - onset + 2) / 5))
          : 0;
        const reports = missing(n)
          ? 0
          : name === "Beed" && n >= 16 && n <= 22
            ? 9
            : 20 - ((i + n + 80) % 3);
        const cases =
          reports === 0
            ? null
            : Math.max(0, baseline + Math.round(2 * Math.sin(n + i)) + excess);
        const previous = Math.round(average * 10) / 10;
        if (cases !== null && !active(n))
          average = 0.25 * cases + 0.75 * average;
        return {
          date: shift(date, j - 27),
          cases,
          baseline: previous,
          threshold: previous + 9,
          coverage: reports / 20,
          signal: active(n) ? cases : null,
          risk: dailyRisk(n),
        };
      });
      const now = hist.at(-1)!,
        risk = now.risk;
      const beds = active(t) ? 80 : 100 + i,
        occupied = active(t) ? 76 - ix : 40 + i;
      const points =
        now.cases == null
          ? []
          : days(14).map((j) => {
              const y = Math.round(
                  now.cases! * (1 + (active(t) ? 0.045 : 0.005) * (j + 1)),
                ),
                w = 4 + j;
              return {
                target_date: shift(date, j + 1),
                predicted_cases: y,
                lower: Math.max(0, y - w),
                upper: y + w,
              };
            });
      const demands = points.flatMap((p, j) => {
        const demand =
          occupied + (active(t) ? Math.ceil((j + 1) * (2.5 - ix * 0.25)) : j);
        return (
          [
            ["total_beds", demand, beds, "beds"],
            ["occupancy", Math.min(demand, beds), null, "beds"],
            ["staff", Math.ceil(demand / 4), 20, "staff"],
            ["admissions", Math.ceil(p.predicted_cases / 6), null, "people"],
            [
              "discharges",
              Math.max(0, Math.ceil(p.predicted_cases / 6) - 2),
              null,
              "people",
            ],
            ["kits", p.predicted_cases * 2, 100, "kits"],
          ] as const
        ).map(
          ([resource_type, projected_demand, available_capacity, unit]) => ({
            target_date: p.target_date,
            resource_type,
            projected_demand,
            available_capacity,
            unit,
            gap:
              available_capacity == null
                ? null
                : Math.max(0, projected_demand - available_capacity),
          }),
        );
      });
      if (active(t)) {
        alerts.push({
          district_id: id,
          date: shift(date, onset - t),
          alert_id: "A-" + name,
          level: risk! >= 80 ? "critical" : "high",
          candidate: true,
          anomaly_score: risk! / 100,
          model_version: "demo-pulse",
          evidence: [
            { metric: "reported_cases", value: now.cases },
            { metric: "ewma_prior", value: now.baseline },
            { metric: "forest_score", value: 0.96 - ix * 0.06 },
            { metric: "consecutive_days", value: t - onset + 1 },
          ],
        });
        if (ix === 0)
          cases.push({
            investigation_id: "INV-142",
            district_id: id,
            status: "investigating",
            assigned_user_id: "Demo officer",
            version: 2,
            alert_id: "A-Pune",
            notes: "Check the recent rise against diagnostic reports.",
            reviews: [
              {
                reviewer_id: "Demo officer",
                reason: "Requested report reconciliation",
                decision: "investigate",
                reviewed_at: shift(date, onset - t),
              },
            ],
          });
      }
      for (const k of days(20)) {
        const states = hist.slice(-7).map((v, j) => {
          const received = Math.round(v.coverage * 20);
          if (k >= received) return "Missing";
          if (k < Math.round((received * (i % 4)) / 20)) return "Delayed";
          return statusNames[
            [0, 0, 0, 0, 0, 4, 5, 0, 3, 0, 0][(k + j + i + t) % 11]
          ];
        });
        facilities.push({
          facility_id: id + "-" + k,
          district_id: id,
          name: "Demo unit " + (k + 1),
          synthetic: true,
          capabilities: ["Surveillance"],
          states,
          delays: states.map((v, j) =>
            v === "Missing"
              ? null
              : v === "Delayed"
                ? 1 + ((k + j + i) % 3)
                : 0,
          ),
        });
      }
      return {
        id,
        name,
        cases: now.cases,
        risk,
        reliability: now.coverage,
        priority:
          risk == null
            ? "Review"
            : risk >= 80
              ? "urgent"
              : risk >= 65
                ? "high"
                : "routine",
        history: hist,
        points,
        demands,
        beds,
        physical: beds + 20,
        operational: beds + 10,
        occupied,
        timeliness: now.coverage
          ? 1 - Math.round(now.coverage * (i % 4)) / (now.coverage * 20)
          : null,
        expected: 20,
        received: Math.round(now.coverage * 20),
        blind: now.coverage < 0.7,
        version: points.length ? "demo-horizon" : null,
        model: "fixture-v1",
        evidence: [
          {
            metric: "Pulse signal",
            value: active(t) ? "Active" : "No current candidate",
          },
          { metric: "Echo completeness", value: now.coverage },
          { metric: "Horizon bed gap", value: demands[0]?.gap ?? null },
        ],
      };
    })
    .sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1));
  for (const group of [
    ["Pune", "Satara", "Solapur"],
    ["Nagpur", "Wardha"],
  ]) {
    const members = rows.filter(
      (d) =>
        group.includes(d.name) && alerts.some((a) => a.district_id === d.id),
    );
    if (members.length < 2) continue;
    const adjacent = geo.features
      .filter((f) => members.some((m) => m.id === f.properties.id))
      .flatMap((f) => f.properties.adjacent);
    clusters.push({
      cluster_id: "NX-" + group[0],
      district_ids: members.map((d) => d.id),
      watch_district_ids: rows
        .filter(
          (d) =>
            adjacent.includes(d.name) &&
            !alerts.some((a) => a.district_id === d.id),
        )
        .map((d) => d.id),
      start_date: shift(date, (group[0] === "Pune" ? 15 : 18) - t),
      end_date: date,
      severity: group[0] === "Pune" ? "critical" : "high",
    });
  }
  return {
    run,
    pin: run + "-" + date,
    date,
    asOf: date + "T12:30:00Z",
    mode: "Local demo",
    rows,
    alerts,
    clusters,
    cases,
    facilities,
    issues: [],
    flags: ["SIMULATED_RECORDS"],
    sources: [
      {
        source_name: "Maharashtra boundaries",
        version: "geoBoundaries 2021",
        limitations: ["Reference geography only"],
      },
      {
        source_name: "Local surveillance",
        version: "fixture-v1",
        limitations: ["Deterministic fictional data. No real patient records."],
      },
    ],
    engines: Object.fromEntries(
      ["Pulse", "Echo", "Nexus", "Horizon", "Prism", "Shield"].map((n) => [
        n,
        "Illustrative",
      ]),
    ),
  };
}
