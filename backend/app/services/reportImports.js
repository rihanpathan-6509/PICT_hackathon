import { parse } from 'csv-parse/sync';
import db from '../models/index.js';
import { ApiError, allowed, check, hash, id, iso } from '../core/utils.js';
import { commands, payloads } from '../validators/public.js';
import { runKey } from '../repositories/context.js';
import { header } from './portal.js';
import {
  authorizeReport,
  lockIntake,
  reporters,
  reportRefs,
  submit,
  validateReport,
} from './reports.js';

function parseRows({ csv, channel }) {
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(csv), 422, 'Expected UTF-8 CSV text');
  let rows;
  try {
    rows = parse(csv, { bom: true, skip_empty_lines: true, trim: true, max_record_size: 4096 });
  } catch {
    throw new ApiError(422, 'Malformed CSV or inconsistent columns');
  }
  const names = header(channel);
  check(JSON.stringify(rows.shift()) === JSON.stringify(names), 422, 'Use the exact template header');
  check(rows.length > 0 && rows.length <= 50, 422, 'Upload 1 to 50 rows');
  return rows.map((values) => Object.fromEntries(names.map((k, i) => [k, values[i]])));
}

function fromCsv(row, channel, simulation_run_id) {
  const { revision, is_nil, ...rest } = row;
  const payload = {};
  for (const [name, schema] of Object.entries(payloads[channel].shape)) {
    const field = rest[name];
    delete rest[name];
    if (!field && schema.isOptional()) continue;
    payload[name] = !field
      ? null
      : name.endsWith('_id') || name === 'test_type'
        ? field
        : /^\d+$/.test(field)
          ? Number(field)
          : field;
  }
  return commands['reports/' + channel].safeParse({
    ...rest,
    simulation_run_id,
    channel,
    payload,
    revision: /^\d+$/.test(revision) ? Number(revision) : revision,
    is_nil: is_nil === 'true' ? true : is_nil === 'false' ? false : is_nil,
  });
}
export async function preview(run, b, user) {
  const rows = [],
    reports = [],
    seen = new Set();
  const raw = parseRows(b);
  for (const [i, row] of raw.entries()) {
    const info = { row: i + 2, status: 'invalid', errors: [], warnings: [], report_id: null };
    rows.push(info);
    const parsed = fromCsv(row, b.channel, b.simulation_run_id);
    if (!parsed.success) {
      info.errors = parsed.error.issues.map(
        (e) => e.path.join('.') + ' ' + (e.code === 'custom' ? e.message : e.code),
      );
      continue;
    }
    const report = parsed.data;
    const keys = [
      'report/' + report.report_id,
      ...reportRefs(report).map((r) => r.kind + '/' + r.identifier),
    ];
    if (keys.some((k) => seen.has(k))) {
      info.status = 'duplicate';
      info.errors = ['Repeated report or diagnostic reference'];
      continue;
    }
    keys.forEach((k) => seen.add(k));
    try {
      const validation = await validateReport(run, report, user);
      info.status = 'valid';
      info.report_id = report.report_id;
      info.warnings = [
        ...validation.warnings,
        ...(validation.clock > validation.schedule.due_at ? ['LATE'] : []),
      ];
      reports.push(report);
    } catch (err) {
      if (!(err instanceof ApiError) || ![403, 404, 409, 422].includes(err.status)) throw err;
      if (
        err.status === 409 &&
        (err.message.includes('already used') || err.message === 'Revision conflict')
      )
        info.status = 'duplicate';
      info.errors = [err.status === 403 ? 'Facility or channel outside scope' : err.message];
    }
  }
  const total_rows = rows.length,
    valid_rows = reports.length,
    invalid_rows = total_rows - valid_rows;
  const expires_at = new Date(Date.now() + 900000);
  const summary = {
    batch_id: id('batch'),
    total_rows,
    valid_rows,
    invalid_rows,
    duplicate_rows: rows.filter((r) => r.status === 'duplicate').length,
    accepted_rows: 0,
    rejected_rows: invalid_rows ? total_rows : 0,
    status: invalid_rows ? 'rejected' : 'ready',
  };
  await db.imports.create({
    ...runKey(run),
    actor_id: user.user_id,
    batch_id: summary.batch_id,
    checksum: hash(b.csv),
    state_version: run.state_version,
    actor_version: user.version,
    channel: b.channel,
    status: summary.status,
    expires_at,
    summary,
    rows: invalid_rows ? [] : reports,
  });
  return { ...summary, expires_at: iso(expires_at), rows };
}
export async function authorizeImport(run, b, user) {
  allowed(user, ...reporters);
  if (b.channel) {
    check(user.role !== 'laboratory_reporter' || b.channel === 'lab', 403, 'Channel outside scope');
    return;
  }
  const batch = check(
    await db.imports.findOne({ ...runKey(run), batch_id: b.batch_id, actor_id: user.user_id }).lean(),
    404,
    'Batch not found',
  );
  for (const report of batch.rows) await authorizeReport(run, report, user);
  return batch;
}
export async function confirm(run, b, user, request_id) {
  const batch = await authorizeImport(run, b, user);
  check(
    batch.status === 'ready' && batch.expires_at > new Date() && batch.rows.length,
    409,
    'Batch rejected, expired or already confirmed',
  );
  check(
    batch.state_version === run.state_version && batch.actor_version === user.version,
    409,
    'Preview again after run or assignment changes',
  );
  await lockIntake(run, user);
  const changed = await db.imports.updateOne(
    { _id: batch._id, status: 'ready' },
    {
      $set: {
        status: 'confirmed',
        'summary.status': 'confirmed',
        'summary.accepted_rows': batch.rows.length,
      },
      $unset: { expires_at: 1 },
    },
  );
  check(changed.modifiedCount, 409, 'Batch changed');
  const reports = [];
  for (const row of batch.rows) {
    const result = await submit(run, row, user, b.batch_id);
    reports.push(result);
    await db.audit.create({
      ...runKey(run),
      actor_id: user.user_id,
      audit_id: id('audit'),
      action: 'reports/' + row.channel,
      resource_type: 'report',
      resource_id: row.report_id,
      district_id: result.district_id,
      version: row.revision,
      result: 'accepted',
      request_id,
    });
  }
  return { ...batch.summary, status: 'confirmed', accepted_rows: reports.length, reports };
}
