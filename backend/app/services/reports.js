import db from '../models/index.js';
import { allowed, check, id, pick, localDay, shift, iso } from '../core/utils.js';
import { runKey, districtFilter } from '../repositories/context.js';

export const reporters = ['hospital_reporter', 'laboratory_reporter'];
export const isReporter = (user) => reporters.includes(user.role);
export const interactive = (run) => run.interactive === true && ['mock', 'simulation'].includes(run.data_mode);

// The demo clock is determined only by the published pointer, never by the browser.
export function reportingClock(run) {
  if (!interactive(run)) return new Date();
  return new Date(shift(localDay(run.current_as_of_timestamp), 1) + 'T16:00:00Z');
}
export function channels(role, facility) {
  const capabilities = facility.capabilities;
  if (role === 'laboratory_reporter') return capabilities.includes('lab') ? ['lab'] : [];
  if (role === 'hospital_reporter' && !capabilities.includes('hospital')) return [];
  return ['hospital', 'resources', 'lab'].filter((c) => capabilities.includes(c));
}
export async function authorizeReport(run, b, user) {
  allowed(user, ...reporters);
  check(user.facility_ids.includes(b.facility_id), 403, 'Facility outside scope');
  const facility = check(
    await db.facilities.findOne({ facility_id: b.facility_id }).lean(),
    403,
    'Unknown facility',
  );
  districtFilter(user, run, facility.district_id);
  check(channels(user.role, facility).includes(b.channel), 403, 'Channel outside scope');
  if (b.payload?.deaths != null)
    check(facility.capabilities.includes('deaths'), 403, 'Death reporting not enabled');
  return facility;
}
export function reportRefs(b) {
  return b.channel === 'lab'
    ? ['test_order_id', 'confirmation_event_id']
        .filter((k) => b.payload[k])
        .map((kind) => ({ kind, identifier: b.payload[kind] }))
    : [];
}
export function reportQuality(payload) {
  const counts = Object.entries(payload).filter(([k]) => !k.endsWith('_id') && k !== 'test_type');
  const quality = counts.filter(([, v]) => v != null).length / counts.length;
  const warnings = quality < 1 ? ['INCOMPLETE_FIELDS'] : [];
  if (payload.staffed_beds != null && payload.occupied_beds > payload.staffed_beds)
    warnings.push('OCCUPANCY_EXCEEDS_STAFFED');
  return { field_completeness: quality, warnings };
}
export function receipt(schedule, event, payload) {
  const { positive_tests, negative_tests, valid_tests } = payload;
  const denominator =
    negative_tests != null && positive_tests != null ? positive_tests + negative_tests : valid_tests;
  const late = !!event.accepted_at && +event.accepted_at > +schedule.due_at;
  const partial = event.field_completeness < 1;
  return {
    ...pick(schedule, 'facility_id district_id report_id period_start period_end channel'),
    ...pick(event, 'revision acceptance_status is_nil batch_id'),
    source: event.source ?? 'ledger',
    submitted_at: iso(event.submitted_at),
    received_at: iso(event.received_at),
    accepted_at: event.accepted_at ? iso(event.accepted_at) : null,
    warnings: [...(event.warnings ?? []), ...(late ? ['LATE'] : [])],
    late,
    partial,
    positivity: denominator && positive_tests != null ? positive_tests / denominator : null,
  };
}
export async function validateReport(run, b, user) {
  const facility = await authorizeReport(run, b, user);
  const where = { ...runKey(run), report_id: b.report_id };
  const schedule = check(
    await db.schedules
      .findOne({
        ...where,
        ...pick(b, 'facility_id channel period_start period_end'),
        district_id: facility.district_id,
        eligible: true,
      })
      .lean(),
    422,
    'Ineligible schedule',
  );
  check(
    b.period_start >= run.start_date &&
      b.period_end <= run.end_date &&
      facility.operational_from <= b.period_start &&
      (!facility.operational_to || facility.operational_to >= b.period_end),
    422,
    'Outside active period',
  );
  const clock = reportingClock(run);
  check(
    b.period_end <= localDay(clock) && Date.parse(b.submitted_at) <= +clock,
    422,
    'Future submission or reporting period',
  );
  if (interactive(run))
    check(!run.pending_job && localDay(clock) <= run.end_date, 409, 'Reporting window closed');
  const last = await db.events
    .findOne({ ...where, acceptance_status: 'accepted' })
    .sort({ revision: -1 })
    .lean();
  check(b.revision === (last?.revision ?? 0) + 1, 409, 'Revision conflict');
  const refs = reportRefs(b);
  if (refs.length) {
    const scope = runKey(run);
    check(
      !(await db.reportIdentifiers.exists({ ...scope, report_id: { $ne: b.report_id }, $or: refs })),
      409,
      'Diagnostic reference already used',
    );
    // Pre-portal payloads have no identifier reservation. Check their accepted ledger too.
    const legacy = await db.payloads
      .find({
        ...scope,
        channel: 'lab',
        $or: refs.map((r) => ({ ['payload.' + r.kind]: r.identifier })),
      })
      .distinct('payload_ref');
    if (legacy.length)
      check(
        !(await db.events.exists({
          ...scope,
          report_id: { $ne: b.report_id },
          acceptance_status: 'accepted',
          payload_ref: { $in: legacy },
        })),
        409,
        'Diagnostic reference already used',
      );
  }
  return { schedule, clock, refs, ...reportQuality(b.payload) };
}

// Lock the active assignment and the interactive run in the same transaction as the events.
// The replay worker cannot queue a snapshot midway through a confirmed batch.
export async function lockIntake(run, user) {
  const member = await db.users.updateOne(
    { user_id: user.user_id, active: true, role: user.role, version: user.version },
    { $inc: { intake_version: 1 } },
  );
  check(member.matchedCount, 409, 'Account changed');
  if (interactive(run)) {
    const locked = await db.runs.updateOne(
      { ...runKey(run), state_version: run.state_version, pending_job: null },
      { $inc: { intake_version: 1 } },
    );
    check(locked.matchedCount, 409, 'Reporting window changed');
  }
}
export async function submit(run, b, user, batch_id = null) {
  const { schedule, clock, refs, warnings, field_completeness } = await validateReport(run, b, user);
  const { report_id, channel, revision, is_nil, payload } = b;
  const scope = runKey(run);
  for (const ref of refs) {
    await db.reportIdentifiers.updateOne(
      { ...scope, ...ref, report_id },
      { $setOnInsert: { ...scope, ...ref, report_id } },
      { upsert: true },
    );
  }
  const payload_ref = id('payload');
  await db.payloads.create({ ...scope, payload_ref, channel, payload });
  const event = {
    ...scope,
    report_id,
    revision,
    submitted_at: interactive(run) ? clock : new Date(b.submitted_at),
    received_at: clock,
    accepted_at: clock,
    recorded_at: new Date(),
    acceptance_status: 'accepted',
    actor_id: user.user_id,
    source: batch_id ? 'csv' : 'manual',
    batch_id,
    is_nil,
    payload_ref,
    field_completeness,
    warnings,
  };
  await db.events.create(event);
  return receipt(schedule, event, payload);
}

// Audit only attempts that can be bound to an actual authorized schedule. Rejections
// do not reserve identifiers or consume the next accepted revision.
export async function auditRejection(req, failure) {
  const { user, body, request_id } = req;
  if (!isReporter(user) || ![409, 422].includes(failure.status)) return;
  const route = req.route?.path;
  if (!['/api/reports/hospital', '/api/reports/lab', '/api/reports/resources'].includes(route)) return;
  if (
    typeof body?.report_id !== 'string' ||
    typeof body.simulation_run_id !== 'string' ||
    !user.facility_ids.includes(body.facility_id)
  )
    return;
  const channel = route.split('/').at(-1);
  const schedule = await db.schedules
    .findOne({
      simulation_run_id: body.simulation_run_id,
      report_id: body.report_id,
      channel,
      facility_id: body.facility_id,
      district_id: { $in: user.district_ids },
      eligible: true,
    })
    .lean();
  if (!schedule) return;
  const facility = await db.facilities.findOne(pick(schedule, 'facility_id district_id')).lean();
  if (!facility || !channels(user.role, facility).includes(channel)) return;
  await db.audit.create({
    ...runKey(schedule),
    audit_id: id('audit'),
    actor_id: user.user_id,
    action: 'reports/' + channel,
    request_id,
    resource_id: schedule.report_id,
    resource_type: 'report',
    district_id: schedule.district_id,
    result: 'rejected',
    version: Number.isSafeInteger(body.revision) && body.revision > 0 ? body.revision : null,
    reason: failure.message,
  });
}
