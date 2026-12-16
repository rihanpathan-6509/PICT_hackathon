# EpiWatch — Predictive Public Health Intelligence & Response Platform

PICT Hackathon | HC-06 Public Health Outbreak Detection & Response Intelligence

This repository scaffold is for the Maharashtra dengue prototype. It contains only folders, empty `.gitkeep` markers, this guide and Git ignore rules. No datasets, source implementations, trained models or credentials are included.

## Where to put things

| Directory | Contents |
| --- | --- |
| `data/raw/real/` | Original real reference files, including IDSP PDFs and extracts. |
| `data/raw/synthetic/` | Generated outputs of the seven datasets and shared simulation state. |
| `data/interim/`, `data/processed/` | Cleaned data, joined tables, features, labels and splits. |
| `pipelines/generation/` | Each member's original generator scripts and dependencies. Preserve internal package layouts until integration. |
| `pipelines/` | Ingestion, preprocessing, integration, feature engineering, validation and as-of replay. |
| `schemas/`, `configs/` | Shared IDs, dataset/API contracts, calibration parameters and experiment configurations. |
| `ml/` | Pulse, Echo, Nexus, Horizon, Prism, Shield and Bridge modules; training, inference and evaluation. Bridge also has a frontend page and backend services. |
| `backend/`, `frontend/` | Planned FastAPI and React application. |
| `database/` | PostgreSQL/PostGIS SQL queries, seeds and database-level migrations. Keep application migrations coordinated with these. |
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

This is an organizational scaffold, not a runnable implementation. Dependencies and deployment configurations will be added when the respective modules are integrated.
