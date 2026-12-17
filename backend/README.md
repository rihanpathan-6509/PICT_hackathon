# EpiWatch backend

This branch implements the v1 Express API with the approved Bridge and reporting portal extensions. It replaces the older FastAPI/PostgreSQL backend plan in the repository overview. Express owns browser access, authorization, workflow state and publication. Python is a private dependency for simulation runs.

The included data is fictional. The scores are illustrative and have no clinical or operational validity.

[Frontend integration and examples](INTEGRATION.md) · [Postman collection](postman/EpiWatch.postman_collection.json) · [Bridge workflow contract](BRIDGE_PROPOSALS.md)

[Recording rehearsal](REHEARSAL.md) · [Windows and Linux setup](DEPLOYMENT.md) · [Dataset mappings](DATASETS.md) · [Python compatibility](ML_COMPATIBILITY.md) · [Test results](VERIFICATION.md)

## Hospital and lab portals

Use the [reporting integration guide](REPORTING_PORTAL_INTEGRATION.md) for role-based pages, form fields, assigned schedules, NIL, revisions, account management, import validation and the [end-to-end demo](REPORTING_PORTAL_INTEGRATION.md#end-to-end-demonstration). CSV templates are available for [clinical](templates/hospital.csv), [diagnostic](templates/lab.csv) and [resource](templates/resources.csv) reports.

The new run_portal demo is separate from run_demo. Rerun the development seed with the original password to add it to an older Stage 3 database. Select run_portal and run folder 6 of the Postman collection. Clinical and diagnostic submissions enter the next reporting snapshot after a state admin advances the day. Reported metrics remain separate from model predictions.

## Run a local demo

Use Node.js 24 LTS and Docker Compose v2. From the repository root, run these commands in a POSIX shell.

```sh
cd backend
npm run init:demo
docker compose --env-file .env -f ../deployment/docker/compose.yaml up -d --build --wait
export DEMO_PASSWORD="$(sed -n 's/^DEMO_PASSWORD=//p' .env)"
docker compose --env-file .env -f ../deployment/docker/compose.yaml exec -T -e DEMO_PASSWORD backend node app/seed.js
curl -sS http://127.0.0.1:4000/health
```

The initializer creates a private local .env once and refuses to overwrite an existing file. If you already have an .env, fill the blank secret fields using independent random values. The seed runs once per database and never resets existing passwords. The demo uses one replica set member, a persistent volume, and no published MongoDB port. This setup is for a private development machine only. Allow enough free disk space for the images, database journal and MongoDB's index builds.

The five fictional sign-ins use the generated DEMO_PASSWORD. Keep it local.

| Email | Access |
| --- | --- |
| state_admin@demo.invalid | State views, replay, scenarios, investigations, allocation proposals, reviews and dispatch |
| district_officer@demo.invalid | DEMO-D01 views, scenarios and investigations, reassignment and district receipt |
| hospital_reporter@demo.invalid | DEMO-F01 clinical, resources and authorized in-house laboratory schedules |
| laboratory_reporter@demo.invalid | DEMO-L01 diagnostics and corrections |
| analyst@demo.invalid | Read-only views for both demo districts |

Check login and the Command Centre using the same shell. Keep the cookie jar private.

```sh
jar="$(mktemp)"
printf '{"email":"state_admin@demo.invalid","password":"%s"}' "$DEMO_PASSWORD" |
  curl -fsS -c "$jar" -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:4000/api/auth/login
curl -fsS -b "$jar" 'http://127.0.0.1:4000/api/overview?simulation_run_id=run_demo'
curl -fsS -b "$jar" http://127.0.0.1:4000/api/openapi.json > openapi.json
rm "$jar"
unset DEMO_PASSWORD
```

The first snapshot is inf_demo_001 on 2023-09-17, with 46 reported cases across two districts. The second district has a null risk score. The health response is partial while the private model service is disconnected. Stop with the command below. The volume persists.

```sh
docker compose --env-file .env -f ../deployment/docker/compose.yaml down
```

## Run and test without containers for Express

Use a development MongoDB 8 replica set. A standalone MongoDB server cannot commit the multi-collection transactions. In backend/, run npm run init:demo once and set MONGODB_URI in .env to your replica set connection string including the database name. Use a dedicated development database.

```sh
npm ci
npm run migrate
npm run seed
npm start
```

To run tests with a fresh disposable MongoDB instance, use a separate shell in backend/. This binds the database only to loopback. Wait for the replica set to report a writable primary.

```sh
npm ci
docker run --name epiwatch-test-mongo --rm -d -p 127.0.0.1:27027:27017 mongo:8.0 --replSet rs0 --bind_ip_all
until docker exec epiwatch-test-mongo mongosh --quiet --eval 'db.adminCommand({ping:1})' >/dev/null 2>&1; do sleep 1; done
docker exec epiwatch-test-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
until docker exec epiwatch-test-mongo mongosh --quiet --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)'; do sleep 1; done
TEST_MONGODB_URI='mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true' npm test
docker stop epiwatch-test-mongo
```

Tests use a random database name and drop only that database. For the isolated adapter checks, run npm test -- tests/adapters.test.js.

## Browser integration

- Proxy /api to port 4000 with the browser Origin preserved. Set APP_ORIGIN to the exact browser origin without a trailing slash. Use HTTPS in production. The development default is http://localhost:5173.
- POST /api/auth/login with email and password. Use credentials on all requests. Keep data.csrf_token in memory and send it as X-CSRF-Token on authenticated POSTs. GET /api/auth/me recovers it while access is valid. Access lasts 15 minutes. Refresh lasts seven days. POST /api/auth/refresh rotates both cookies and the CSRF value. POST /api/auth/logout revokes the session. Never store JWTs in browser storage.
- After browser login, use /api/docs/ for Swagger UI and /api/openapi.json for the generated OpenAPI 3.1 document. The GET and POST schemas come from the validators in app/validators/. Health is at /health.
- Select a run with GET /api/simulation-runs. Operational queries take simulation_run_id. Use the returned meta.inference_run_id on related requests to keep a view consistent while replay is advancing. Treat null as unknown. Inspect meta.status and quality_flags before displaying values.
- Give each command a unique Idempotency-Key such as a UUID. Reuse it only for a retry with the same body. Commands based on a snapshot include inference_run_id. The server checks role, region, facility and version independently.
- For replay submit run_demo, target_date 2023-09-18 or 2023-09-19, and the run's current expected_state_version (initially 1) to POST /api/replay/day. Poll GET /api/jobs/{job_id}. Refresh the run list on succeeded or partial. The worker claims jobs with a five-minute lease. Failed jobs leave the previous pointer intact. Event days are in India Standard Time and cutoffs are UTC.
- A scheduled demo submission uses facility DEMO-F01, report_id DEMO-F01_lab_2023-09-18, revision 1 and channel lab. Set both period dates to 2023-09-18. Browser receipt and acceptance times come from the server. Live submissions cannot retroactively change the historical demo.
- Use demo_district_officer for investigation assignment. Reviews use target_type investigation or allocation_plan, expected_version starting at 1, and a reason. The current investigation sequence is investigate then confirm, reject or request_information. A closed case can reopen. A note records a versioned review. Allocation decisions are approve or reject. No decision triggers delivery or retraining.

## Data and private service

Set ML_URL to the private service origin, ML_TOKEN to an independent server secret of at least 24 characters, and ML_TIMEOUT_MS to the desired timeout. Browser requests cannot choose this destination or the run mode. Express calls /internal/v1/health, /infer, /allocate and /simulate under the same /internal/v1 prefix with X-Internal-Token. Simulation mode fails explicitly if the private service is unavailable. Only mock runs use app/clients/mock.js.

Loaders must stage an immutable district master, facilities, a versioned graph, schedules, accepted event revisions, as-of daily aggregates and feature snapshots. Export only the 24 contract features, availability flags and allowed reporting/resource fields. The worker selects the exact cutoff and up to 365 prior days for district-day-v2. The original mock-v1 demo retains its 29-day window. Keep simulation truth, patient data and full event history outside the API database.

app/services/imports.js accepts a trusted local CSV, Parquet or GeoJSON partition, a Zod schema, adapter, canonical ID mapping, identity function and staging callback. It records checksums, duplicate counts and batch progress. Use a staging destination that can discard incomplete imports. Publish the returned manifest only after all batches succeed. Split partitions above 100,000 unique rows and GeoJSON above 32 MiB. Run `npm run stage:facilities -- tests/fixtures/facilities.csv tests/fixtures/facility-map.json` to validate the sample offline. See the [facility staging guide](INTEGRATION.md#stage-a-facility-master-offline) for mapping and export options.

## Integration status

The API has 42 operations including the optional pinned dashboard, seven reporting additions and the six [Bridge extensions](BRIDGE_PROPOSALS.md). Run the migration before accepting writes on an existing replica set. Express also creates indexes on startup. Finish old queued jobs before upgrading because Stage 3 expects pinned configuration and graph versions.

- Final source mappings, event deduplication across partitions, cutoff promotion and model artifact approval remain pending. The reporting demo publishes as-of aggregates. Operational promotion needs owner-approved schedules, episode linkage and feature snapshots.
- The live Python fixture covered Pulse, Echo and Nexus. Horizon, Prism and Shield still require owner-provided implementations and integration tests. The current allocation demo uses the earliest known staff gap for each district.
- The frontend build and production deployment are external. For production, provision a secured replica set, trusted proxy settings, HTTPS and managed secrets. Disable demo accounts. The local rate limiter and replay worker target a single instance.

## Package the backend

Run this from the repository root on Backend to produce a ZIP containing only tracked application files, the migration and Compose resources.

```sh
git archive --format=zip --prefix=EpiWatch/ -o ../EpiWatch-Backend-Stage3.zip HEAD -- backend database/migrations/indexes.mjs deployment/docker
```
