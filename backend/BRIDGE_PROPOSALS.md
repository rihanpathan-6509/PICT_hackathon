# Bridge workflow contract

The team confirmed these six additive routes for Stage 3. They are enabled by default. The existing creation and review contracts remain available. See the [Postman workflow](postman/EpiWatch.postman_collection.json) and the authenticated OpenAPI document at `/api/openapi.json`.

## Permissions

All paths below start with `/api/`. A district officer needs a matching assigned district. Analysts can read within scope. Hospital reporters have no Bridge access.

| Method and route | Caller | Effect |
| --- | --- | --- |
| POST investigation/plan | Admin or district officer | Open an investigation and optionally link an alert from the same snapshot. |
| POST bridge/reassign | Admin or district officer | Change an open or investigating case to a different active officer assigned to that district. |
| POST allocate | Admin | Create a proposal at version 1. |
| POST bridge/revise | Admin | Replace all district allocations while proposed. |
| POST reviews | Admin for plans, admin or district officer for cases | Apply a decision to one version. |
| POST bridge/dispatch | Admin | Send a positive integer quantity from an approved allocation. |
| POST bridge/receive | District officer | Confirm receipt of units previously sent to the officer's district. |
| GET bridge/progress | Admin, district officer or analyst | Read one plan and district balances in scope. |
| GET bridge/audit | Admin, district officer or analyst | Page through target events and visible proposal versions. |

## Write examples

Authenticated writes require the session cookies, Origin, X-CSRF-Token and a distinct Idempotency-Key per action. Retry the same payload with the original key. An identical retry returns the original receipt after a fresh permission check. Reload progress for current balances. Changed payloads under a used key return 409. The target, revision, command receipt and audit writes share one MongoDB transaction.

Using the [browser helper](INTEGRATION.md#browser-session), pin `run_demo` and `inf_demo_001`. The examples below represent separate user actions. Keep each action's key for retries. Require an explicit human decision before submitting a review.

```js
const opened = await api('investigation/plan', {
  ...pin, district_id: 'DEMO-D01', assigned_user_id: 'demo_state_admin',
  alert_id: 'alert_inf_demo_001', notes: 'Check reporting coverage'
}, crypto.randomUUID());
await api('bridge/reassign', {
  ...pin, target_id: opened.data.investigation_id, expected_version: 1,
  reason: 'District follow-up', assigned_user_id: 'demo_district_officer'
}, crypto.randomUUID());

const proposal = await api('allocate', {
  ...pin, resource_type: 'staff', available_units: 7, minimum_reserve: 2
}, crypto.randomUUID());
const target = { ...pin, target_id: proposal.data.plan_id };
const revision = await api('bridge/revise', {
  ...target, expected_version: 1, reason: 'Cover both districts',
  allocations: [
    {district_id: 'DEMO-D01', allocated_units: 4},
    {district_id: 'DEMO-D02', allocated_units: 1}
  ]
}, crypto.randomUUID());
```

The revision response includes `data.target_id`, `version: 2`, `status: "proposed"`, allocations with requested, allocated and unmet units, and `unmet_demand: 3`. A reassignment returns the target ID, version, current case status and new assignee. Submit one allocation per district with pinned demand. The server recomputes requested and unmet units from the first known forecast gap and preserves the reserve and available stock. Duplicate, missing, fractional, unchanged and infeasible edits fail with 422.

```js
async function reviewPlan(decision, reason) {
  return api('reviews', {
    ...target, target_type: 'allocation_plan', expected_version: revision.data.version,
    decision, reason
  }, crypto.randomUUID());
}
```

Choose `approve` or `reject`. Either decision advances to version 3. Only the first valid decision commits. A rejected plan requires a fresh proposal. Approval leaves shipment balances unchanged. Any stale version, snapshot mismatch or invalid transition returns 409. A state admin may review their own proposal under the confirmed role rules.

```js
// Admin, after approval
const movement = { ...target, district_id: 'DEMO-D01', units: 4 };
await api('bridge/dispatch', {
  ...movement, expected_version: 3, reason: 'Released for delivery'
}, crypto.randomUUID());

// After the district officer signs in and verifies receipt
const progress = await api('bridge/progress?' + new URLSearchParams(target));
await api('bridge/receive', {
  ...movement, expected_version: progress.data.version, reason: 'Received four units'
}, crypto.randomUUID());
```

The receipt returns the following data inside the standard envelope. The ID is illustrative.

```json
{"target_id":"plan_example","version":5,"status":"approved","district_id":"DEMO-D01","dispatched_units":4,"received_units":4}
```

## Monitoring and history

Use `simulation_run_id`, `inference_run_id` and `target_id` on both reads. Omitting the inference ID selects the current snapshot. Movement versions apply to the whole plan. Each district satisfies `0 ≤ received ≤ dispatched ≤ allocated`. The scoped progress response includes pending_dispatch and in_transit per district. The overall progress can be proposed, rejected, no_units, awaiting_dispatch, in_transit, partially_received or delivered. In this example the officer sees delivered while the admin sees partially_received.

```js
const events = await api('bridge/audit?' + new URLSearchParams({
  ...target, target_type: 'allocation_plan', page: '1', limit: '20'
}));
```

Use `target_type=investigation` for case history. Pages start at 1, default to 50 and allow up to 200. The newest events come first. Use meta.total for the scoped count. Each row includes audit ID, action, actor ID, time, result and version where recorded. Proposal events include scoped allocation rows. Other events can include the decision, affected district, movement quantity or assignee change. The public audit excludes free-text reasons and request bodies. Existing investigation details retain review history. Older records can lack version fields. No historical shipment events are inferred.
