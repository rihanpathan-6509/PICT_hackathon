# Hospital and laboratory reporting portals

This is the frontend contract for the confirmed reporting additions in API 1.2.0. Express owns sessions, scope, validation and publication. All examples use fictional aggregate observations. Never collect names, contact details, patient IDs or hidden evaluation labels here.

## Start and sign in

1. Follow the [Windows or Linux Compose commands](DEPLOYMENT.md) to start Express and the private replica set. The portal demo does not need the optional ML container. For an existing local MongoDB replica set, run `npm ci`, `npm run init:demo` once, set MONGODB_URI in the private .env, then run `npm run migrate`, `npm run seed` and `npm start` in backend/. Existing Stage 3 demos can rerun seed with the original DEMO_PASSWORD to add the lab and portal run. Existing passwords and submissions are retained.
2. Proxy /api to http://127.0.0.1:4000, preserving Origin. Default browser origin is http://localhost:5173. The [browser helper](INTEGRATION.md#browser-session) handles cookies and CSRF. Set `credentials: 'include'` on fetch. Use only Express from the browser.
3. POST `/api/auth/login` with `{email,password}`. Auth data has user_id, email, role, district_ids, facility_ids and csrf_token. Use the exact role string to select navigation. GET `/api/auth/me` restores the session. POST `/api/auth/refresh` with `{}` once to rotate tokens and POST `/api/auth/logout` with `{}` to sign out. Keep CSRF in memory and let the browser handle HttpOnly cookies and Origin.
4. Send JSON and `X-CSRF-Token` on authenticated POSTs. Add `Idempotency-Key` on every non-authentication POST, including preview and confirmation. Generate a different UUID per action. Reuse the original key and body only for a network retry. Never put credentials in a shared collection, source or localStorage.
5. GET `/api/simulation-runs`. Select `run_portal` explicitly for this demonstration. Get the current state_version and current_inference_run_id from that row. Use `/api/docs/` and `/api/openapi.json` after login for the generated schemas.

| Login prefix at @demo.invalid | Home and permitted actions |
| --- | --- |
| hospital_reporter | Hospital overview, clinical and resource forms, CSV, deadlines, history and assigned facility profile. Show diagnostics only at an assigned hospital with lab capability and an eligible lab schedule. |
| laboratory_reporter | Lab overview, diagnostic form, CSV, deadlines, lab history and assigned lab profile. Only lab submissions. |
| district_officer | District reporting monitor, scoped analytical views and investigations. No facility report writes. |
| state_admin | State views, reporting accounts and assignments, monitoring, replay, investigations and allocation reviews. No facility report writes. |
| analyst | Assigned analytical views only. No raw submission history, reporting changes, investigations or allocation decisions. |

Add `laboratory_reporter` to the frontend role union. Route both reporter roles directly to their portals and omit the command centre, planning, Bridge and replay controls. A hospital reporter needs hospital capability plus the selected channel. A lab reporter needs lab capability. Every write rechecks role, site assignment, district, capability, schedule, period and revision.

## Read the portal

All paths below are relative to `/api/`. JSON success responses have `{data,meta}`. Meta includes request_id, status and quality_flags. Run-specific responses add simulation_run_id and data_mode. Paged responses add page, limit and total. Page defaults to 1 and limit to 50, maximum 200. Query keys outside the documented set fail validation.

| Page | Request | Data |
| --- | --- | --- |
| Facility profile | GET `facilities?simulation_run_id=run_portal&district_id=DEMO-D01` | Assigned facilities with facility_id, district_id, name, facility_type, location or null, synthetic and capabilities. Supports page, limit and inference_run_id. Repeat for each assigned district in the run. |
| Overview | GET `reports/schedules?simulation_run_id=run_portal&from=2023-09-18&to=2023-09-18` | Current ledger, including obligations open for the next snapshot. |
| Pending | GET `reports/schedules?simulation_run_id=run_portal&status=overdue` | Use separate due, overdue and partial queries with limit=1 and meta.total for counts. |
| History | GET `reports/history?simulation_run_id=run_portal&channel=lab&outcome=accepted` | Accepted receipts plus payload, newest first. Use report_id to collect revisions. |
| Rejected attempts | GET `reports/history?simulation_run_id=run_portal&outcome=rejected` | Schedule identity, acceptance_status, attempted revision or null, recorded_at, reason and request_id. No rejected payload. |

Schedules and history require simulation_run_id. Optional filters are district_id, facility_id, report_id, channel, inclusive from and to on period_end, page and limit. Only schedules take status. Only history takes outcome, default accepted. These reads show the reporting ledger. Published analytical reads take an inference_run_id to preserve a historical view.

An example schedule row on the first open day follows.

```json
{
  "report_id":"DEMO-L01_lab_2023-09-18", "facility_id":"DEMO-L01",
  "district_id":"DEMO-D01", "channel":"lab",
  "period_start":"2023-09-18", "period_end":"2023-09-18",
  "due_at":"2023-09-18T17:00:00Z", "clock":"2023-09-18T16:00:00Z",
  "status":"due", "latest_revision":0, "next_revision":1,
  "missing":true, "late":false, "can_submit":true
}
```

Without an accepted event, statuses are upcoming for future periods, due through the deadline and overdue after it. Missing remains true until acceptance. Accepted rows are completed, partial for a supplied null count, or nil for explicitly verified zeros. Late is independent of completion. Show can_submit as the current action hint. Refresh it after any write, account change or replay. For a correction, prefill history, retain the schedule identity and submit the complete replacement with next_revision. Prior revisions stay readable. A rejected validation attempt does not consume a revision.

## Manual submission

POST `reports/hospital`, `reports/resources` or `reports/lab` with the same top-level keys shown below. Copy the schedule ID, channel, site and both period dates exactly. District comes from the trusted facility master. Dates are local calendar dates in India, timestamps are ISO UTC with Z. Use a positive integer revision. Do not send district_id, acceptance timestamps, user IDs, mode or extra properties.

```json
{
  "simulation_run_id":"run_portal",
  "report_id":"DEMO-L01_lab_2023-09-18",
  "revision":1, "facility_id":"DEMO-L01", "channel":"lab",
  "period_start":"2023-09-18", "period_end":"2023-09-18",
  "submitted_at":"2023-09-18T16:00:00Z", "is_nil":false,
  "payload":{
    "test_order_id":"ORD-01", "confirmation_event_id":"EVT-01",
    "valid_tests":30, "positive_tests":9, "negative_tests":21,
    "test_type":"mixed", "ns1_tests":20, "igm_tests":10,
    "elisa_tests":4, "rt_pcr_tests":2,
    "tests_ordered":36, "tests_completed":32, "pending_tests":4,
    "invalid_tests":1, "inconclusive_tests":1
  }
}
```

All counts are nonnegative safe integers or null. A required key must be present even if unknown. An optional omitted field is outside the submitted schema. An explicit null count marks the report incomplete. Do not coerce empty form inputs to zero. IDs are opaque codes up to 128 characters matching `^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$`.

| Channel | Required payload keys | Optional payload keys |
| --- | --- | --- |
| hospital | fever_visits, suspected_dengue_visits, admissions, discharges | outpatient_visits, emergency_visits, dengue_admissions, referrals, deaths |
| resources | staffed_beds, occupied_beds, dengue_occupied_beds, stock_units | physical_beds, operational_beds, available_staff, diagnostic_kits |
| lab | test_order_id, confirmation_event_id, valid_tests, positive_tests | test_type, ns1_tests, igm_tests, elisa_tests, rt_pcr_tests, tests_ordered, tests_completed, negative_tests, pending_tests, invalid_tests, inconclusive_tests |

- Dengue admissions cannot exceed admissions. Death counts require the additional deaths capability. Omit deaths on the demo hospital.
- Staffed ≤ operational ≤ physical where known. Dengue occupancy cannot exceed all occupied beds. Occupancy above staffing is accepted with OCCUPANCY_EXCEEDS_STAFFED.
- test_type accepts NS1, IgM, ELISA, RT-PCR, mixed, other or null. Each method count is bounded by orders when known. Methods can overlap. A full lab form must balance ordered = completed + pending, completed = valid + invalid + inconclusive and valid = positive + negative. Positivity is positive / valid and is null for zero or unknown denominators. The original v1 aggregate can omit negative_tests when valid_tests is known.
- Send approved opaque order references for nonzero diagnostic counts and a confirmation reference for positive results. Use null for absent IDs. Each identifier kind is bound to one report per run across sites and dates. A revision can reuse its own references. Test counts do not establish a count of unique patients. No episode total is inferred.
- For verified NIL explicitly set is_nil to true, every required and included numeric count to 0 and lab identifiers to null. A negative-only lab report with tests performed is a regular report. Missing submissions have no accepted event.

A successful manual write returns HTTP 200. For the lab example the receipt looks like this inside the envelope.

```json
{
  "data":{
    "report_id":"DEMO-L01_lab_2023-09-18", "facility_id":"DEMO-L01",
    "district_id":"DEMO-D01", "channel":"lab",
    "period_start":"2023-09-18", "period_end":"2023-09-18",
    "revision":1, "acceptance_status":"accepted",
    "submitted_at":"2023-09-18T16:00:00Z", "received_at":"2023-09-18T16:00:00Z",
    "accepted_at":"2023-09-18T16:00:00Z", "warnings":[],
    "is_nil":false, "late":false, "partial":false, "positivity":0.3,
    "source":"manual", "batch_id":null
  },
  "meta":{"request_id":"req_example","simulation_run_id":"run_portal","data_mode":"mock","quality_flags":[],"status":"ok"}
}
```

Source is manual, csv or ledger. Warnings can also include INCOMPLETE_FIELDS and LATE. Non-lab positivity is null. Show warnings even when acceptance succeeds. The original three response fields remain available.

## CSV upload

Download `GET reports/template?channel=hospital`, `?channel=resources` or `?channel=lab` with credentials. Reporters can download a channel only when at least one assigned facility supports it for their role. Submission also requires an eligible schedule. Successful downloads return text/csv attachments. The same headers are in [clinical](templates/hospital.csv), [resources](templates/resources.csv) and [diagnostic](templates/lab.csv) files.

Use a UTF-8 comma-separated file for one channel and run. Preserve the header order. Limit the name to 128 characters with alphanumeric, underscore or hyphen stem and .csv extension. The server limits CSV text to 32,768 bytes, 50 nonblank records, a parser record limit of 4,096 characters and a 64 KiB JSON envelope. The import routes allow 30 calls per minute per IP. Send literal true or false and decimal integers. Blank required counts become null. Blank optional fields are omitted. Never include identifiable patient information.

```js
// Use the authenticated api helper from INTEGRATION.md
async function previewFile(file, channel, key) {
  if (file.size > 32768) throw new Error('Split this CSV before upload');
  return api('reports/import/preview', {
    simulation_run_id: 'run_portal', channel, filename: file.name, csv: await file.text()
  }, key);
}
async function confirmPreview(preview, key) {
  if (preview.data.status !== 'ready') throw new Error('Fix invalid rows first');
  return api('reports/import/confirm', {
    simulation_run_id: 'run_portal', batch_id: preview.data.batch_id, confirm: true
  }, key);
}
```

Show preview results first. Call confirmPreview only from a separate explicit user action with its own key. The preview writes no accepted reports. Example preview data for a single resource row follows.

```json
{
  "batch_id":"batch_example", "status":"ready", "expires_at":"2026-12-17T12:15:00Z",
  "total_rows":1, "valid_rows":1, "invalid_rows":0, "duplicate_rows":0,
  "accepted_rows":0, "rejected_rows":0,
  "rows":[{"row":2,"status":"valid","report_id":"DEMO-F01_resources_2023-09-18",
           "errors":[],"warnings":["OCCUPANCY_EXCEEDS_STAFFED"]}]
}
```

Rows are numbered from 2 after the header, excluding blank records. Each status is valid, invalid or duplicate. Invalid or unauthorized rows return a null report_id and errors. Duplicate rows are included in invalid_rows. Provide one revision per report per batch. Any invalid row rejects the entire preview with status rejected, accepted_rows 0 and rejected_rows equal to total_rows. Validation errors can arrive inside HTTP 200. File-level errors use HTTP 422. For local CSV export use the [formula-safe validation helper](docs/validationResults.js). Render server text as plain text.

A ready batch belongs to the submitting account and expires after 15 real minutes. Confirmation revalidates assignments, capabilities, run version, schedule, diagnostic references and revisions. A stale batch requires a new preview. A conflict rolls back all writes. Confirmed data contains batch_id, status confirmed, the same six counters, and reports containing full receipts with source csv and batch_id. A retry using the same key returns the original result. A second confirmation with another key conflicts.

## State admin account management

GET `reporting/accounts?simulation_run_id=run_portal&page=1&limit=50` lists reporter accounts intersecting the run districts. POST `reporting/accounts/save` with either body below, using form variables. The response data is one account with user_id, email, role, facility_ids, district_ids, active and version. Passwords are never returned.

```js
const create = { simulation_run_id, email, password, role: 'laboratory_reporter',
                 facility_ids: ['DEMO-L01'] };
const update = { simulation_run_id, user_id: account.user_id,
                 expected_version: account.version, active: true, facility_ids: ['DEMO-F01'] };
```

Use a unique email, a password of at least 12 characters and at most 72 UTF-8 bytes, and 1–50 distinct facility IDs. Only hospital_reporter and laboratory_reporter accounts can be created. District assignments derive from the master. An update replaces the full facility list and active flag, advances the version and revokes existing sessions. For deactivation keep the facility list and send active false. Accounts are global across runs. Use a run containing every intended facility. There is no public registration or privilege promotion.

## Errors and retry behavior

```json
{"error":{"code":"VALIDATION_ERROR","message":"Invalid request fields","details":[{"field":"payload.dengue_admissions","code":"custom","message":"Exceeds admissions"}]},"meta":{"request_id":"req_example"}}
```

Use field and code for inline errors. A custom detail can include message. Show the top-level message when details is empty. Authenticated manual 409 and 422 attempts tied to an authorized schedule are audited separately from accepted events. Authorization failures and unrecognized schedules never create report revisions.

| HTTP | UI action |
| --- | --- |
| 400 | Check JSON size, syntax and idempotency header. |
| 401 | Refresh once or sign in again. |
| 403 | Recheck CSRF, Origin, role, assignment and capability. |
| 404 | Check run, account or batch ownership and expiry. |
| 409 | Reload the schedule or version. Show the latest revision before a correction. Preview changed batches again. |
| 422 | Correct fields, period or file according to the returned error. |
| 429 | Respect Retry-After. |
| 500, 503 | Keep the form and request ID, retry the same action with its original key. |

## End-to-end demonstration

Use a fresh local seed. The [Postman collection](postman/EpiWatch.postman_collection.json) folder **6 · Hospital and laboratory portal** automates this sequence. Set demo_password locally, keep cookies enabled and run the folder in order. Its confirmations are for the disposable demonstration only.

1. As hospital_reporter, select DEMO-F01 in DEMO-D01. Submit the hospital schedule for 18 September with fever_visits 145, suspected_dengue_visits 46, admissions 15, dengue_admissions 8, discharges 9, outpatient_visits 330, emergency_visits 22 and referrals 2.
2. Preview and confirm the resources CSV with 90 staffed beds, 95 occupied, 12 dengue occupied, 120 stock units, 120 physical, 100 operational, 18 staff and 60 kits. Show the occupancy warning.
3. As laboratory_reporter submit the example lab body at DEMO-L01. Check history and 30% positivity.
4. As state_admin read the current state_version from simulation-runs. On a fresh seed POST `replay/day` with `{"simulation_run_id":"run_portal","target_date":"2023-09-18","expected_state_version":1}`. Poll GET `jobs/{job_id}?simulation_run_id=run_portal` from the 202 response until partial or failed. On failure keep the previous dashboard. On success verify the job pin equals current_inference_run_id from simulation-runs before switching views.
5. As district_officer, use simulation_run_id and the published inference_run_id together for GET `reporting/DEMO-D01`, `surveillance/DEMO-D01?from=2023-09-18`, `resources/DEMO-D01` and `data-quality`. Expect 3/3 receipts, 145 fever visits and 9 positives among 30 valid tests. The confirmed case count, risk and blind-spot classification remain unknown.
6. After reviewing evidence, POST `investigation/plan` with both run IDs, district_id DEMO-D01, assigned_user_id demo_district_officer, alert_id null and notes describing the observations. This is an officer decision. No automatic outbreak alert is generated. Use reviews with decision investigate and the returned version, then reload the queue and detail to check notes and review history.
7. Sign out. Sign in as analyst and check the partial dashboard. Submission, investigation and replay requests must return 403. Sign out again.

## Time, snapshots and outstanding dependencies

The dedicated mock run starts on September 17, 2023 with pin inf_portal_initial. The writable clock is 16:00 UTC on the next reporting day, the deadline is 17:00 UTC and the cutoff is 18:29:59 UTC. Copy clock to submitted_at. The server controls the demo timestamps and records real receipt provenance separately. Only one-day advances are allowed through September 21. Corrections for earlier dates are accepted during an open day and affect only later publications. Writes pause during publication. The previous pointer, historical observations and earlier accepted revisions remain intact.

Other runs continue to stamp receipt and acceptance using server wall time. A browser-supplied past date cannot insert a present submission into an old cutoff. The worker selects the latest accepted revision per eligible schedule received and accepted by the cutoff. Unknown inputs stay null. Reporting completeness measures accepted reports divided by due reports, including partial and NIL receipts. Timeliness measures on-time accepted reports divided by accepted reports.

The portal publishes observed counts and deterministic reporting ratios only. Echo is marked partial with REPORTING_METRICS_ONLY. Other engines report INFERENCE_PENDING. The separate live Python harness checks the actual Echo interface. Final episode linkage, authoritative identifier issuance, full feature engineering, production model artifacts and live operational snapshot promotion need their respective owners. Keep large event history in Parquet. This change supplies the backend contract and leaves both frontend branches untouched.
