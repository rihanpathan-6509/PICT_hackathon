import { isDeepStrictEqual } from 'node:util';
import db from '../models/index.js';
import { check, id, pick, allowed } from '../core/utils.js';
import { districtFilter, runKey, engineStatus } from '../repositories/context.js';
export async function investigate({ run, filter }, body, user) {
  allowed(user, 'state_admin', 'district_officer');
  const { district_id, alert_id, assigned_user_id, notes } = body;
  districtFilter(user, run, district_id);
  if (alert_id)
    check(
      await db.alerts.exists({ ...filter, district_id, alert_id }),
      404,
      'Alert not found in snapshot',
    );
  await validateAssignee(district_id, assigned_user_id);
  const row = await db.investigations.create({
    ...filter,
    district_id,
    alert_id,
    assigned_user_id,
    notes,
    status: 'open',
    evidence_refs: alert_id ? [alert_id] : [],
    investigation_id: id('inv'),
  });
  return row.toObject();
}
export function feasible(plan, demands) {
  const { available_units, minimum_reserve } = plan.constraints;
  const districts = new Set();
  let used = 0,
    unmet = 0;
  for (const row of plan.allocations) {
    const { district_id, requested_units, allocated_units, unmet_units } = row;
    check(
      !districts.has(district_id) &&
        allocated_units <= requested_units &&
        unmet_units === requested_units - allocated_units,
      422,
      'Invalid allocation',
    );
    if (demands)
      check(
        demands.some((d) => d.district_id === district_id && Math.ceil(d.gap) === requested_units),
        422,
        'Request differs from pinned demand',
      );
    districts.add(district_id);
    used += allocated_units;
    unmet += unmet_units;
  }
  check(
    (!demands || districts.size === demands.length) &&
      used <= available_units - minimum_reserve &&
      unmet === plan.unmet_demand,
    422,
    'Infeasible plan',
  );
}
const transitions = {
  open: { investigate: 'investigating' },
  investigating: {
    confirm: 'confirmed',
    reject: 'rejected',
    request_information: 'insufficient_evidence',
  },
  confirmed: { reopen: 'investigating' },
  rejected: { reopen: 'investigating' },
  insufficient_evidence: { reopen: 'investigating' },
  proposed: { approve: 'approved', reject: 'rejected' },
};
export async function review(run, body, user) {
  const { target_type, target_id, decision, reason, expected_version } = body;
  const plan = target_type === 'allocation_plan';
  if (plan) allowed(user, 'state_admin');
  else allowed(user, 'district_officer', 'state_admin');
  const model = plan ? db.plans : db.investigations;
  const query = { ...runKey(run), [plan ? 'plan_id' : 'investigation_id']: target_id };
  const row = check(await model.findOne(query).lean(), 404, 'Review target not found');
  if (!plan) districtFilter(user, run, row.district_id);
  check(
    !body.inference_run_id || body.inference_run_id === row.inference_run_id,
    409,
    'Snapshot mismatch',
  );
  const status = decision === 'note' && !plan ? row.status : transitions[row.status]?.[decision];
  check(status && row.version === expected_version, 409, 'Invalid transition or stale version');
  if (status === 'approved')
    feasible(
      row,
      await pinnedDemands({ ...runKey(run), inference_run_id: row.inference_run_id }, row.resource_type),
    );
  const changed = await model.updateOne(
    { ...query, version: expected_version },
    { $set: { status }, $inc: { version: 1 } },
    { runValidators: true },
  );
  check(changed.modifiedCount, 409, 'Stale review');
  const review_id = id('review');
  await db.reviews.create({
    ...runKey(run),
    inference_run_id: row.inference_run_id,
    review_id,
    target_id,
    target_type,
    reviewer_id: user.user_id,
    target_version: expected_version,
    decision,
    reason,
    reviewed_at: new Date(),
  });
  return { review_id, target_id, status, version: expected_version + 1 };
}
export async function planning(path, ctx, body, user, client) {
  const { run, filter, snap } = ctx;
  if (path === 'simulate') allowed(user, 'state_admin', 'district_officer');
  else allowed(user, 'state_admin');
  check(
    ['shield', 'horizon'].every((e) => engineStatus(snap, e) !== 'unavailable'),
    503,
    'Planning unavailable',
  );
  const input = {
    ...body,
    ...filter,
    as_of_timestamp: ctx.meta.as_of_timestamp,
    model_version: snap.model_versions.horizon,
  };
  if (path === 'simulate') {
    const district_id = districtFilter(user, run, body.district_id);
    const forecasts = await db.demands
      .find({ ...filter, district_id })
      .select('target_date resource_type projected_demand available_capacity gap unit -_id')
      .sort({ target_date: 1 })
      .limit(1000)
      .lean();
    const days = [...new Set(forecasts.map((r) => r.target_date))].slice(0, body.horizon_days);
    check(days.length === body.horizon_days, 503, 'Incomplete evidence');
    const result = await client.invoke(path, {
      ...input,
      evidence: forecasts.filter((r) => days.includes(r.target_date)),
    });
    check(isDeepStrictEqual(result.assumptions, body.assumptions), 503, 'Scenario mismatch');
    return { ...result, scenario_id: id('scenario') };
  }
  const { resource_type, available_units, minimum_reserve } = body;
  check(
    ['staff', 'supplies', 'stock_units'].includes(resource_type),
    422,
    'Only deployable units can be allocated',
  );
  const evidence = await pinnedDemands(filter, resource_type);
  const plan = await client.invoke(path, { ...input, evidence });
  check(
    plan.constraints.available_units === available_units &&
      plan.constraints.minimum_reserve === minimum_reserve,
    503,
    'Constraints changed',
  );
  feasible(plan, evidence);
  return { ...plan, plan_id: id('plan') };
}

export async function validateAssignee(district_id, assigned_user_id, officerOnly = false) {
  check(
    await db.users.exists({
      user_id: assigned_user_id,
      active: true,
      $or: [
        ...(officerOnly ? [] : [{ role: 'state_admin' }]),
        { role: 'district_officer', district_ids: district_id },
      ],
    }),
    422,
    'Assignee outside scope',
  );
}

export async function pinnedDemands(filter, resource_type) {
  const rows = await db.demands
    .find({ ...filter, resource_type, gap: { $ne: null } })
    .sort({ district_id: 1, target_date: 1 })
    .limit(1000)
    .lean();
  const evidence = rows
    .filter((r, i) => r.district_id !== rows[i - 1]?.district_id)
    .map((r) => pick(r, 'district_id gap unit target_date'));
  check(
    evidence.length && evidence.every((d) => d.unit === evidence[0].unit),
    503,
    'No compatible demands',
  );
  return evidence;
}
