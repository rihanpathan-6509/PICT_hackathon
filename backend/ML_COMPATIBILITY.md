# Express and AIML compatibility

Reviewed [AIML f008f37](https://github.com/rihanpathan-6509/PICT_hackathon/tree/f008f37077a1eb68cbb480517ae040e7a63243e2) separately from Backend. The reference is the implementation in `ml_service/app.py`, `ml/common/{core,inputs,outputs}.py`, `ml/inference/registry.py`, the model configuration, `requirements.txt` and `reports/validation/nexus_mock_response.json`.

## Observed contract

| Surface | Compatibility and handling |
| --- | --- |
| Authentication | The server sends exactly one X-Internal-Token from ML_TOKEN to the private ML_URL under /internal/v1. Python reads EPIWATCH_INTERNAL_TOKEN. Redirects and ambient HTTP proxies are disabled for this client. |
| GET health | Python returns ready and six entries each for engine_statuses and model_versions. Express reports ok only for complete readiness. Some usable engines yield partial. No usable engine, malformed metadata or an outage yields unavailable. Express /health returns 503 if MongoDB is unavailable. |
| POST infer | Explicit simulation or mock mode, both run IDs, UTC cutoff, feature_version, config_version, snapshot_version, 7 or 14 day horizon, observations, reporting, resources and adjacency. Express workers request 14 days. District-day keys must be unique per table. The contract allows up to 36 districts and 366 observed days. |
| Versions | This checkout checks district-day-v2 and foundation-v1. The worker freezes feature, configuration, graph and snapshot versions and hashes the sorted request before invocation. Python echoes feature_version and the run, mode and time. It does not echo config_version or snapshot_version. Version changes or changed inputs on lease recovery fail the job. |
| Outputs | Validate engine statuses, reasons, version presence, per-row model versions where supplied, scope, forecast dates, evidence timestamps and mock flags. Missing Pulse or Nexus IDs receive stable snapshot-specific IDs. Echo history preserves nullable ratios without manufacturing counts. |
| Persistence | The transaction stores Pulse alerts, Echo history, Nexus clusters, available forecasts and risks, engine metadata and quality flags, then moves the run pointer with a state and lease check. Unavailable output arrays must be empty. Missing risk stays null. No automatic response plan is approved or dispatched. |
| POST allocate and simulate | Python expects pinned IDs, action fields and an evidence array. Express translates pinned Horizon gaps into typed evidence and omits internal mode and transport fields. Both Python handlers accepted the tested shapes and returned 503 SHIELD_UNAVAILABLE. The public planning service checks Horizon and Shield availability first. |
| Errors | Private 401, 403, 409, 422 and known 503 codes become safe service errors. A matching MODELS_UNAVAILABLE detail retains all six engine reasons privately. Timeouts default to 15 seconds via ML_TIMEOUT_MS. Failed jobs leave the previous snapshot visible. Browser clients read jobs and data-quality, never internal traces. |

A mock run uses the existing deterministic JS demo. A simulation run always needs Python. The integration harness injects a test-only HTTP client for the owner's mock fixture. There is no browser or environment switch from failed simulation to local predictions.

## Reproduce the actual HTTP test

Use a separate AIML source checkout as described in [local deployment](DEPLOYMENT.md). Install Python 3.12, Git LFS, Node 24 and a disposable MongoDB replica set. Run `npm ci` in backend first. Start in the AIML checkout next to `PICT_hackathon`. The following uses the test replica set from the [backend README](README.md#run-and-test-without-containers-for-express).

```sh
git lfs pull --include="tests/fixtures/nexus_demo.geojson"
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
export TEST_MONGODB_URI='mongodb://127.0.0.1:27027/epiwatch_test?replicaSet=rs0&directConnection=true'
python ../PICT_hackathon/backend/tests/live_aiml.py
```

On Windows PowerShell replace the Python setup and run commands with the following after fetching the LFS fixture.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:TEST_MONGODB_URI = 'mongodb://127.0.0.1:27027/epiwatch_test?replicaSet=rs0&directConnection=true'
.\.venv\Scripts\python.exe ..\PICT_hackathon\backend\tests\live_aiml.py
```

The harness reuses the owner's Nexus IntegrationTests setup, temporary mock Pulse artifact and fictional graph. It starts authenticated Uvicorn on loopback, seeds a randomly named test database, compares the worker's four input tables with the upstream fixture, exercises Express replay, verifies persisted views and drops only that database. Use a trusted checkout. Python dependencies and the test setup can change with AIML revisions.

## Verified and pending

The live test at the reviewed revision passed with the 16 February 2023 fixture. Responses included two Pulse rows (smoke-v1), Echo history (echo-v1) and one Nexus cluster (nexus-v1). The previous September pin stayed readable. The upstream reference JSON also passed validation. Horizon, Prism and Shield reported unavailable. This test verifies integration with illustrative fixtures only.

The AIML owner still needs to confirm deployable model versions and checksums, supported Python and scikit-learn versions for those artifacts, the mounted ledger and graph, operational evidence units and eventual successful Shield responses. CPU, memory, latency and batch limits need testing at final scale. The service configuration is aligned with the reviewed source. Owner sign-off and a production deployment remain pending.

## Portal interface check

The live harness also starts an independent instance of the same private service with aggregate Echo enabled and no run_demo ledger or model artifacts. It signs in as both reporters, submits the portal examples, publishes the next reporting day and passes the resulting aggregate DTO through the authenticated HTTP client. Echo returned 2/3 completeness with the resource row missing. The full Postman workflow includes that row and yields 3/3. The separate HTTP test never replaces the portal's published metrics.
