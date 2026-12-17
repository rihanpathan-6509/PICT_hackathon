import { portalRead, template } from '../services/portal.js';
import { isReporter, interactive } from '../services/reports.js';
import { readBridge } from '../services/workflow.js';
import db from '../models/index.js';
import { check, allowed, scope, iso, shift, localDay, pick } from '../core/utils.js';
import {
  context,
  getRun,
  read,
  districtFilter,
  engineStatus,
  districtResources,
} from '../repositories/context.js';
import { queries, key } from '../validators/public.js';

async function overview(ctx, district_id) {
  const { filter, observed, date, snap } = ctx;
  const latest = { ...filter, district_id, date };
  const [districts, cases, alerts, echo, risks] = await Promise.all([
    read(db.districts, { district_id }, { district_id: 1 }),
    read(db.surveillance, { ...observed, district_id, date }),
    read(db.alerts, latest),
    read(db.reporting, latest),
    read(db.risks, latest),
  ]);
  const count = (name, rows, test) =>
    engineStatus(snap, name) === 'unavailable' || !rows.length ? null : rows.filter(test).length;
  const high = (r) => ['high', 'urgent'].includes(r.investigation_priority);
  const known = cases.filter((r) => r.reported_cases != null);
  const summary = {
    reported_cases: known.length ? known.reduce((s, r) => s + r.reported_cases, 0) : null,
    active_candidate_alerts: count('pulse', alerts, (r) => r.candidate),
    blind_spot_districts: count(
      'echo',
      echo.filter((r) => r.blind_spot != null),
      (r) => r.blind_spot,
    ),
    high_priority_districts: count('prism', risks, high),
  };
  return {
    summary,
    districts: districts.map(({ district_id, name }) => {
      const find = (rows) => rows.find((r) => r.district_id === district_id);
      return {
        district_id,
        name,
        ...pick(find(risks) || {}, 'risk_index reliability investigation_priority'),
        reported_cases: find(cases)?.reported_cases ?? null,
        alert_level: find(alerts)?.level ?? (engineStatus(snap, 'pulse') === 'ok' ? 'none' : null),
      };
    }),
  };
}
export async function readApi(path, { user, params, query }) {
  const q = queries[path].parse(query);
  if (path === 'reports/template') return { data: template(user, q.channel) };
  if (path === 'simulation-runs') {
    const runs = await read(
      db.runs,
      user.role === 'state_admin' ? {} : { district_ids: { $in: user.district_ids } },
    );
    return {
      data: runs.map((r) => ({
        ...r,
        current_as_of_timestamp: r.current_as_of_timestamp ? iso(r.current_as_of_timestamp) : null,
      })),
    };
  }
  if (path === 'jobs/:job_id') {
    allowed(user, 'state_admin');
    const job = await db.inferences
      .findOne({ job_id: key.parse(params.job_id), ...(q.simulation_run_id ? q : {}) })
      .lean();
    check(job, 404, 'Job not found');
    return { data: { ...job, error_summary: job.error_summary ?? null } };
  }
  const run = await getRun(user, q.simulation_run_id);
  if (path.startsWith('reports/') || path === 'reporting/accounts')
    return portalRead(path, run, q, user);
  const ctx = await context(run, q.inference_run_id);
  if (path.startsWith('bridge/')) return readBridge(path, ctx, q, user);
  const { filter, meta, date, observed, snap } = ctx;
  const district_id = districtFilter(
    user,
    run,
    params.district_id ? key.parse(params.district_id) : q.district_id,
  );
  const scoped = { ...filter, district_id };
  const to = q.to ?? date,
    from = q.from ?? shift(to, -29);
  check(to <= date && from <= to && from >= shift(to, -365), 400, 'Invalid date range');
  const period = { $gte: from, $lte: to };
  const target_date = { $gt: date, $lte: shift(date, q.horizon_days ?? 7) };
  const send = (data) => ({ data, meta });
  async function page(model, where, sort) {
    const { page, limit } = q;
    const total = await model.countDocuments(where);
    const data = await model
      .find(where)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    return { data, meta: { ...meta, page, limit, total } };
  }
  if (path === 'facilities') {
    const where = {
      district_id,
      operational_from: { $lte: date },
      $or: [{ operational_to: null }, { operational_to: { $gte: date } }],
    };
    if (isReporter(user)) {
      where.facility_id = { $in: user.facility_ids };
      where.capabilities = user.role === 'laboratory_reporter' ? 'lab' : 'hospital';
    }
    return page(db.facilities, where, { facility_id: 1 });
  }
  if (path === 'districts')
    return send(
      (await read(db.districts, { district_id }, { district_id: 1 })).map((r) => ({
        ...r,
        geometry: q.geometry === 'true' ? (r.geometry ?? null) : null,
      })),
    );
  allowed(user, 'state_admin', 'district_officer', 'analyst');
  const engine = {
    alerts: 'pulse',
    reporting: 'echo',
    clusters: 'nexus',
    forecast: 'horizon',
    resources: 'horizon',
    risk: 'prism',
  }[path.split('/')[0]];
  if (engine && engineStatus(snap, engine) !== 'ok') meta.status = engineStatus(snap, engine);
  switch (path) {
    case 'overview':
      return send(await overview(ctx, district_id));
    case 'alerts':
      return page(
        db.alerts,
        { ...scoped, date: period, ...(q.level ? { level: q.level } : {}) },
        { date: -1, alert_id: 1 },
      );
    case 'clusters': {
      const clusters = await read(db.clusters, {
        ...filter,
        $or: [{ district_ids: district_id }, { watch_district_ids: district_id }],
      });
      return send(
        clusters.map((c) => ({
          ...c,
          district_ids: c.district_ids.filter((d) => scope(user, d)),
          watch_district_ids: c.watch_district_ids.filter((d) => scope(user, d)),
        })),
      );
    }
    case 'surveillance/:district_id':
      return send(
        (await read(db.surveillance, { ...observed, district_id, date: period }, { date: 1 })).map(
          (r) => ({
            ...r,
            positivity:
              r.valid_tests && r.positive_tests != null ? r.positive_tests / r.valid_tests : null,
            reporting_completeness: r.completeness,
          }),
        ),
      );
    case 'reporting/:district_id': {
      const history = await read(db.reporting, { ...scoped, date: period }, { date: 1 });
      const last = history.find((r) => r.date === to);
      return send({
        ...(last ?? {
          expected_reports: null,
          received_reports: null,
          completeness: null,
          timeliness: null,
          blind_spot: null,
          affected_facility_ids: [],
        }),
        history,
      });
    }
    case 'forecast/:district_id': {
      const points = await read(db.cases, { ...scoped, target_date }, { target_date: 1 });
      return send({ district_id, ...pick(points[0] || {}, 'target_definition model_version'), points });
    }
    case 'resources/:district_id': {
      const [totals] = await districtResources({ ...observed, district_id, date });
      return send({
        district_id,
        observed: pick(totals ?? {}, 'staffed_beds occupied_beds'),
        forecasts: await read(
          db.demands,
          { ...scoped, target_date },
          { target_date: 1, resource_type: 1 },
        ),
      });
    }
    case 'risk/:district_id':
      return send(
        (await db.risks.findOne({ ...scoped, date }).lean()) ?? {
          district_id,
          risk_index: null,
          reliability: null,
          investigation_priority: null,
          model_version: null,
          evidence: [],
        },
      );
    case 'data-quality':
      return send({
        sources: await read(db.manifests, {
          simulation_run_id: run.simulation_run_id,
          data_mode: run.data_mode,
        }),
        quality_flags: snap.quality_flags,
        coverage: {
          districts: await db.districts.countDocuments({ district_id }),
          observed: await db.surveillance.countDocuments({
            ...observed,
            district_id,
            date,
            ...(interactive(run) ? { completeness: { $gt: 0 } } : {}),
          }),
        },
        model_statuses: snap.engine_statuses,
      });
    case 'investigations':
      return page(
        db.investigations,
        { ...scoped, ...(q.status ? { status: q.status } : {}) },
        { created_at: -1, _id: -1 },
      );
    case 'investigations/:id': {
      const investigation_id = key.parse(params.id);
      const row = check(
        await db.investigations.findOne({ ...scoped, investigation_id }).lean(),
        404,
        'Investigation not found',
      );
      const reviews = await read(
        db.reviews,
        { ...filter, target_type: 'investigation', target_id: investigation_id },
        { target_version: 1 },
      );
      return send({ ...row, reviews: reviews.map((r) => ({ ...r, reviewed_at: iso(r.reviewed_at) })) });
    }
  }
}
