# Bridge decisions for team review

These proposed changes need agreement from the backend and frontend owners. The v1 routes, request bodies and OpenAPI definitions remain unchanged.

| Workflow | Current v1 behavior | Proposed decision |
| --- | --- | --- |
| Reassignment | The creator chooses an officer when opening an investigation. | Permit a state admin or an officer in the same district to reassign an active case. Validate the new assignee against that district. Record the previous assignee, new assignee, reason and actor. |
| Plan edits | A state admin can approve or reject a proposed plan. | Accept changes only on proposed plans. Recompute unmet demand against pinned evidence, enforce integer units and minimum reserves, save an immutable revision and require explicit approval of that revision. |
| Delivery | Approval ends the current workflow. | Record separate per-district dispatch and receipt events for approved plans. Confirm who may attest to dispatch and receipt. Prevent cumulative quantities from exceeding approved or dispatched units. |
| Audit browsing | Investigation detail returns review history. Audit events are persisted internally. | Add paginated, read-only history by target with the target's current scope checks. Return action, time, reviewer, version and outcome. Exclude credentials, report payloads and hidden simulation state. |

For each write, reuse the v1 session, Origin, CSRF and idempotency checks. Reject stale expected_version values with HTTP 409. Commit the version, event, receipt and audit log in one transaction. Decide whether a reopened investigation may keep its previous assignee and how long review notes should be retained.

Before exposing these operations, agree on paths, decision names, role permissions, and response examples. Add versioned OpenAPI definitions, positive and negative role tests, concurrent write tests and Postman examples in the same change.
