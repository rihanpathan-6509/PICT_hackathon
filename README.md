# EpiWatch — Predictive Public Health Intelligence & Response Platform

PICT Hackathon | HC-06 Public Health Outbreak Detection & Response Intelligence

Start with the [Windows setup, six-engine demo and five-role walkthrough](WALKTHROUGH.md) and [verification results](INTEGRATION_STATUS.md). This checkout includes React, Express, MongoDB integration and the FastAPI source. The local fixtures are fictional. Running the 36-district replay requires separately supplied models and data.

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

## GitHub

The intended repository is https://github.com/rihanpathan-6509/PICT_hackathon.
Extract this ZIP and copy the contents of its `PICT_hackathon/` folder into your local repository root (not into a second nested project folder). Keep existing work; merge rather than overwrite an existing README or .gitignore.

Empty folders contain `.gitkeep` so Git can track the structure. By default, dataset payloads under `data/`, model artifacts under `ml/artifacts/`, logs, credentials and generated caches are ignored. The folder markers are retained. Commit source code, contracts, configuration without secrets, and documentation. Track only intentionally selected, small, shareable datasets or samples by adding explicit exceptions to `.gitignore`. For large data use external storage or Git LFS, subject to data licensing and privacy requirements. Never commit secrets or identifiable patient information.

For backend deployment see [deployment notes](backend/DEPLOYMENT.md). The local test launchers use disposable databases and temporary accounts.
