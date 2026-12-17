# Frontend integration readiness

> **Latest connected validation:** See [integration status and live rehearsal guide](../INTEGRATION_STATUS.md). The historical results below describe earlier frontend-only work.

## Scope

Built on Frontend from main at a0402ce. The inspected Express contract is Backend at 432b7ae. The last committed AIML implementation inspected was f008f37. The original checkout and pending Horizon work are separate. This frontend does not implement or train analytical engines.

## Connection and workflows

| Surface | Behavior |
| --- | --- |
| Sessions | Axios uses same-origin /api, browser cookies, CSRF in memory, one concurrent refresh, one retry after a 401 with the original action key, normalized errors and a 15-second request timeout. The app clears cached data on logout. |
| Replay | A run selection reads simulation-runs. The state admin can submit replay/day with expected_state_version. TanStack Query polls jobs by ID. The UI checks the published inference pointer before switching snapshots. A failed command leaves the previous dashboard available. Playback requires an initial confirmation in connected mode. |
| Reads | The overview anchors the simulation and inference IDs. Follow-up reads check both IDs. Callers request bounded ranges from surveillance, reporting, risk, alerts, clusters, forecast, resources, facilities, investigations and data-quality. Only authorized scoped rows should be returned by Express. |
| Roles | Analysts have read access. Hospital reporters do not see Shield and Bridge. District officers and state admins can investigate and simulate. Only state admins may replay, allocate and decide a plan. Express remains the authority. |
| Decisions | Investigation creation uses investigation/plan. Start, note, request information, confirm, reject and reopen use reviews with expected_version. Proposal creation uses allocate. Approval and rejection are separate confirmed reviews. Never dispatch automatically. |
| Planning | Only additional_staff is enabled in the v1 scenario form. Staff units are requested from a state pool with a protected reserve. The actual response determines proposed quantities and unmet need. The typed client does not offer bed transfers. |
| Forecast | The adapter reads the 14-day series and displays either the first seven dates or the full series. The chart draws bounds only for explicitly supplied district intervals. A partial aggregate is labelled with the number of contributing districts. |
| Data boundaries | The bundle includes a simplified geometry reference and fictional fixtures. It includes no patient records, raw historical files or hidden simulation labels. Production routes must never serve a private FastAPI port or database connection. |

## Remaining dependencies and limitations

- The local Express service and MongoDB were unavailable during verification. Run the Backend branch with its demo seed before a live integration test. Intercepted contract responses exercise the browser client only.
- The backend's fictional two-district demo is not an authoritative district crosswalk. Unmatched geometry stays neutral. Validate final names and IDs for every operational run before mapping. Boundaries and watch districts cannot establish transmission.
- The public v1 interface does not include a daily facility submission matrix, full delay histograms, historical EWMA thresholds, a risk-score timeline, detailed resource assumptions, individual feature-pipeline checks, physical and operational bed counts or historical contribution weights. The demo labels these illustrations. In connected mode the console shows returned evidence and missing states. No missing report becomes zero cases.
- Assignment requires a known scoped officer ID. Officer directory, independent allocation history, reassignment, plan edits, delivery receipts, full audit browsing and persistent notification acknowledgements need additional backend contracts. Proposals are visible within the current session and pin. A future plan lookup should return the current version. The initial proposal uses the v1 starting version of 1.
- The first 200 items per list are loaded and paginated locally. Larger results flag partial coverage. CSV is limited to visible authorized data matching the filter. The client requests two district groups at a time. Review aggregate endpoints or rate limits before rapid 36-district server replay.
- A static build must use a matching origin, SPA rewrite rules and HTTPS in deployment. Test cookie rotation, account scoping, concurrent reviews, browser accessibility with assistive technology, field mapping, and production volumes before operational use. The prototype has no medical validation.
