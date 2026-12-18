import type { District, Snapshot } from "../model";

export function bedCoverage(rows: District[]) {
  const paired = rows.filter(d => d.detailLoaded !== false && d.beds != null && d.occupied != null);
  return {
    beds: paired.length ? paired.reduce((sum,d)=>sum+d.beds!,0) : null,
    occupied: paired.length ? paired.reduce((sum,d)=>sum+d.occupied!,0) : null,
    count: paired.length,
    paired,
  };
}

export function candidateCount(s: Snapshot, rows: District[]) {
  if (rows.length === s.rows.length && s.summary?.active_candidate_alerts != null)
    return s.summary.active_candidate_alerts;
  if (s.alertsAvailable === false || s.engines?.pulse === "unavailable") return null;
  const ids = new Set(rows.map(r=>r.id));
  const n = s.alerts.filter(a=>ids.has(a.district_id)).length;
  if (!n && s.pulseRows && !s.pulseRows.some(r=>ids.has(r.district_id) && r.anomaly_score != null)) return null;
  return n;
}
