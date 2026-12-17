# Backend rehearsal results

Checked on 17 December 2026 against [Backend 60271e9](https://github.com/rihanpathan-6509/PICT_hackathon/tree/60271e9839dafaddf1f44103015b8ec00dac06a5/backend) and [Frontend-Updated 8a3d808](https://github.com/rihanpathan-6509/PICT_hackathon/tree/8a3d80866e7ad62b103747793053f5b941839b9b/frontend). Both tips matched the reviewed baselines at the start. The React reference was built separately. See [recording instructions](REHEARSAL.md) and [API examples](INTEGRATION.md#optional-dashboard-read).

## Automated results

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Baseline Vitest | 59 | 0 | 0 |
| Final Vitest, five files | 71 | 0 | 0 |
| Full Newman collection, 96 items and 99 HTTP requests including polls, assertions | 294 | 0 | 0 |
| Folder 6 on another fresh database, 38 items and 40 requests, assertions | 114 | 0 | 0 |

Node 24.22.3, npm 11.19.1, Vitest 5.1.2, MongoDB 8.0.40 single-member replica set, Newman 6.2.1. All 42 authenticated-spec operations are represented in Postman. The initial environment failure preceded the successful runs. Docker exhausted disk space, MongoDB refused index creation and Newman recorded 96 connection failures and 193 failed assertions against the absent API. A fresh loopback replica set on temporary memory storage resolved it. A second pair of fresh runs reproduced the passing counts. Poll counts can vary.

The server accepted the 18 September clinical report, left resources unwritten at preview and persisted the occupancy warning on confirmation. The diagnostic receipt showed 30% positivity. After the worker published the reporting-only snapshot, the officer saw all three reports on time, 145 fever visits, 9 positive tests among 30 valid tests and 95 occupied beds against 90 staffed. Confirmed cases, blind-spot classification and risk stayed null. The original surveillance snapshot was unchanged. Restarting the same label and seeding again preserved three receipts, version 2 and the human review without an alert. A busy port was rejected before provisioning.

Tests cover expired credentials, rotation, CSRF, Origin, limits, role restrictions, reassignment and revocation, CSV boundaries and rollback, pinned reads, pending replay, independent timeliness, unavailable planning, concurrent revisions and two-page facility and dashboard reads. The 203-site check returned 200 then 3, without duplication. Reporters retained assigned scope. Simulation and allocation success used existing mock fixtures. No live ML calls or production data were required.

## Browser and Docker

Chromium 156 with Vite 7.3.8 in backend mode and with the static nginx build both exercised the five logins, sign-out and account switching. Admin login loaded the two-district dashboard, showed the Mock label and advanced run_portal from 17 to 18 September. Deep-link reloads at /bridge preserved the correct scope. Cookies were HttpOnly and SameSite=Lax. Rejecting missing CSRF and a wrong Origin, removing the access cookie and refreshing with in-memory CSRF were also checked through nginx.

The base and frontend Compose files validated together on Docker 29.9.2 and Compose 2.40.3. The stock Mongo image could not create its writable layer on this disk. The live test used a temporary override mounting the local Node and Mongo binaries, libraries and application read-only, with a Node replica-set probe. The frontend image, nginx configuration, named Mongo volume and loopback forwarding ran under Compose. The backend image built separately using a temporary build-time proxy CA. The unmodified full image stack remains unverified.

A proxy inherited by BusyBox wget caused an initial 403 even though nginx served the SPA. The local-only probe now uses `-Y off`. All three services became healthy. The session survived an API restart. The replay pointer survived restarting MongoDB and reseeding. Stopping MongoDB returned HTTP 503 with database unavailable. On recovery, health returned 200 partial, database OK and ML unavailable. The stack was stopped with its volume preserved.

**Frontend handoff.** The reviewed UI still sends both reporter roles to overview, which returns 403. They see Reload and Sign out. It also shows analysts the Shield and Bridge links and requests investigations, which returns 403 with no case data. Route reporters to schedules and history, gate investigation queries and menus by role, and adopt the optional dashboard before statewide use. Reporter forms, CSV controls and account screens were verified through the API only. Demo districts A and B have no map mapping. No frontend edits or public deployment were made.

## Local request measurements

One timed sample per row and strategy. Supertest exercised real Express middleware, cookies, validation, rate limiting and MongoDB. Times are elapsed milliseconds and bytes are uncompressed UTF-8 response bodies. Login was outside timings but counted by the limiter. Initial and repeat ran back-to-back. Replay used an independent limiter window, one enqueue, a direct worker tick, one job read, pointer verification and a reload. Browser rendering, polling delays and network transport to a remote server are excluded.

| Districts | Action | Existing requests | Bytes | ms | HTTP 429 | Bulk requests | Bytes | ms | Errors |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | Initial | 17 | 14,202 | 262 | 0 | 6 | 10,658 | 52 | 0 |
| 2 | Repeat | 17 | 14,202 | 141 | 0 | 6 | 10,658 | 48 | 0 |
| 2 | Replay and load | 20 | 16,110 | 299 | 0 | 9 | 12,258 | 123 | 0 |
| 36 | Initial | 221 | 126,179 | 1,023 | 0 | 6 | 34,716 | 39 | 0 |
| 36 | Repeat | 221 | 94,116 | 617 | 143 | 6 | 34,716 | 37 | 0 |
| 36 | Replay and load | 224 | 133,799 | 1,113 | 0 | 9 | 36,316 | 86 | 0 |

The 36-district load fixture adds 34 names from the reference UI geography and 201 fictional sites to district A. Extra districts have no invented observations or model results. This measures request overhead with sparse evidence. The existing sequence fetches only the first 200 sites per district. The bulk sequence defers facility detail until selection. The failed repeat includes fast error bodies. No other HTTP errors occurred. The UI still uses the original sequence. These samples cannot predict production latency.

Before the change the 200-site query examined 202 keys and documents via facility_id. The district_id plus facility_id index reduced both to 200 without a blocking sort. The two-site query fell from four documents to two. The surveillance plan used the existing run, district, date and cutoff index with two keys, one document and no blocking sort. Overview now projects the needed geography and surveillance fields. History excludes private feature vectors. The existing migration and startup routine create the new index without dropping older indexes.

## Historical reporting portal verification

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

## Historical Stage 3 limitations

- The expanded container stack was configuration-checked only. Image builds, service startup together, Windows execution, the future React build and a hosted deployment are unverified.
- The real HTTP test used the AIML owner's temporary two-district smoke setup. Production artifacts, operational model accuracy, full-scale latency, final datasets and successful Horizon, Prism and Shield outputs were unavailable.
- Staging checks are local and partition-scoped. Final mapping approval and promotion into operational snapshots remain with the data integration team. Confirm model mounts and deployment versions with the AIML owner.
