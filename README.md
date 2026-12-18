# EpiWatch | Maharashtra dengue surveillance demo

PICT Hackathon HC-06. This branch combines the React console, Express API, MongoDB reporting ledger and private FastAPI inference service. Case counts, alerts and recommendations are simulated. The optional provider location directory is independent of these reports. Use fictional aggregate reports only. Do not enter patient identifiers or use results for clinical decisions.

## Run without a replay kit

Use the [Windows walkthrough](WALKTHROUGH.md) for the included two-district fixture or five-role reporting demo. With the dependencies installed, run from the repo root in PowerShell.

~~~powershell
.\.venv\Scripts\python.exe scripts/run/verify_stack.py
.\.venv\Scripts\python.exe scripts/run/check_mongo.py --backend backend --replay fixture-serve
~~~

Open http://127.0.0.1:5193 and sign in with the temporary credentials printed by the launcher. This runs the six engines on synthetic data. The stack check also exercises seven days of reporting for 36 synthetic districts without loading statewide model files. See [integration notes](INTEGRATION_STATUS.md) for scope.

## Choose a demo

- **Instant walkthrough**. Open [EpiWatch-Replay.html](demo/presentation/EpiWatch-Replay.html) in a browser after downloading it. This saved snapshot works without a database.
- **Frontend preview**. Use the [frontend setup](frontend/README.md) for a mock interface with no Python or database requirement.
- **Interactive week**. Follow the instructions below for 36 districts, five roles and seven daily advances. A clone includes the code. The separately supplied replay kit contains the simulation inputs and trained models.

## Install the interactive week on Windows

Use PowerShell, Git, Node.js 24, Python 3.14 x64, MongoDB Community Server 7 and mongosh. The tested runtimes were Node 24.17 and Python 3.14.6. Put mongosh and mongod on PATH. The launcher also checks the default MongoDB 7 Windows install location. A running system database is unnecessary.

~~~powershell
git clone --branch epiwatch --single-branch https://github.com/rihanpathan-6509/PICT_hackathon.git EpiWatch
Set-Location EpiWatch
npm.cmd ci --prefix frontend
npm.cmd ci --prefix backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-replay.txt
$env:Path = "$(Resolve-Path .\.venv\Scripts);$env:Path"
~~~

Run the remaining commands from the repository root. In a new terminal, repeat the last line to use the virtual environment. For training and auditing, install the broader dependencies in requirements.txt as well.

### Prepare the replay kit

On the team's machine with the full sim_001_v2 dataset and trained models, run this once with a new destination directory.

~~~powershell
python -m pipelines.generation.export_week ..\EpiWatch-week
~~~

Transfer the resulting folder privately to the parent of the fresh checkout. Only load trusted team artifacts. Joblib files can execute code. The export contains 63 days of input history including the demo week, two model versions, the capacity plan, the graph and district reference tables. It excludes credentials, outbreak labels and raw records.

On a **fresh checkout only**, copy the kit. Skip the copy on a machine with the full dataset. Mixing the small replay extract into a full dataset would duplicate records.

~~~powershell
Copy-Item ..\EpiWatch-week\data . -Recurse -Force
Copy-Item ..\EpiWatch-week\ml . -Recurse -Force
python -m pipelines.generation.replay --refresh
python -m pipelines.generation.check_statewide backend
~~~

The offline check uses in-memory reporting fixtures and actual model inference. It validates the schedule, district assignments, partial submissions, daily history, forecast eligibility and the end of the reporting week.

### Start and sign in

~~~powershell
$env:EPIWATCH_DEMO_PORT = "5190"
.\scripts\run\start-integrated.ps1
~~~

Open [the Command Centre](http://127.0.0.1:5190). Keep PowerShell open and use the temporary password printed at startup. The default port without the environment variable is 5188. Ctrl+C stops the demo. Each launch starts fresh and loses previous submissions. The separate -Reporting switch opens a reporting-only exercise on 5191.

| Sign-in | Purpose |
| --- | --- |
| state_admin@demo.invalid | State dashboard, replay and planning |
| hospital_reporter@demo.invalid | Select one of 36 district hospitals and enter clinical totals |
| laboratory_reporter@demo.invalid | Select the matching lab and enter testing counts |
| district_officer@demo.invalid | Solapur investigation and review |
| analyst@demo.invalid | Read-only analytics |

District-scoped officer aliases range from district_officer.mh-d01@demo.invalid to district_officer.mh-d36@demo.invalid. Use the code shown for the facility. The statewide reporter accounts and shared password are local demo conveniences.

## Run the seven-day scenario

1. Start on 21 October 2024. Expect 86 reported cases, six candidate alerts, five clusters and 18.3% staffed bed use across the 35 districts with both bed counts.
2. Before advancing, select the same district and due date in each portal. For Solapur, try 145 fever visits, 46 suspected visits, 15 admissions, 9 discharges, 330 outpatient visits, 22 emergency visits, 8 dengue admissions and 2 referrals.
3. Use mixed tests with 36 ordered, 32 completed, 4 pending, 30 valid, 9 positive, 21 negative, 1 invalid and 1 inconclusive. Enter new fictional order and confirmation references each day. Expect 30% positivity.
4. As state admin, select **Next day** once. Check Pulse, Echo, Nexus, Horizon and Prism. Link an alert to an investigation in Bridge. Use Shield to compare staffing scenarios.
5. Repeat through 28 October. The counter runs from 0/7 to 7/7. Each day has 72 scheduled reports. Districts with no submissions use dated simulation inputs. A district with one submission has an incomplete channel. Clinical and lab submissions change fever, positivity and reporting features. Independent synthetic case totals and resources remain separate.

Street tiles and external information panels need connectivity. The map uses OpenStreetMap tiles and geoBoundaries district shapes. Use the layer selector to switch between approximate simulation pins and selected real provider locations. External information is separate from the historical simulation.

## Checks and troubleshooting

~~~powershell
npm.cmd run build --prefix frontend
npm.cmd test --prefix frontend
python scripts/run/check_mongo.py --backend backend --replay portal-tests
python scripts/run/check_mongo.py --backend backend --replay test
~~~

The last two commands need local MongoDB tools and use disposable databases. The live alert UI test requires EPIWATCH_ALERT_FIXTURE pointing to the generated live_alerts.json. Without it that single test skips. The standalone historical checks are described in [the benchmark notes](reports/validation/demo-week.md).

- If a kit file is missing, check the directory layout. The files belong under data/processed/sim_001_v2, data/raw/synthetic/shared_simulation_state/sim_001_v2 and ml/artifacts. Do not copy an extra parent directory.
- If the port is busy, choose another local port with EPIWATCH_DEMO_PORT and use the printed address. A restarted server issues a new password.
- For an unavailable number, check Data Trust. Missing observations can prevent a forecast. Partial totals show available coverage. Missing cases are never treated as zero.
- If a clean install cannot fetch dependencies, check access to npm and PyPI or use a trusted offline cache. The replay kit excludes dependencies.

## Technical references

[Backend setup](backend/DEPLOYMENT.md) · [API integration](backend/INTEGRATION.md) · [Reporting contract](backend/REPORTING_PORTAL_INTEGRATION.md) · [Dataset and training workflow](pipelines/generation/README.md) · [ML service](ml/README.md)

Keep generated data, trained models, local environments and secrets out of Git. Retain hidden outbreak labels only for offline evaluation.

## Where to put things

| Directory | Contents |
| --- | --- |
| `data/raw/real/` | Original real reference files, including IDSP PDFs and extracts. |
| `data/raw/synthetic/` | Generated outputs of the seven datasets and shared simulation state. |
| `data/interim/`, `data/processed/` | Cleaned data, joined tables, features, labels and splits. |
| `pipelines/generation/` | Each member's original generator scripts and dependencies. Preserve internal package layouts until integration. |
| `pipelines/` | Ingestion, preprocessing, integration, feature engineering, validation and as-of replay. |
| `schemas/`, `configs/` | Shared IDs, dataset/API contracts, calibration parameters and experiment configurations. |
| `ml/` | Pulse, Echo, Nexus, Horizon, Prism, Shield modules; training, inference and evaluation. Bridge also has a frontend page and backend services. |
| `backend/`, `frontend/` | Express API and React dashboard. |
| `database/` | MongoDB index migration. Backend models and the demo seed live in backend/app. |
| `tests/`, `reports/` | Tests, data quality and evaluation results. |
| `deployment/`, `.github/workflows/` | Deployment and CI configuration when implemented. |
| `docs/`, `demo/` | Project documentation and submission materials. |

## Dataset workflow

1. Retain original real data and source metadata. Put cleaned derivatives in `data/interim/real_cleaned/`.
2. Place generators into their numbered folders under `pipelines/generation/`; place outputs into matching folders under `data/raw/synthetic/`.
3. Integrate generators using common IDs and shared simulation state. Validate one small run before scaling.
4. Keep hidden outbreak ground truth separate from operational model features. Use chronological/as-of splits without leakage.
