# Stage 3 verification

The baseline was Backend commit `432b7ae`. The private API comparison used the separate AIML revision `f008f37`. Tests used fictional fixtures only.

| Executed check | Result |
| --- | --- |
| Original backend suite before changes | 26 passed |
| Final Vitest suite on Node 24.22.3 and MongoDB 8.0.40, single-member replica set | 45 passed across four files, 0 failures, 0 skipped |
| OpenAPI and frontend contracts | All 34 operations covered by Postman. All nine saved dashboard examples validated against the public request and response schemas. |
| Newman against the running Express API and seeded database | Two consecutive runs. Each made 57 requests including polling, with 175 assertions and zero failures. |
| Private FastAPI over real HTTP, Python 3.12 | Passed authentication, incorrect token, config mismatch, partial readiness, reference JSON, both Shield 503 responses, Express replay, published MongoDB reads and previous snapshot access. |
| Compose 2.40.3 configuration | Base, ML overlay, frontend overlay and both overlays rendered. Health checks, private networks, loopback bindings and matching internal tokens checked. |

The suite covers stale and competing edits, concurrent approvals, role and district restrictions, approval before dispatch, duplicate retries, receipt limits, scoped audit pages, snapshot rollback, changed replay inputs, service timeout and malformed responses. File tests cover CSV, Parquet and GeoJSON, all adapter families, duplicate handling, provenance, validation and missing values.

Reproduce using the [replica set instructions](README.md#run-and-test-without-containers-for-express), [Postman guide](INTEGRATION.md#run-the-postman-collection), [live Python harness](ML_COMPATIBILITY.md#reproduce-the-actual-http-test) and [Compose commands](DEPLOYMENT.md). The live Python check runs separately from Vitest.

## Remaining verification

- The expanded container stack was configuration-checked only. Image builds, service startup together, Windows execution, the future React build and a hosted deployment are unverified.
- The real HTTP test used the AIML owner's temporary two-district smoke setup. Production artifacts, operational model accuracy, full-scale latency, final datasets and successful Horizon, Prism and Shield outputs were unavailable.
- Staging checks are local and partition-scoped. Final mapping approval and promotion into operational snapshots remain with the data integration team. Confirm model mounts and deployment versions with the AIML owner.
