# Reporting portal verification

| Executed | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Backend baseline at 52500bf | 45 | 0 | 0 |
| Updated Vitest suite across five files | 59 | 0 | 0 |
| Newman fresh seed, 80 requests including polling, assertions counted below | 236 | 0 | 0 |
| Newman repeat on the same database, 79 requests | 234 | 0 | 0 |
| Live Python HTTP harness, including portal Echo checks | 1 | 0 | 0 |

The automated suite used Node 24 and a disposable MongoDB 8 replica set. All 41 OpenAPI operations have collection coverage. The 14 new tests cover the five roles, assigned profiles, deadline states, invalid counts, CSV templates, rejection history, atomic rollback, conflicting corrections, stale and expired previews, occupancy warnings, NIL versus partial reports, duplicate identifiers, scoped account changes, safe CSV export, as-of aggregates and a human-led investigation.

An initial collection run exposed missing location metadata on the seeded lab. After the fix, a fresh seed passed the collection. The number of polling requests varies by worker timing. The fresh run passed 236 assertions and the repeat passed 234. The live FastAPI harness exercised the existing Pulse, Echo and Nexus fixture and also checked the portal aggregate payload with the actual Echo service. See [reproduction steps](ML_COMPATIBILITY.md#reproduce-the-actual-http-test).

The [portal demo](REPORTING_PORTAL_INTEGRATION.md#end-to-end-demonstration) uses fictional data. Real identifier issuance and episode linkage, full feature preparation, production model outputs, frontend rendering, the complete Docker stack and live data deployment remain unverified. No production service or frontend was deployed.

## Previous Stage 3 verification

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
