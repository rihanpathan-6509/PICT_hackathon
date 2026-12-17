import db from '../models/index.js';
import { check, allowed, id, localDay, iso } from '../core/utils.js';
import { districtFilter, runKey } from '../repositories/context.js';
import { reporters, channels, interactive, isReporter, reportingClock, receipt } from './reports.js';
import { payloads } from '../validators/public.js';

const accountFields = (r) => ({ ...r, email: r.email_normalized });
export async function saveAccount(run, b, password_hash) {
  const sites = await db.facilities
    .find({ facility_id: { $in: b.facility_ids }, district_id: { $in: run.district_ids } })
    .lean();
  const existing =
    b.user_id &&
    check(
      await db.users.findOne({ user_id: b.user_id, role: { $in: reporters } }).lean(),
      404,
      'Reporter not found',
    );
  const role = existing?.role ?? b.role;
  check(
    sites.length === b.facility_ids.length && sites.every((f) => channels(role, f).length),
    422,
    'Incompatible facility assignment',
  );
  const scope = {
    facility_ids: b.facility_ids,
    district_ids: [...new Set(sites.map((f) => f.district_id))],
  };
  if (!existing) {
    const account = await db.users.create({
      ...scope,
      user_id: id('reporter'),
      role,
      active: true,
      email_normalized: b.email.toLowerCase(),
      password_hash,
    });
    return accountFields(account.toObject());
  }
  const updated = check(
    await db.users
      .findOneAndUpdate(
        { user_id: b.user_id, role, version: b.expected_version },
        { $set: { ...scope, active: b.active }, $inc: { version: 1 } },
        { returnDocument: 'after' },
      )
      .lean(),
    409,
    'Account version changed',
  );
  await db.sessions.updateMany(
    { user_id: b.user_id, revoked_at: null },
    { $set: { revoked_at: new Date() } },
  );
  return accountFields(updated);
}

export const header = (channel) => [
  'report_id',
  'revision',
  'facility_id',
  'period_start',
  'period_end',
  'submitted_at',
  'is_nil',
  ...Object.keys(payloads[channel].shape),
];
export async function template(user, channel) {
  allowed(user, ...reporters, 'state_admin', 'district_officer');
  if (isReporter(user)) {
    const sites = await db.facilities
      .find({
        district_id: { $in: user.district_ids },
        facility_id: { $in: user.facility_ids },
      })
      .select('capabilities')
      .lean();
    check(
      sites.some((site) => channels(user.role, site).includes(channel)),
      403,
      'Channel outside scope',
    );
  }
  return header(channel).join(',') + '\r\n';
}
export async function portalRead(path, run, q, user) {
  const { limit, page } = q;
  const skip = (page - 1) * limit;
  const meta = { ...runKey(run), limit, page };
  if (path === 'reporting/accounts') {
    allowed(user, 'state_admin');
    const filter = { role: { $in: reporters }, district_ids: { $in: run.district_ids } };
    const rows = await db.users.find(filter).sort({ user_id: 1 }).skip(skip).limit(limit).lean();
    return {
      meta: { ...meta, total: await db.users.countDocuments(filter) },
      data: rows.map(accountFields),
    };
  }
  allowed(user, ...reporters, 'state_admin', 'district_officer');
  check(!q.from || !q.to || q.from <= q.to, 422, 'Invalid date range');
  const district_id = districtFilter(user, run, q.district_id);
  const scope = runKey(run);
  const filter = { ...scope, district_id, eligible: true };
  if (q.facility_id) filter.facility_id = q.facility_id;
  if (q.report_id) filter.report_id = q.report_id;
  if (q.channel) filter.channel = q.channel;
  if (q.from || q.to)
    filter.period_end = { ...(q.from && { $gte: q.from }), ...(q.to && { $lte: q.to }) };
  if (isReporter(user)) {
    if (q.facility_id) check(user.facility_ids.includes(q.facility_id), 403, 'Facility outside scope');
    const sites = await db.facilities
      .find({ district_id, facility_id: { $in: q.facility_id ? [q.facility_id] : user.facility_ids } })
      .lean();
    const pairs = sites.flatMap((f) =>
      channels(user.role, f)
        .filter((c) => !q.channel || c === q.channel)
        .map((channel) => ({ facility_id: f.facility_id, channel })),
    );
    check(pairs.length, 403, 'Facility or channel outside scope');
    filter.$or = pairs;
  }
  const history = path === 'reports/history';
  if (history && q.outcome === 'rejected') {
    const [result] = await db.schedules.aggregate([
      { $match: filter },
      {
        $lookup: {
          from: 'audit_logs',
          localField: 'report_id',
          foreignField: 'resource_id',
          as: 'attempt',
          pipeline: [{ $match: { ...scope, resource_type: 'report', result: 'rejected' } }],
        },
      },
      { $unwind: '$attempt' },
      {
        $facet: {
          rows: [
            { $sort: { 'attempt.created_at': -1, 'attempt.audit_id': 1 } },
            { $skip: skip },
            { $limit: limit },
          ],
          total: [{ $count: 'count' }],
        },
      },
    ]);
    meta.total = result.total[0]?.count ?? 0;
    return {
      meta,
      data: result.rows.map((s) => ({
        ...s,
        acceptance_status: 'rejected',
        revision: s.attempt.version ?? null,
        recorded_at: iso(s.attempt.created_at),
        request_id: s.attempt.request_id,
        reason: s.attempt.reason,
      })),
    };
  }
  const clock = reportingClock(run),
    today = localDay(clock);
  const stages = [
    { $match: filter },
    {
      $lookup: {
        from: 'reporting_events',
        localField: 'report_id',
        foreignField: 'report_id',
        as: 'event',
        pipeline: [
          { $match: { ...scope, acceptance_status: 'accepted' } },
          { $sort: { revision: -1 } },
          ...(!history ? [{ $limit: 1 }] : []),
        ],
      },
    },
    { $unwind: { path: '$event', preserveNullAndEmptyArrays: !history } },
  ];
  if (!history) {
    stages.push({
      $set: {
        status: {
          $switch: {
            branches: [
              { case: { $eq: ['$event.is_nil', true] }, then: 'nil' },
              {
                case: {
                  $and: [
                    { $eq: ['$event.acceptance_status', 'accepted'] },
                    { $lt: ['$event.field_completeness', 1] },
                  ],
                },
                then: 'partial',
              },
              { case: { $eq: ['$event.acceptance_status', 'accepted'] }, then: 'completed' },
              { case: { $lt: ['$due_at', clock] }, then: 'overdue' },
              { case: { $lte: ['$period_end', today] }, then: 'due' },
            ],
            default: 'upcoming',
          },
        },
      },
    });
    if (q.status) stages.push({ $match: { status: q.status } });
  }
  const sort = history
    ? { 'event.received_at': -1, report_id: 1, 'event.revision': -1 }
    : { due_at: 1, report_id: 1 };
  const [result] = await db.schedules.aggregate([
    ...stages,
    {
      $facet: {
        rows: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  ]);
  meta.total = result.total[0]?.count ?? 0;
  if (!history)
    return {
      meta,
      data: result.rows.map((s) => {
        const revision = s.event?.revision ?? 0;
        return {
          ...s,
          clock: iso(clock),
          due_at: iso(s.due_at),
          latest_revision: revision,
          next_revision: revision + 1,
          missing: s.event?.acceptance_status !== 'accepted',
          late: !!s.event?.accepted_at && s.event.accepted_at > s.due_at,
          can_submit:
            isReporter(user) &&
            s.period_end <= today &&
            (!interactive(run) || (!run.pending_job && today <= run.end_date)),
        };
      }),
    };
  const records = await db.payloads
    .find({ ...scope, payload_ref: { $in: result.rows.map((s) => s.event.payload_ref) } })
    .lean();
  const payloadByRef = new Map(records.map((r) => [r.payload_ref, r.payload]));
  return {
    meta,
    data: result.rows.map((s) => {
      const payload = check(payloadByRef.get(s.event.payload_ref), 503, 'Missing report payload');
      return { ...receipt(s, s.event, payload), payload };
    }),
  };
}
