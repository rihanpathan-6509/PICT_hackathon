import db from '../models/index.js';
import { pick, shift, check } from '../core/utils.js';
import { districtResources } from '../repositories/context.js';

// Shared response builders keep single-district and batched reads consistent.
export function surveillance(rows) {
  return rows.map((r) => ({
    ...r,
    positivity: r.valid_tests && r.positive_tests != null ? r.positive_tests / r.valid_tests : null,
    reporting_completeness: r.completeness,
  }));
}
export function reporting(history, to) {
  return {
    ...(history.find((row) => row.date === to) ?? {
      expected_reports: null,
      received_reports: null,
      completeness: null,
      timeliness: null,
      blind_spot: null,
      affected_facility_ids: [],
    }),
    history,
  };
}
export function forecast(district_id, points) {
  return { district_id, ...pick(points[0] ?? {}, 'target_definition model_version'), points };
}
export function resources(district_id, totals, forecasts) {
  return { district_id, observed: pick(totals ?? {}, 'staffed_beds occupied_beds'), forecasts };
}
export function risk(district_id, row) {
  return (
    row ?? {
      district_id,
      risk_index: null,
      reliability: null,
      investigation_priority: null,
      model_version: null,
      evidence: [],
    }
  );
}

export async function dashboard(ctx, scope, page) {
  const ids = typeof scope === 'string' ? [scope] : [...scope.$in].sort();
  const limit = 36;
  const selected = ids.slice((page - 1) * limit, page * limit);
  const { filter, observed, date, snap } = ctx;
  const district_id = { $in: selected };
  const published = { ...filter, district_id };
  const period = { $gte: shift(date, -29), $lte: date };
  const target_date = { $gt: date, $lte: shift(date, 14) };
  const rows = (model, where, sort, max, projection = {}) =>
    model
      .find(where, projection)
      .sort({ district_id: 1, ...sort })
      .limit(selected.length * max + 1)
      .lean()
      .then((result) => {
        const groups = Object.groupBy(result, (r) => r.district_id);
        check(
          Object.values(groups).every((group) => group.length <= max),
          503,
          'Snapshot exceeds dashboard bounds',
        );
        return groups;
      });
  const [observations, echo, points, beds, demands, risks] = await Promise.all([
    rows(db.surveillance, { ...observed, district_id, date: period }, { date: 1 }, 30, {
      features: 0,
    }),
    rows(db.reporting, { ...published, date: period }, { date: 1 }, 30),
    rows(db.cases, { ...published, target_date }, { target_date: 1 }, 14),
    districtResources({ ...observed, district_id, date }),
    rows(db.demands, { ...published, target_date }, { target_date: 1, resource_type: 1 }, 1000),
    rows(db.risks, { ...published, date }, {}, 1),
  ]);
  const districts = selected.map((id) => {
    const history = observations[id] ?? [];
    const latest = reporting(echo[id] ?? [], date);
    const totals = beds.find((r) => r.district_id === id);
    const partial =
      snap.status === 'partial' ||
      !history.some((r) => r.date === date) ||
      latest.completeness == null ||
      latest.completeness < 1 ||
      totals?.staffed_beds == null ||
      totals?.occupied_beds == null ||
      !points[id] ||
      !demands[id] ||
      risks[id]?.[0].risk_index == null;
    return {
      district_id: id,
      partial,
      surveillance: surveillance(history),
      reporting: latest,
      forecast: forecast(id, points[id] ?? []),
      resources: resources(id, totals, demands[id] ?? []),
      risk: risk(id, risks[id]?.[0]),
    };
  });
  return {
    data: { districts, model_statuses: snap.engine_statuses },
    meta: {
      ...ctx.meta,
      page,
      limit,
      total: ids.length,
      ...(districts.some((d) => d.partial) && { status: 'partial' }),
    },
  };
}
