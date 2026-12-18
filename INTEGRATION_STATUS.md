# EpiWatch integration results — 18 December 2026

[Windows setup and step-by-step tests](WALKTHROUGH.md)

The combined source is based on Integration (643c00f), which already contained AIML (93c0032) and the earlier frontend/backend branch (9f02ff7). These checks used Node 24, Python 3.12, MongoDB 7.0.22, Chromium and disposable fictional data.

| Check | Observed result |
| --- | --- |
| Python | 186 passed, 37 subtests passed. An AnyIO pytest deprecation warning remains. |
| Express and MongoDB | 71 passed. Includes transactions, permissions, stale writes and API contract checks. |
| Frontend | 45 passed, one alert test skipped because the Maharashtra alert fixture was missing. |
| TypeScript and backend-mode build | Passed. MapLibre still exceeds the Vite chunk warning threshold. |
| Intercepted browser checks | Session refresh, CSRF, replay recovery, reporter isolation, CSV, mobile layout and role restrictions passed. |
| Reporting browser test | Eight checkpoints passed with real Express and MongoDB, five roles, seeded analytics. |
| Private FastAPI | Auth, version mismatches, historical pin, partial availability and reporting aggregates passed. |
| Two-district browser test | Real FastAPI inference with six engines, Express publication to MongoDB, Pulse through Shield navigation, 14-day forecast, risk consistency, staff scenario and allocation reserve passed. |
| Full 36-district simulation | Blocked. The trained sim-ops artifacts, reference tables and processed inputs are not present. See the bundle checklist in the walkthrough. |
| External feeds and live map tiles | No live availability claim. Validate on the demo network. |
| Predictive model evaluation and production deployment | Pending. No model performance or operational readiness claim. |

The six-engine test uses temporary Pulse and Horizon models trained on the repository's two-district synthetic fixture. It does not reproduce the team's full simulation. The five-role reporting test runs separately.

## Earlier reporting-only rehearsal — 17 December

The following instructions cover the earlier persistent take1/take2 workflow. Use the [current guide](WALKTHROUGH.md) for ML testing.


The Windows run used Node.js 24.18.0, local MongoDB 7.0.40, Express on port 4001 and Vite on port 5173. The browser script passed all eight checks with a fresh rehearsal database. The State Admin dashboard showed the following values for `run_portal` on 18 September 2023.

| Published metric | Observed |
|---|---|
| Accepted reports | 3/3 (hospital, resources, laboratory) |
| Reporting completeness | 100% |
| Fever visits | 145 |
| Suspected dengue visits | 46 |
| Positive / valid tests | 9/30 (30%) |
| Occupied / staffed beds | 95/90 (105.6%), intentional overcapacity warning test |
| Confirmed cases and risk | Unknown, inference pending |

The script publishes 18 September automatically. Select `run_portal` and **leave replay paused** to inspect these values. Play or Next day advances the snapshot. This interactive run only advances one day at a time and cannot rewind. Use Reporting Monitor with both date filters set to 18 September to inspect older receipts. If the reporting window has closed, use a new rehearsal label for another full test. Reusing a label resumes the existing data.

## Integration fixes

- Preserve the selected authorized backend simulation run during a reload within the signed-in browser session.
- Open the newly created investigation directly in Bridge, with an explicit case ID. Never silently review another case.
- Use the same backend run and inference pin when switching scope in Reporter Accounts and Reporting Monitor.
- Do not default a state admin to an ineligible investigator; enter the scoped officer ID.
- Use the allocation plan's own action reason when reviewing it.
- Add a repeatable live acceptance script. The existing intercepted tests remain useful independently.

## Run on Windows / PowerShell

Install Node.js 22.14+ and choose one MongoDB option below. The deployment target is MongoDB 8.0. Use a dedicated local demo database. Skip the clone step if you already have this branch.

```powershell
git clone -b integration/frontend-backend --single-branch https://github.com/rihanpathan-6509/PICT_hackathon.git
Set-Location PICT_hackathon
```

### Option A — local MongoDB without Docker

In a separate PowerShell terminal, start the dedicated replica set. Adjust the executable path to your installed server version. Keep this terminal running.

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\epiwatch-db"
& "C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe" --dbpath "$env:USERPROFILE\epiwatch-db" --port 27027 --replSet rs0 --bind_ip 127.0.0.1
```

Only for a new database directory, run `mongosh --port 27027` in another terminal and enter these commands inside the MongoDB shell.

```javascript
rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27027"}]})
exit
```

Check readiness from PowerShell on every startup. Wait for `true`, then skip to the backend section.

```powershell
mongosh --port 27027 --quiet --eval "db.hello().isWritablePrimary"
```

### Option B — Docker Desktop

```powershell
docker run --name epiwatch-test-mongo --rm -d -p 127.0.0.1:27027:27017 mongo:8.0 --replSet rs0 --bind_ip_all
docker exec epiwatch-test-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
docker exec epiwatch-test-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
```

Wait for the last command to return `true` (repeat it if needed).

### Backend and frontend

Start the backend from the repository root. If port 4000 is busy, use `npm run rehearsal -- take2 4001` instead. In the steps below, replace port 4000 with 4001 for both the health check and API_ORIGIN, and use `.env.rehearsal-take2` wherever the password file is read. Restart Vite after changing API_ORIGIN.

```powershell
cd backend
npm ci
npm run rehearsal -- take1
```

The script creates a random isolated database and generates the demo password and JWT secret in `backend/.env.rehearsal-take1`. Keep this file private. Reuse the same label to resume; use a new lowercase label such as `take2` to obtain fresh data. Check `http://127.0.0.1:4000/health`; `partial` is expected when the ML service is not connected.

Open another terminal in the repo root.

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

To run the automated browser rehearsal, use fresh data and a separate terminal in the repo root (do not run against a real deployment):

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
