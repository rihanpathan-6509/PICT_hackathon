type PulseRow = {
  candidate: boolean;
  anomaly_score: number | null;
  priority_tier?: string | null;
  evidence: readonly { engine?: string; metric: string; value: unknown }[];
};

export type PulsePriority = 'high' | 'watch' | 'none' | 'unscored' | 'unknown';

// The Express alert schema retains evidence even when it strips priority_tier.
export function pulsePriority(row: PulseRow): PulsePriority {
  const values = new Set(row.evidence
    .filter(e => e.engine === 'pulse' && e.metric === 'priority_tier')
    .map(e => e.value));
  if (row.priority_tier != null) values.add(row.priority_tier);
  if (values.size !== 1) return 'unknown';
  const [tier] = values;
  if (row.anomaly_score == null)
    return !row.candidate && tier === 'unscored' ? 'unscored' : 'unknown';
  if (!row.candidate) return tier === 'none' ? 'none' : 'unknown';
  return tier === 'high' || tier === 'watch' ? tier : 'unknown';
}

export function priorityLabel(row: PulseRow): string {
  const tier = pulsePriority(row);
  return tier === 'high' ? 'High priority' : tier === 'watch' ? 'Watchlist' : 'Priority unavailable';
}

export function comparePriority(a: PulseRow, b: PulseRow): number {
  const rank = { high: 0, watch: 1, unknown: 2, none: 3, unscored: 4 };
  return rank[pulsePriority(a)] - rank[pulsePriority(b)] ||
    (b.anomaly_score ?? -1) - (a.anomaly_score ?? -1);
}

export function hasMoreAlerts(s: {
  alertsTotal?: number; alertRowsLoaded?: number; alerts: readonly unknown[];
}): boolean {
  return s.alertsTotal != null && s.alertsTotal > (s.alertRowsLoaded ?? s.alerts.length);
}
