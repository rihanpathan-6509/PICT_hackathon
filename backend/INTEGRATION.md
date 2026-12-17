# EpiWatch API integration

Start the local demo and seed the database with the [Linux or Windows setup guide](DEPLOYMENT.md). The original run_demo covers 17–19 September 2023. See the [portal guide](REPORTING_PORTAL_INTEGRATION.md) for the separate run_portal scenario. All facilities, reports and scores in this guide are fictional.

## Run the Postman collection

1. Import [EpiWatch.postman_collection.json](postman/EpiWatch.postman_collection.json) into Postman desktop. Use a disposable demo database. The collection submits reports, creates and reviews a case and allocation, and changes the current replay date.
2. Set `demo_password` locally to the value of DEMO_PASSWORD in the private .env or [rehearsal file](REHEARSAL.md). Keep the password out of shared variables, exports and version control. Leave the cookie jar enabled.
3. Check `base_url` (default http://127.0.0.1:4000) and `origin` (default http://localhost:5173). Use the server's APP_ORIGIN value for Origin. The collection allows loopback HTTP destinations only.
4. Run the **entire collection in order**, one iteration, with the Collection Runner. Run-local variables carry CSRF tokens, job IDs and versions across folders. The replay check polls at most 30 times. The final request signs the analyst out.

The 96 collection items cover all 42 v1 operations. A run makes additional calls while polling. Deliberate errors check an unsupported horizon (422), reuse of a command key with different stock (409), access after logout (401), access outside a reporter's district (403) an unknown assignment (422) and three analyst writes (403). These should pass their assertions.

Start each collection run or standalone folder 6 run on a fresh seed. The recording checks depend on an empty resource history, the original portal pointer and a single-day advance. A transport retry reuses the original key and unchanged payload. A new recording gets a new database. The recording folder reads the version before replay and verifies the published pointer before using it.

## Browser session

Serve the browser and /api behind one origin. Configure Vite to proxy /api to the backend and preserve the browser Origin. For local development the frontend runs on port 5173. Use one consistent hostname for the browser. The browser manages HttpOnly cookies and supplies Origin. Never store the password, JWTs or CSRF value in localStorage.

The following example is for the browser. It keeps the CSRF token in memory and leaves retry policy with the caller.

```js
let csrf;

async function api(path, body, key) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    if (path !== 'auth/login') headers['X-CSRF-Token'] = csrf;
    if (key) headers['Idempotency-Key'] = key;
  }
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error?.message || 'API unavailable'), {
      status: response.status, code: result.error?.code, requestId: result.meta?.request_id,
    });
  }
  if (result.data?.csrf_token) csrf = result.data.csrf_token;
  if (path === 'auth/logout') csrf = undefined;
  return result;
}
```

Call `await api('auth/login', { email, password })` with the user's input. On page reload call `await api('auth/me')`. Before access expires, a single `await api('auth/refresh', {})` rotates both cookies and the token. Serialize concurrent refreshes. If the access session has expired and the page has lost its CSRF value, ask the user to sign in again. Sign out with `await api('auth/logout', {})`. After signing in, browse /api/docs/ or download /api/openapi.json.

## Load a consistent dashboard

```js
const runs = await api('simulation-runs');
const run = runs.data.find(r => r.simulation_run_id === 'run_demo');
const overview = await api('overview?simulation_run_id=' + encodeURIComponent(run.simulation_run_id));
const pin = {
  simulation_run_id: overview.meta.simulation_run_id,
  inference_run_id: overview.meta.inference_run_id,
};
const params = new URLSearchParams({ ...pin, horizon_days: '7' });
const forecast = await api('forecast/DEMO-D01?' + params);
```

Use the same pin for every panel. A replay may publish a new snapshot while the browser is reading. Refresh all panels together when the user selects a different snapshot. Show the cutoff, mode, status and quality flags. A null score means unknown. A reported zero and an accepted NIL report carry information. A candidate alert still needs human review. Risk index and anomaly score are separate scales.

- Dates use Maharashtra local time. UTC timestamps include the Z suffix. The last day of a query cannot exceed the selected cutoff. The default window spans 30 days, including both endpoints.
- List queries use page and limit, starting at page 1 with at most 200 items. Facilities require district_id. Reporters can only see their assigned facilities.
- See [the exact initial overview](tests/mock_overview.json). Request IDs vary by call. The mock overview includes one blind spot and a missing risk index.

## Optional dashboard read

State admins, district officers and analysts can use GET `/api/dashboard`. Both run IDs are required. The optional `district_id` narrows the user's scope. Pages start at 1 and contain at most 36 districts sorted by ID. Use `meta.total`, `meta.limit` and `meta.page` to retrieve the rest.

```js
const result = await api('dashboard?' + new URLSearchParams({ ...pin, page: '1' }));
if (result.meta.simulation_run_id !== pin.simulation_run_id ||
    result.meta.inference_run_id !== pin.inference_run_id) throw Error('Snapshot changed');
const { districts, model_statuses } = result.data;
const { partial, surveillance, reporting, resources, risk } = districts[0];
```

Each district has `district_id`, `partial` and the five existing response bodies under `surveillance`, `reporting`, `forecast`, `resources` and `risk`. The history window is 30 days through the cutoff. Forecasts cover up to 14 days after it. Model statuses follow data-quality. A partial publication, incomplete reporting, missing current observation, missing bed counts, missing projections or unknown risk marks the district partial. Any partial row sets the page status to partial. Preserve nulls and empty series. Observed capacity can remain available when forecasts are unavailable.

After selecting a run, fetch overview once. Reuse its pin for dashboard, alerts, clusters and data-quality. Only admins and district officers should request investigations, investigation detail or Bridge audit. Load facilities on district selection and continue past the first 200 until meta.total is reached. Existing per-district routes still work. Keep the previous complete view on a failed refresh. Scope in-memory caches to the signed-in identity, permissions, both run IDs and query parameters. Clear them on logout or reassignment. Refresh mutable reviews, facilities and live reporting separately after writes. Avoid concurrent refresh storms and respect Retry-After on HTTP 429.

Reporters should go directly from identity and run selection to assigned facilities, schedules and history. They cannot open the analytical dashboard.

## Submit commands safely

Create one idempotency key per user action. Keep the same key and body for a network retry. A user edit gets a new key. This example opens an investigation as a state admin or the assigned district officer.

```js
const alerts = await api('alerts?' + new URLSearchParams({ ...pin, district_id: 'DEMO-D01' }));
const command = {
  ...pin, district_id: 'DEMO-D01', alert_id: alerts.data[0].alert_id,
  assigned_user_id: 'demo_district_officer', notes: 'Review the source evidence',
};
const actionKey = crypto.randomUUID();
const created = await api('investigation/plan', command, actionKey);
const started = await api('reviews', {
  ...pin, target_type: 'investigation', target_id: created.data.investigation_id,
  decision: 'investigate', reason: 'Officer started review', expected_version: created.data.version,
}, crypto.randomUUID());
```

An investigation starts open. Use investigate before confirm, reject or request_information. Use reopen for closed investigations. A note also advances the version. Review an allocation with target_type allocation_plan and the returned plan_id. A newly proposed plan starts at version 1. Approval records a human decision. Use the [Bridge guide](BRIDGE_PROPOSALS.md) for reassignment, plan revisions, human review, dispatch, receipt, progress and scoped audits.

## Replay as state admin

For the first advance from the original seed, POST /api/replay/day with a new Idempotency-Key and this JSON.

```json
{"simulation_run_id":"run_demo","target_date":"2023-09-18","expected_state_version":1}
```

HTTP 202 returns an envelope like this one. The IDs are illustrative.

```json
{
  "data":{"job_id":"job_example","inference_run_id":"inf_example","status":"queued"},
  "meta":{"request_id":"req_example","simulation_run_id":"run_demo","data_mode":"mock","quality_flags":[],"status":"ok"}
}
```

Read state_version from the current run before each advance. Poll GET /api/jobs/{job_id} while the status is queued or running. On succeeded or partial, read the current pointer again and load the new dashboard. On failed, keep the previous dashboard and show error_summary. Use a fresh key for a new job after a failure.

## Respond to failures

| HTTP | Browser action |
| --- | --- |
| 400, 422 | Check dates, body fields and command headers. Use error.details for field validation. |
| 401 | Attempt one coordinated refresh when the CSRF value is available. Otherwise sign in. |
| 403 | Check Origin, the latest CSRF value and the user's assigned scope. |
| 404 | Check the run, published snapshot and object IDs together. |
| 409 | Reload versions and review changes before resubmitting. Check the command key for a changed body. |
| 429 | Respect the response retry window. |
| 500, 503 | Show the request ID, preserve the last good view and retry later. |

## Stage a facility master offline

Use the existing flat CSV, Parquet or GeoJSON master and a trusted mapping. No HTTP upload route is involved. From backend/, validate the [sample mapping](tests/fixtures/facility-map.json) and optionally write a new local file.

```sh
npm run stage:facilities -- tests/fixtures/facilities.csv tests/fixtures/facility-map.json
npm run stage:facilities -- tests/fixtures/facilities.csv tests/fixtures/facility-map.json facilities.jsonl
```

The sample has three rows, two unique sites and one exact duplicate. Change the column names in the mapping for another export. The mapping version should change when the source or ID mapping changes. Use string codes to preserve leading zeroes. The site master binds each upstream facility to its canonical ID and district, with an optional canonical taluka_id. An unrecognized site, mismatched district, invalid date, invalid location or conflicting duplicate fails the partition.

Dates use YYYY-MM-DD. Supply true or false for synthetic and a pipe-separated list or array for capabilities. For flat files, map both longitude and latitude columns or neither. For GeoJSON, supply a FeatureCollection with Point geometries in WGS84 longitude, latitude order or null. The final JSONL line contains a manifest with counts and the SHA-256 source checksum. Only mapped fields are retained. Existing output files are preserved. This is a local validation and staging step. It never writes to MongoDB or publishes a run.

For the other sources see [dataset staging](DATASETS.md).

## Endpoint directory

Prefix paths with `/api/` except for `/health`. After login, `/api/docs/` and `/api/openapi.json` provide the exact schemas. Browser calls never go directly to Python.

| Purpose | GET | POST |
| --- | --- | --- |
| Readiness and identity | /health, auth/me | auth/login, auth/refresh, auth/logout |
| Replay | simulation-runs, jobs/{job_id} | replay/day |
| Geography and summary | districts, facilities, overview, dashboard | |
| Observations | surveillance/{district_id}, alerts, reporting/{district_id}, clusters | |
| Planning evidence | forecast/{district_id}, resources/{district_id}, risk/{district_id}, data-quality | simulate, allocate |
| Investigations | investigations, investigations/{id} | investigation/plan, reviews |
| Bridge | bridge/progress, bridge/audit | bridge/reassign, bridge/revise, bridge/dispatch, bridge/receive |
| Reporting portal | reports/schedules, reports/history, reports/template | reports/hospital, reports/lab, reports/resources, reports/import/preview, reports/import/confirm |
| Reporter administration | reporting/accounts | reporting/accounts/save |

## Nine dashboard examples

[Download the paired requests and responses](docs/workspaces.json). Each item contains method, URL, query or body, and the actual JSON response from a fresh mock seed. Use the response property directly for an offline component fixture. IDs generated in other sessions will differ. Create your own proposal before editing it.

| Workspace | Example | Expected interpretation |
| --- | --- | --- |
| Command Centre | overview | 46 reported cases across two fictional districts |
| Pulse | alerts | A high candidate in DEMO-D01 awaiting review |
| Echo | reporting/DEMO-D02 | Blind spot with affected facilities |
| Nexus | clusters | Render the returned list, including an empty state |
| Horizon | forecast/DEMO-D01 | Seven target dates with intervals |
| Prism | risk/DEMO-D01 | Risk index 77. Switch to DEMO-D02 to test unknown risk. |
| Shield | POST allocate | Seven staff available, two reserved, five proposed |
| Bridge | investigations/inv_demo | Open investigation with a linked alert |
| Data Trust | data-quality | Fictional source, flags, coverage and engine statuses |

For example, use `GET /api/alerts?simulation_run_id=run_demo&inference_run_id=inf_demo_001&district_id=DEMO-D01&from=2023-09-17&to=2023-09-17&level=high&page=1&limit=20`. The range filters apply to alerts, reporting and surveillance. District IDs go in the path for district detail and in the query for overview, facilities, districts, investigations, alerts and clusters. Forecasts and resources use horizon_days of 7 or 14. Set geometry=true on districts to request available geometry.

## React example

Use the earlier api helper in the same module. Key the panel by district and snapshot so a previous result cannot flash under a new filter. The effect ignores a request that finishes after unmount.

```jsx
import { useState, useEffect } from 'react';

export function RiskPanel({ pin, district }) {
  const path = 'risk/' + encodeURIComponent(district) + '?' + new URLSearchParams(pin);
  return <RiskValue key={path} path={path} />;
}

function RiskValue({ path }) {
  const [view, setView] = useState({ loading: true });
  useEffect(() => {
    let active = true;
    api(path).then(
      result => { if (active) setView(result); },
      error => { if (active) setView({ error }); }
    );
    return () => { active = false; };
  }, [path]);

  if (view.loading) return <p role="status">Loading risk…</p>;
  if (view.error) return <p role="alert">Unable to load risk. {view.error.requestId}</p>;
  if (view.meta.status === 'unavailable') return <p>Risk engine unavailable</p>;
  if (view.data.risk_index == null) return <p>Risk unknown for this district</p>;
  return <p>{view.data.risk_index} / 100 {view.meta.status === 'partial' && '(partial)'}</p>;
}
```

For list panels, show “No matching records” only after a successful available response with an empty array. Keep 0 visible. A partial snapshot can include unavailable individual engines. Consult data-quality before enabling planning controls. The demo supports the full workflow. Successful planning from private Shield is pending, and both simulation-mode planning calls may return 503. See [ML compatibility](ML_COMPATIBILITY.md) and [Bridge permissions](BRIDGE_PROPOSALS.md).
