import { authorizeBridge, editBridge, recordRevision } from '../services/workflow.js';
import db from '../models/index.js';
import { transaction } from '../db/connect.js';
import { check, id, hash, allowed } from '../core/utils.js';
import { context, getRun, runKey, districtFilter } from '../repositories/context.js';
import { commands, key } from '../validators/public.js';
import { responses } from '../validators/dto.js';
import { investigate, review, planning } from '../services/bridge.js';
import bcrypt from 'bcrypt';
import { createHmac } from 'node:crypto';
import { saveAccount } from '../services/portal.js';
import { authorizeImport, preview, confirm } from '../services/reportImports.js';
import { submit, authorizeReport, lockIntake } from '../services/reports.js';
import { enqueue } from '../workers/replay.js';

function canonical(obj) {
  if (Array.isArray(obj)) return obj.map(canonical);
  if (obj && typeof obj === 'object')
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, canonical(obj[k])]),
    );
  return obj;
}
export async function command(path, req, client, secret) {
  const { user, request_id } = req;
  const b = commands[path].parse(req.body);
  const run = await getRun(user, b.simulation_run_id);
  const where = {
    ...runKey(run),
    actor_id: user.user_id,
    action: path,
    key: key.parse(check(req.get('Idempotency-Key'), 400, 'Idempotency-Key required')),
  };
  const canonicalBody = JSON.stringify(canonical(req.body));
  const body_hash = b.password
    ? createHmac('sha256', secret).update('report-account:').update(canonicalBody).digest('hex')
    : hash(canonicalBody);
  const http_status = path === 'replay/day' ? 202 : 200;
  const prior = async () => {
    const receipt = await db.commands.findOne(where).lean();
    if (!receipt) return null;
    if (path.startsWith('reports/') && receipt.actor_version != null)
      check(receipt.actor_version === user.version, 409, 'Reporting account changed');
    check(receipt.body_hash === body_hash, 409, 'Idempotency key reused');
    return receipt.response;
  };
  // Recheck scope before returning a cached response after a change to roles.
  if (path.startsWith('bridge/')) {
    await authorizeBridge(path, run, b, user);
  } else if (path === 'reporting/accounts/save') {
    allowed(user, 'state_admin');
  } else if (path.startsWith('reports/import/')) {
    await authorizeImport(run, b, user);
  } else if (path.startsWith('reports/')) {
    await authorizeReport(run, b, user);
  } else if (['allocate', 'replay/day'].includes(path) || b.target_type === 'allocation_plan') {
    allowed(user, 'state_admin');
  } else {
    allowed(user, 'district_officer', 'state_admin');
    if (b.district_id) districtFilter(user, run, b.district_id);
    if (path === 'reviews') {
      const target = check(
        await db.investigations.findOne({ ...runKey(run), investigation_id: b.target_id }).lean(),
        404,
        'Review target not found',
      );
      districtFilter(user, run, target.district_id);
    }
  }
  const previous = await prior();
  if (previous) return previous;
  const passwordHash = b.password ? await bcrypt.hash(b.password, 12) : null;
  const ctx = b.inference_run_id ? await context(run, b.inference_run_id) : null;
  // Calls to the private service stay outside retryable MongoDB transactions.
  const prepared = ['allocate', 'simulate'].includes(path)
    ? await planning(path, ctx, b, user, client)
    : null;
  try {
    return await transaction(async () => {
      const cached = await prior();
      if (cached) return cached;
      let result,
        resource_id,
        extra = {};
      if (path.startsWith('bridge/')) {
        ({ result, extra } = await editBridge(path, ctx, b, user));
        resource_id = b.target_id;
      } else if (path === 'reporting/accounts/save') {
        result = await saveAccount(run, b, passwordHash);
        resource_id = result.user_id;
      } else if (path.startsWith('reports/import/')) {
        result =
          path === 'reports/import/preview'
            ? await preview(run, b, user)
            : await confirm(run, b, user, request_id);
        resource_id = result.batch_id;
      } else if (path.startsWith('reports/')) {
        await lockIntake(run, user);
        result = await submit(run, b, user);
        resource_id = result.report_id;
        extra = { resource_type: 'report', version: b.revision, district_id: result.district_id };
      } else if (path === 'replay/day') {
        allowed(user, 'state_admin');
        result = await enqueue(run, b, hash(JSON.stringify(where)));
        resource_id = result.job_id;
      } else if (path === 'investigation/plan') {
        result = await investigate(ctx, b, user);
        resource_id = result.investigation_id;
      } else if (path === 'reviews') {
        result = await review(run, b, user);
        resource_id = result.target_id;
      } else if (path === 'allocate') {
        const plan = await db.plans.create({
          ...ctx.filter,
          ...prepared,
          resource_type: b.resource_type,
        });
        await recordRevision(plan.toObject(), user.user_id, 'Initial proposal');
        result = prepared;
        resource_id = result.plan_id;
      } else if (path === 'simulate') {
        await db.scenarios.create({
          ...ctx.filter,
          ...prepared,
          created_by: user.user_id,
          district_id: b.district_id,
          horizon_days: b.horizon_days,
        });
        result = prepared;
        resource_id = result.scenario_id;
      }
      const response = {
        data: responses[path].parse(result),
        meta: ctx?.meta ?? runKey(run),
        http_status,
      };
      await db.audit.create({
        ...runKey(run),
        audit_id: id('audit'),
        actor_id: user.user_id,
        action: path,
        resource_type:
          b.target_type ??
          { 'investigation/plan': 'investigation', allocate: 'allocation_plan' }[path] ??
          path,
        version: result.version ?? (path === 'allocate' ? 1 : undefined),
        decision: b.decision,
        inference_run_id: b.inference_run_id,
        ...extra,
        resource_id,
        request_id,
        result: result.acceptance_status ?? result.status ?? 'ok',
      });
      await db.commands.create({
        ...where,
        actor_version: user.version,
        body_hash,
        response,
        http_status,
      });
      return response;
    });
  } catch (err) {
    if (err.code === 11000 || err.status === 409) {
      const cached = await prior();
      if (cached) return cached;
    }
    throw err;
  }
}
