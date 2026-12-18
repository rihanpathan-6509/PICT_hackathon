# EpiWatch | Test the integrated system

This branch includes React, Express, MongoDB integration and the private FastAPI service. There are three independent demo modes. Use fictional inputs only.

| Mode | What it verifies | Local address |
| --- | --- | --- |
| Fixture | Six Python engines on two fictional districts, with temporary Pulse and Horizon models fitted from synthetic examples | http://127.0.0.1:5193 |
| Reporting | Five roles, manual entries, CSV, approvals and replay using seeded mock analytics | http://127.0.0.1:5191 |
| Maharashtra | A 36-district simulation for 21–22 October 2024. Requires the team's generated inputs and trained models | http://127.0.0.1:5188 |

The fixture and reporting modes have separate temporary databases. A report entered in one will not appear in the other. The full Maharashtra simulation is the test for the combined Solapur reporting-to-inference flow. The old `npm run rehearsal -- take2` command explicitly disables the private ML service.

## 1. Set up Windows once

Open a new VS Code PowerShell terminal at the repository root. Keep any uncommitted work safe before switching branches. If your current branch is already `integration/frontend-backend`, use these commands.

```powershell
git status --short --branch
git pull --ff-only origin integration/frontend-backend
git lfs pull --include="tests/fixtures/nexus_demo.geojson"
node --version
py -3.12 --version
mongosh --version
```

Use Node 24, Python 3.12, Git LFS, mongosh and a local MongoDB server. The launcher looks for mongod on PATH and then in the standard Windows MongoDB 7.0 folder. It starts a temporary replica set on a free loopback port, checks commit and rollback, and cleans up after the run. No Docker or manual rs.initiate is required here. Leave the earlier take1/take2 databases alone.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm.cmd --prefix backend ci
npm.cmd --prefix frontend ci
Push-Location frontend
npx.cmd playwright install chromium
Pop-Location
```

If you use an existing Chromium browser instead, set `EPIWATCH_CHROMIUM_PATH` to that executable. The test servers use ports 5191–5195. Keep them free when running the suite. The local preview prints a temporary password. Keep it off screen when recording.

## 2. Run the repeatable checks

```powershell
.\.venv\Scripts\python.exe scripts/run/verify_stack.py
```

Look for `PASS local fixture stack` after the last test. The runner stops at the first failure. It runs Python tests, frontend tests, a backend-mode production build, intercepted browser checks, backend tests against MongoDB, an authenticated Express–FastAPI test, a five-role browser test and a separate six-engine browser test. These use disposable data. The one frontend test requiring the full Pulse alert fixture is skipped when that file is missing.

For a targeted rerun use the commands below individually.

```powershell
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay backend-tests
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay portal-browser
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay fixture-browser
```

## 3. Inspect live ML in the browser

```powershell
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay fixture-serve
```

Wait for the temporary credentials, then open http://127.0.0.1:5193 and sign in as `state_admin@demo.invalid`. Keep the terminal running. This exercise has a single snapshot, 18 April 2023. The data mode remains mock to identify fictional inputs. Express calls FastAPI over authenticated HTTP. The real Maharashtra map does not represent these two fictional districts.

1. Open Command Centre and Data Trust. Check the two districts, engine statuses and snapshot. Missing values must stay unknown.
2. In Pulse, inspect Candidate ranking. In Echo, inspect Reporting completeness. Open Nexus and check Cluster evolution. An empty cluster list alone does not mean the service failed.
3. In Horizon choose 14 days and compare the daily trajectory to the 7-day view. In Prism inspect the investigation ranking and supporting evidence.
4. In Shield add three staff and select Compare scenario. Confirm the change. Staff capacity should rise by three. Create a proposal with 12 staff and a reserve of three. At most nine can be allocated. Inspect it in Bridge. This is a proposal and causes no real dispatch.
5. In browser DevTools, inspect Network → Fetch/XHR. Check the same simulation and inference IDs across overview, forecast, risk and scenario responses. Private ML credentials must stay out of the browser.

Stop the launcher with Ctrl+C when finished. Use a fresh launch to repeat the exercise.

## 4. Test the five user roles manually

```powershell
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay portal-serve
```

Open http://127.0.0.1:5191. Use the printed password and append `@demo.invalid` to each role below. Sign out between roles. Keep this one server running for the entire sequence.

1. **hospital_reporter** — In run_portal, choose 18 September 2023 for DEMO-F01. Submit 145 fever visits, 46 suspected visits, 15 admissions, 9 discharges, 330 outpatient, 22 emergency, 8 dengue admissions and 2 referrals. Check the accepted receipt. Submit resources for the same date with 90 staffed beds, 75 occupied, 12 dengue occupied, stock 120, 120 physical beds, 100 operational beds, 18 staff and 60 kits. Leave NIL unchecked. The automated CSV test separately uses 95 occupied beds to exercise the overcapacity warning. Preview must write zero rows until confirmed.
2. **laboratory_reporter** — For DEMO-L01 on the same day enter ORD-01, EVT-01, mixed, 36 ordered, 32 completed, 4 pending, 30 valid, 9 positive, 21 negative, 1 invalid and 1 inconclusive. Submit and confirm an accepted receipt. A preview alone does not save. Positivity should read 30%. Positive tests are not a unique patient count.
3. **state_admin** — Select run_portal in Reporting Monitor. Filter From and To to 18 September and verify all three receipts. Return to Command Centre. From 17 September click Next day once and confirm. Expect 3/3 reports, 145 fever visits, 9/30 and 30%. This run publishes reporting metrics only. Do not advance again to look for earlier data.
4. **district_officer** — Select run_portal and open Reporting Monitor. Create a standalone investigation with notes. Open that case in Bridge, record a review and refresh. Verify the same case and review remain. Try opening Reporter Accounts and confirm access is denied.
5. **analyst** — Verify published values and confirm that Bridge, Shield and Reporter Accounts are restricted. The automated test also verifies that a direct investigation write receives HTTP 403.
6. **state_admin** — Switch to run_demo. Click the bell twice to open alerts and return. In Reporter Accounts create a temporary hospital reporter for DEMO-F01, move that account to DEMO-F02 and verify the new assignment. Use Shield to propose staffing, then Bridge to approve with a reason. Do not reassign your seeded reporter mid-demo.

## 5. Run the Maharashtra simulation when the team bundle arrives

The repository excludes generated model weights and processed simulation data. Only use trusted team artifacts. Keep them local. Request these folders for the same build, along with the Python package versions used to train the models.

- `ml/artifacts/pulse/sim-ops-v3/` and `ml/artifacts/horizon/sim-ops-v2/`, including model.joblib and metadata.json in each
- `data/processed/sim_001_v2/` with features.parquet, district_daily Parquet partitions, graph.json, capacity.json and, if available, replay_request.json
- `data/raw/synthetic/shared_simulation_state/sim_001_v2/` with registry.parquet and adjacency.parquet

Run from the repository root. The preflight lists missing files. When all inputs exist and replay_request.json is missing it generates the October replay and refreshes the HTML replay page.

```powershell
.\.venv\Scripts\python.exe scripts/run/check_bundle.py
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay test
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay browser
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay serve
```

For the optional standalone Pulse test, run `python -m pipelines.generation.service_check --backend .` in the activated environment, then set `$env:EPIWATCH_ALERT_FIXTURE=(Resolve-Path data/processed/sim_001_v2/live_alerts.json).Path` and rerun the frontend tests. Remove that environment variable afterwards.

The current regression expectations are 36 districts, two high-priority and four watchlist alerts, five clusters, and 14 forecast points for Solapur on 21 October. Check the district layer and street map, then zoom to level 9 or closer for hospital/lab pins. Verify filters and spot-check the data source labels for weather, WHO and IDSP separately. Live feed and map availability depend on network access.

Submit Solapur hospital and lab reports for 22 October before advancing the replay once. This simulation expects two channels. Check the updated forecast, the alert and the district officer's linked investigation after refresh. These are expected results until verified against the matching bundle.

## 6. Remaining validation

Run the Maharashtra tests before claiming full replay readiness. Record model evaluation separately with a frozen dataset version, documented time split, baseline, error metrics by engine and horizon, missing-data coverage and known limitations. The two-district tests measure software behavior. They do not establish predictive accuracy, clinical validity or production readiness. Deployment still requires its own staging run, including proxy routes, HTTPS, secrets, access controls and external feeds.
