import db from '../models/index.js';
import { allowed, check, id, pick } from '../core/utils.js';
import { runKey, districtFilter } from '../repositories/context.js';
export async function submit(run, body, user) {
  allowed(user, 'hospital_reporter');
  const { facility_id, report_id, channel, payload, is_nil, submitted_at, revision } = body;
  check(user.facility_ids.includes(facility_id), 403, 'Facility outside scope');
  const where = { ...runKey(run), report_id };
  const schedule = check(
    await db.schedules
      .findOne({
        ...where,
        ...pick(body, 'facility_id channel period_start period_end'),
        eligible: true,
      })
      .lean(),
    422,
    'Ineligible schedule',
  );
  districtFilter(user, run, schedule.district_id);
  check(
    await db.facilities.exists({
      facility_id,
      district_id: schedule.district_id,
      capabilities: channel,
      operational_from: { $lte: body.period_start },
      $or: [{ operational_to: null }, { operational_to: { $gte: body.period_end } }],
    }),
    422,
    'Ineligible facility',
  );
  const now = new Date();
  check(Date.parse(submitted_at) <= +now, 422, 'Future submission');
  const last = await db.events.findOne(where).sort({ revision: -1 }).lean();
  check(revision === (last?.revision ?? 0) + 1, 409, 'Revision conflict');
  const payload_ref = id('payload');
  await db.payloads.create({ ...runKey(run), payload_ref, channel, payload });
  const values = Object.values(payload);
  await db.events.create({
    ...where,
    revision,
    submitted_at,
    received_at: now,
    accepted_at: now,
    acceptance_status: 'accepted',
    is_nil,
    payload_ref,
    field_completeness: values.filter((v) => v != null).length / values.length,
  });
  return { report_id, revision, acceptance_status: 'accepted' };
}
