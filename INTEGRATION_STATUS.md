# EpiWatch — frontend/backend integration

Updated 17 December 2026. This integration combines `Backend` (ad69f96) and `frontend/reporting-portal` (d682f08). It does not merge a separate AIML implementation. The demo uses fictional seeded records; it is not clinical or disease-surveillance validation.

## Verification results

| Check | Result |
|---|---|
| Frontend TypeScript | Passed |
| Frontend automated tests | 27/27 passed |
| Backend automated tests | 71/71 passed across five files, with a real MongoDB replica set |
| Backend-mode production build | Passed; Vite warns about large chunks |
| Live browser rehearsal | 8/8 checkpoints passed using the compiled frontend, Express API, and real MongoDB |
| HTTP/API errors during final browser rehearsal | No uncaught JavaScript exceptions or API 5xx responses |
| MongoDB version | 7.0.22, single-node replica set. MongoDB 8 could not start in the validation environment due to its allocator/CPU topology requirement. Retest 8.0 on the deployment host. |
| Private ML service | Not connected. Health reports `db: ok`, `ml_service: unavailable`, `status: partial`. The demo uses mock inference data, not mock HTTP responses. |
| Public production deployment | Not performed |

The browser acceptance script ran the following checks against fresh rehearsal data:

1. Hospital reporter: clinical submission, CSV preview with zero writes, confirmation, report history, 360px layout.
2. Laboratory reporter: lab submission; 9 positive tests / 30 valid tests = 30% positivity.
3. State admin: live alert list and clicking the notification bell again to return to Command Centre.
4. State admin: account creation, run switching, facility reassignment and persistence.
5. State admin: staff what-if scenario, resource proposal and explicit approval, without dispatch.
6. State admin: replay publishes the portal reporting data to the new pin, 3/3 coverage and 145 fever visits.
7. District officer: run switching, published data, standalone assigned investigation, review/status change, direct case link and reload.
8. Analyst: read-only route restrictions, denied direct mutation (403) and logout.

The backend tests additionally cover authorization and session revocation, investigation reassignment, concurrent writes, allocation edits and delivery, replay publication, idempotency, and contract/schema checks. The browser suite is a workflow smoke test, not an exhaustive test of every API operation or every possible browser interaction.

## Integration fixes

- Preserve the selected authorized backend simulation run during a reload within the signed-in browser session.
- Open the newly created investigation directly in Bridge, with an explicit case ID. Never silently review another case.
- Use the same backend run and inference pin when switching scope in Reporter Accounts and Reporting Monitor.
- Do not default a state admin to an ineligible investigator; enter the scoped officer ID.
- Use the allocation plan's own action reason when reviewing it.
- Add a repeatable live acceptance script. The existing intercepted tests remain useful independently.

## Run on Windows / PowerShell

Install Node.js 22.14+ and Docker Desktop. The repository's deployment target is MongoDB 8.0. Use a **dedicated local demo database** and keep it separate from operational data. Run these from a terminal:

```powershell
git clone -b integration/frontend-backend --single-branch https://github.com/rihanpathan-6509/PICT_hackathon.git
cd PICT_hackathon
docker run --name epiwatch-test-mongo --rm -d -p 127.0.0.1:27027:27017 mongo:8.0 --replSet rs0 --bind_ip_all
docker exec epiwatch-test-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
docker exec epiwatch-test-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
```

Wait for the last command to return `true` (repeat it if needed). Then start the backend using the repository's private rehearsal script:

```powershell
cd backend
npm ci
npm run rehearsal -- take1
```

The script creates a random isolated database and generates the demo password and JWT secret in `backend/.env.rehearsal-take1`. Keep this file private. Reuse the same label to resume; use a new lowercase label such as `take2` to obtain fresh data. Check `http://127.0.0.1:4000/health`; `partial` is expected when the ML service is not connected.

Open a second terminal in the repo root:

```powershell
cd frontend
npm ci
$env:VITE_DATA_MODE="backend"
$env:API_ORIGIN="http://127.0.0.1:4000"
npm run build
npm run preview -- --host localhost --port 5173 --strictPort
```

Open `http://localhost:5173`. All five demo accounts share the privately generated demo password:

- hospital_reporter@demo.invalid
- laboratory_reporter@demo.invalid
- state_admin@demo.invalid
- district_officer@demo.invalid
- analyst@demo.invalid

To run the automated browser rehearsal, use fresh data and a third terminal in the repo root (do not run against a real deployment):

```powershell
$env:EPIWATCH_DEMO_PASSWORD=((Get-Content backend/.env.rehearsal-take1 | Where-Object {$_ -like "DEMO_PASSWORD=*"}) -replace "^DEMO_PASSWORD=","")
cd frontend
npx playwright install chromium
node scripts/live-integration.mjs
Remove-Item Env:EPIWATCH_DEMO_PASSWORD
```

If using an installed Chromium binary instead, set `EPIWATCH_CHROMIUM_PATH`. For backend tests, use another dedicated test replica set/database environment and see `backend/README.md`. Frontend tests: `npm run typecheck`, `npm test`. Backend and frontend previous validation notes describe earlier test runs, not this result.

## Final demo recording (rehearsed browser flow)

Use a fresh rehearsal label for the recording, because the acceptance script writes demo records. Keep passwords and secret files off camera. Capture the browser, not the terminal or unrelated account data. Suggested 4-5 minute sequence:

- **0:00–0:25:** State admin Command Centre; explain fictional replay data, alerts, and manual oversight. Show bell toggling back.
- **0:25–1:15:** Hospital reporting (145 fever visits, 46 suspected dengue visits); preview resources CSV and confirm only after inspecting warnings.
- **1:15–1:45:** Lab reporting (9 positive of 30 valid); clearly distinguish positivity from confirmed disease incidence.
- **1:45–2:35:** Switch to state admin, select the portal run and advance one day. Show 3/3 reporting and 145 fever visits. Demonstrate reporter facility reassignment.
- **2:35–3:20:** District officer opens Reporting Monitor, creates a case assigned to the scoped officer, opens Bridge, records a review, reloads to show it persists.
- **3:20–4:15:** Admin uses the default demo run for the staff what-if and allocation proposal; explicitly approves the plan. This does not dispatch resources.
- **4:15–4:35:** Analyst viewing permissions; conclude with the prototype's limitations.

The live browser flow was rehearsed automatically; a final narrated video has not been recorded.

## Before a public deployment

- Run the actual Docker/Nginx stack in `deployment/docker` with MongoDB 8.0 on the intended host; verify health, SPA reloads, API proxy, TLS and secure cookies.
- Supply protected environment secrets, database authentication and access controls; remove demo credentials/disable demo accounts for operational use. Keep MongoDB and private ML ports inaccessible publicly.
- Connect and validate the private ML service and required datasets; verify integration with authorized data, uncertainty and operational limitations.
- Check concurrent traffic, larger datasets, browser accessibility and performance. The production build warning remains.
- Retest all role and write flows in a staging environment on the production configuration. Make no claim of clinical validation or production readiness until these checks are complete.
