import db from '../models/index.js';
import { allowed, check, scope, pick, iso } from '../core/utils.js';
import { districtFilter, runKey } from '../repositories/context.js';
import { validateAssignee, feasible, pinnedDemands } from './bridge.js';

const caseType = 'investigation',
  planType = 'allocation_plan';
async function resolveTarget(run, type, id, user, pin) {
  const investigation = type === caseType;
  const model = investigation ? db.investigations : db.plans;
  const where = { ...runKey(run), [investigation ? 'investigation_id' : 'plan_id']: id };
  const row = check(await model.findOne(where).lean(), 404, 'Target not found');
  if (investigation) districtFilter(user, run, row.district_id);
  else
    check(
      row.allocations.some((r) => scope(user, r.district_id)),
      403,
      'Plan outside scope',
    );
  check(row.inference_run_id === pin, 409, 'Target belongs to another snapshot');
  return { model, where, row };
}

// Check permissions even for cached responses. Check again in the write transaction.
export async function authorizeBridge(path, run, b, user) {
  const investigation = path === 'bridge/reassign';
  if (investigation) allowed(user, 'district_officer', 'state_admin');
  else if (path === 'bridge/receive') allowed(user, 'district_officer');
  else allowed(user, 'state_admin');
  if (b.district_id) districtFilter(user, run, b.district_id);
  const target = await resolveTarget(
    run,
    investigation ? caseType : planType,
    b.target_id,
    user,
    b.inference_run_id,
  );
  if (b.district_id)
    check(
      target.row.allocations.some((a) => a.district_id === b.district_id),
      422,
      'District absent from plan',
    );
  return target;
}
export async function recordRevision(row, actor_id, reason) {
  await db.revisions.create({
    ...pick(
      row,
      'simulation_run_id data_mode inference_run_id plan_id version resource_type allocations constraints unmet_demand',
    ),
    actor_id,
    reason,
  });
}
async function revise(ctx, row, b, user) {
  check(row.status === 'proposed', 409, 'Only proposals may change');
  const demands = await pinnedDemands(ctx.filter, row.resource_type);
  const changes = new Map(b.allocations.map((a) => [a.district_id, a.allocated_units]));
  check(
    changes.size === b.allocations.length && changes.size === demands.length,
    422,
    'Supply every district once',
  );
  const allocations = demands.map(({ district_id, gap }) => {
    const requested_units = Math.ceil(gap);
    check(changes.has(district_id), 422, 'District absent from demand');
    const allocated_units = changes.get(district_id);
    return {
      district_id,
      requested_units,
      allocated_units,
      unmet_units: requested_units - allocated_units,
    };
  });
  const unmet_demand = allocations.reduce((s, a) => s + a.unmet_units, 0);
  const replacement = { ...row, allocations, unmet_demand, version: row.version + 1 };
  feasible(replacement, demands);
  check(
    row.allocations.some((a) => changes.get(a.district_id) !== a.allocated_units),
    422,
    'Unchanged proposal',
  );
  // Preserve a pre-extension v1 proposal before its first edit.
  if (row.version === 1 && !(await db.revisions.exists({ plan_id: row.plan_id, version: 1 })))
    await recordRevision(row, null, 'Legacy proposal');
  await recordRevision(replacement, user.user_id, b.reason);
  return { allocations, unmet_demand };
}

export async function editBridge(path, ctx, b, user) {
  const { model, where, row } = await authorizeBridge(path, ctx.run, b, user);
  check(row.version === b.expected_version, 409, 'Stale target version');
  const result = { target_id: b.target_id, version: row.version + 1, status: row.status };
  const extra = { reason: b.reason, resource_type: planType };
  const changes = {};
  if (path === 'bridge/reassign') {
    check(['open', 'investigating'].includes(row.status), 409, 'Inactive investigation');
    check(row.assigned_user_id !== b.assigned_user_id, 422, 'Unchanged assignee');
    await validateAssignee(row.district_id, b.assigned_user_id, true);
    changes.assigned_user_id = b.assigned_user_id;
    Object.assign(extra, {
      resource_type: caseType,
      previous_assignee: row.assigned_user_id,
      assigned_user_id: b.assigned_user_id,
      district_id: row.district_id,
    });
    result.assigned_user_id = b.assigned_user_id;
  } else if (path === 'bridge/revise') {
    Object.assign(changes, await revise(ctx, row, b, user));
    Object.assign(result, changes);
  } else {
    check(row.status === 'approved', 409, 'Approval required');
    const current = row.allocations.find((a) => a.district_id === b.district_id);
    const dispatch = path === 'bridge/dispatch';
    const dispatched_units = (current.dispatched_units ?? 0) + (dispatch ? b.units : 0);
    const received_units = (current.received_units ?? 0) + (dispatch ? 0 : b.units);
    check(
      dispatched_units <= current.allocated_units && received_units <= dispatched_units,
      422,
      'Units exceed outstanding balance',
    );
    Object.assign(current, { dispatched_units, received_units });
    changes.allocations = row.allocations;
    Object.assign(result, { district_id: b.district_id, dispatched_units, received_units });
    Object.assign(extra, { district_id: b.district_id, units: b.units });
  }
  const updated = await model.updateOne(
    { ...where, version: row.version },
    { $set: changes, $inc: { version: 1 } },
    { runValidators: true },
  );
  check(updated.modifiedCount, 409, 'Stale target version');
  return { result, extra };
}
function progress(row, user) {
  const allocations = row.allocations
    .filter((a) => scope(user, a.district_id))
    .map((a) => {
      const { dispatched_units = 0, received_units = 0 } = a;
      return {
        ...a,
        dispatched_units,
        received_units,
        pending_dispatch: a.allocated_units - dispatched_units,
        in_transit: dispatched_units - received_units,
      };
    });
  const sum = (field) => allocations.reduce((n, a) => n + a[field], 0);
  const state =
    row.status !== 'approved'
      ? row.status
      : !sum('allocated_units')
        ? 'no_units'
        : sum('received_units') === sum('allocated_units')
          ? 'delivered'
          : sum('received_units')
            ? 'partially_received'
            : sum('dispatched_units')
              ? 'in_transit'
              : 'awaiting_dispatch';
  return {
    target_id: row.plan_id,
    ...pick(row, 'version status resource_type'),
    allocations,
    progress: state,
  };
}
export async function readBridge(path, ctx, q, user) {
  allowed(user, 'state_admin', 'district_officer', 'analyst');
  const { meta, run, filter } = ctx;
  const type = q.target_type ?? planType;
  const { row } = await resolveTarget(run, type, q.target_id, user, filter.inference_run_id);
  if (path === 'bridge/progress') return { meta, data: progress(row, user) };
  const where = {
    ...runKey(run),
    resource_id: q.target_id,
    resource_type: { $in: [type, type === planType ? 'allocate' : 'investigation/plan'] },
  };
  if (user.role !== 'state_admin')
    where.$or = [{ district_id: null }, { district_id: { $in: user.district_ids } }];
  const { page, limit } = q;
  const total = await db.audit.countDocuments(where);
  const log = await db.audit
    .find(where)
    .sort({ created_at: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();
  const revisions =
    type === planType
      ? await db.revisions
          .find({
            ...filter,
            plan_id: q.target_id,
            version: { $in: log.map((r) => r.version).filter(Boolean) },
          })
          .lean()
      : [];
  const byVersion = new Map(
    revisions.map((r) => [r.version, r.allocations.filter((a) => scope(user, a.district_id))]),
  );
  const data = log.map((r) => ({
    allocations: byVersion.get(r.version) ?? null,
    ...pick(
      r,
      'audit_id actor_id action result version decision district_id units previous_assignee assigned_user_id',
    ),
    created_at: iso(r.created_at),
  }));
  return { meta: { ...meta, page, limit, total }, data };
}
