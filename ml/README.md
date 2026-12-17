# EpiWatch AI/ML | Stage 8 SHIELD

This package includes the shared foundation, the 24-feature pipeline, Echo, Pulse, Nexus, Horizon, PRISM and SHIELD. The private service loads a trusted artifact only when a version is configured. Training stays offline. Extract the ZIP into an empty folder. Run all commands from the directory containing requirements.txt.

## Setup and tests on Windows PowerShell

Use Python 3.12 for the target environment. Package ranges are provisional until integration. The ZIP contains the Nexus geography fixture. In a Git checkout, run `git lfs pull --include="tests/fixtures/nexus_demo.geojson"` before testing if that file contains pointer text.

```powershell
py -3.12 -m venv .venv
$python = ".\.venv\Scripts\python.exe"
& $python -m pip install -r requirements.txt
& $python -m pytest -q tests/unit
& $python -m unittest discover -s tests/unit -v
& $python -m ml_service.sample
```

Both runners use the same tests. The final command only prints a mock request. For actual local test results see `reports/validation/shield_tests.txt`.

## Stage 8 | SHIELD

Read [Response planning](../docs/architecture/shield.md) for formulas, input scope, resource limits, human review and the private API. Run the Stage 6 fixture, temporary training and batch inference commands first. Use the same PowerShell 7 session and the existing temporary directory.

```powershell
& $python -m ml.inference.shield --request "$work/request14.json" --plan tests/fixtures/shield_plan.json --interventions tests/fixtures/shield_interventions.csv | Set-Content -Encoding utf8 "$work/shield.json"
(Get-Content "$work/shield.json" -Raw | ConvertFrom-Json).comparison
& $python -m pytest -q tests/unit/test_shield.py
```

See [shield_demo.json](../reports/validation/shield_demo.json) for a fictional 14-day scenario and a separate constrained allocation. Both require human review. Edit `configs/models/shield.toml` to tune the policy and increment its version before restarting the private service.

## Stage 7 | PRISM

Read [PRISM scoring and review rules](../docs/architecture/prism.md) for the risk formula, independent reporting reliability, ranked priority floors, evidence fields, failure modes and evaluation. The default policy is `configs/models/prism.toml`. The weights, thresholds and environmental proxy are illustrative. No fitted PRISM model is required.

In a new PowerShell 7 session, run the setup and Stage 6 fixture, smoke training and batch inference blocks below first. Keep that session open for the following commands. They use the mock artifacts and pinned request in the temporary work directory. Use fresh filenames for the queue on repeat runs.

```powershell
$env:EPIWATCH_PRISM_POLICY = "configs/models/prism.toml"
& $python -m ml.inference.prism --request "$work/request14.json" --queue "$work/prism-queue.json" | Set-Content -Encoding utf8 "$work/prism-response.json"
Get-Content "$work/prism-queue.json" -Raw | ConvertFrom-Json | Format-Table review_rank,district_id,index,reliability,priority
& $python -m tests.fixtures.evaluation_only.prism_replay | Set-Content -Encoding utf8 "$work/prism-replay.json"
(Get-Content "$work/prism-replay.json" -Raw | ConvertFrom-Json).evaluation
```

For HTTP, use the Stage 6 FastAPI block below and inspect `$response.engine_statuses.prism` and `$response.prism`. Keep the private service behind Express. The samples in `reports/validation/prism_response.json`, `prism_queue.json` and `prism_replay.json` use two fictional districts. See `prism_tests.txt` for the test transcript. Archived earlier-stage outputs retain their original engine statuses.

## Stage 6 | Horizon

Use the bundled fictional fixture for smoke tests only. Run the following from the project root with PowerShell 7 after the setup above. In a Git checkout, if the Nexus fixture starts with a Git LFS pointer, first run `git lfs pull --include="tests/fixtures/nexus_demo.geojson"`. The ZIP already includes the verified fixture. The v1 interface accepts 7 or 14 daily leads. The [Horizon guide](../docs/architecture/horizon.md) covers inputs, formulas, training boundaries, availability and interpretation.

### Generate temporary data and fit only smoke models

```powershell
$work = Join-Path $env:TEMP ("horizon-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
$env:EPIWATCH_ALLOW_MOCK = "true"
$env:EPIWATCH_ARTIFACT_ROOT = Join-Path $work "artifacts"
$env:EPIWATCH_HORIZON_VERSION = "horizon-smoke-v1"
$env:EPIWATCH_HORIZON_CAPACITY = Join-Path $work "capacity.json"
$env:EPIWATCH_PULSE_VERSION = "smoke-v1"
$env:EPIWATCH_ECHO_MANIFEST = Join-Path $work "fixture/manifest.json"
$env:EPIWATCH_NEXUS_GRAPH = Join-Path $work "graph.json"
& $python -m tests.fixtures.horizon_smoke "$work/fixture"
& $python -m pipelines.feature_engineering.geography --geojson tests/fixtures/nexus_demo.geojson --source "Fictional test squares" --version fictional-v1 --output $env:EPIWATCH_NEXUS_GRAPH --adjacency "$work/edges.csv"
& $python -m pipelines.feature_engineering batch --manifest $env:EPIWATCH_ECHO_MANIFEST --start 2023-01-01 --end 2023-05-10 --output "$work/features.parquet"
& $python -m ml.training.pulse --features "$work/features.parquet" --normal-start 2023-01-01 --normal-end 2023-02-11 --version smoke-v1 --training-manifest-ref mock-normal
& $python -m ml.training.horizon --features "$work/features.parquet" --start 2023-01-01 --train-end 2023-03-06 --validation-end 2023-04-05 --version horizon-smoke-v1 --manifest-ref illustrative-130 --policy configs/models/horizon.toml
```

### Run batch, district and historical evaluation

```powershell
foreach ($h in @(7,14)) {
    & $python -m pipelines.feature_engineering snapshot --manifest $env:EPIWATCH_ECHO_MANIFEST --cutoff 2023-04-18T18:29:59.999999Z --inference-run-id "horizon_$h" --snapshot-version smoke-v1 --horizon-days $h | Set-Content -Encoding utf8 "$work/request$h.json"
    & $python -m ml.inference.horizon --request "$work/request$h.json" --evidence "$work/evidence$h.json" | Set-Content -Encoding utf8 "$work/forecast$h.json"
}
& $python -m ml.inference.horizon --request "$work/request14.json" --district DEMO-D01
& $python -m ml.evaluation.horizon --features "$work/features.parquet" --start 2023-04-06 --end 2023-05-10 --horizon 14
(Get-Content "$work/forecast7.json" -Raw | ConvertFrom-Json).horizon.case_forecasts[0].points
```

The district flag filters Horizon after all upstream context is computed. Keep the entire response private. The CLI refuses to overwrite evidence files. Use a fresh work directory on repeat runs.

### Request both forecasts through FastAPI

Use the same shell and the generated request. The service binds only to loopback. The ephemeral token is for the local test.

```powershell
$env:EPIWATCH_INTERNAL_TOKEN = & $python -c "import secrets; print(secrets.token_hex(32))"
$headers = @{"X-Internal-Token" = $env:EPIWATCH_INTERNAL_TOKEN}
$url = "http://127.0.0.1:8000/internal/v1"
$server = Start-Process -FilePath $python -ArgumentList "-m uvicorn ml_service.app:app --host 127.0.0.1 --port 8000" -WindowStyle Hidden -PassThru
try {
    for ($i = 0; $i -lt 60; $i++) {
        if ($server.HasExited) { throw "Service failed to start" }
        try { $health = Invoke-RestMethod "$url/health" -Headers $headers -ErrorAction Stop; break }
        catch { Start-Sleep -Seconds 1 }
    }
    $response = Invoke-RestMethod "$url/infer" -Method Post -Headers $headers -ContentType "application/json" -InFile "$work/request14.json"
    $response.engine_statuses.horizon
    $response.horizon.resource_forecasts[0].forecasts | Select-Object -First 9
} finally {
    if (!$server.HasExited) { Stop-Process -Id $server.Id }
}
```

Inspect each engine status after inference. Startup readiness only checks registration. For sample outputs see `reports/validation/horizon_7d.json`, `horizon_14d.json`, `horizon_evidence.json`, `horizon_capacity.json` and `horizon_backtest.json`. See `horizon_tests.txt` for the test transcript and limitations. Final Dataset 5 calibration, real-world validation and model publication are pending.

## Stage 5 | Nexus

Read `docs/architecture/nexus.md` for border rules, missing-data behaviour, scoring, cluster identities, frozen replay, map fields and evaluation. The following PowerShell 7 smoke test runs after setup. The geography is a fictional seven-square grid. The two-district fixture already has the matching induced edge. For new data use the compiler's CSV with the matching district roster and manifest graph version. Keep graph files outside the source data directories.

```powershell
$work = Join-Path $env:TEMP ("nexus-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
$env:EPIWATCH_ALLOW_MOCK = "true"
$env:EPIWATCH_ARTIFACT_ROOT = Join-Path $work "artifacts"
$env:EPIWATCH_PULSE_VERSION = "smoke-v1"
$env:EPIWATCH_NEXUS_GRAPH = Join-Path $work "graph.json"
$env:EPIWATCH_ECHO_MANIFEST = Join-Path $work "demo/manifest.json"
& $python -m pipelines.feature_engineering.geography --geojson tests/fixtures/nexus_demo.geojson --source "Fictional test squares" --version fictional-v1 --output $env:EPIWATCH_NEXUS_GRAPH --adjacency "$work/edges.csv"
& $python -m tests.fixtures.nexus_smoke "$work/demo"
& $python -m pipelines.feature_engineering batch --manifest $env:EPIWATCH_ECHO_MANIFEST --start 2023-01-01 --end 2023-02-11 --output "$work/normal.parquet"
& $python -m ml.training.pulse --features "$work/normal.parquet" --normal-start 2023-01-01 --normal-end 2023-02-11 --version smoke-v1 --training-manifest-ref mock-normal
& $python -m pipelines.feature_engineering snapshot --manifest $env:EPIWATCH_ECHO_MANIFEST --cutoff 2023-02-16T18:29:59Z --inference-run-id inf_5 --snapshot-version mock-v1 | Set-Content -Encoding utf8 "$work/request.json"
& $python -m ml.inference.nexus --request "$work/request.json" --map "$work/cluster.geojson" | Set-Content -Encoding utf8 "$work/result.json"
& $python -m tests.fixtures.evaluation_only.nexus_replay
(Get-Content "$work/result.json" -Raw | ConvertFrom-Json).nexus
```

Nexus is rule-based. Only the temporary Pulse smoke model is fitted. The example uses a fresh directory because the compiler and map exporter protect existing files. The same environment and request work with the Stage 3 server launch block below. Keep a fresh shell for earlier examples. One environment with all requirements is simplest. If the offline compiler uses a separate interpreter, set `EPIWATCH_GEO_PYTHON` to its full path for the geography tests and use that interpreter for the geography command.

See `reports/validation/nexus_watch.geojson`, `nexus_cluster.geojson` and `nexus_gap.geojson` for 15–17 February 2023. The middle snapshot also has a v1 response in `nexus_mock_response.json`. The illustrative nine-day comparison is in `nexus_comparison.json`. No real boundaries or fitted model are bundled.

## Stage 4 | Echo and Pulse

See `docs/architecture/echo.md` for exact formulas, field masks, history, thresholds, lifecycle, evaluation and API limits. Use PowerShell 7 after setup. The example writes only to a fresh temporary directory. Echo is rule-based. This short fit creates a temporary Pulse artifact for the integration test.

```powershell
$work = Join-Path $env:TEMP ("echo-" + [guid]::NewGuid())
$fixture = Join-Path $work "fixture"
$env:EPIWATCH_ECHO_MANIFEST = Join-Path $fixture "manifest.json"
$env:EPIWATCH_ARTIFACT_ROOT = Join-Path $work "artifacts"
$env:EPIWATCH_PULSE_VERSION = "smoke-v1"
$env:EPIWATCH_ALLOW_MOCK = "true"
& $python -m tests.fixtures.echo_smoke $fixture
& $python -m pipelines.feature_engineering batch --manifest $env:EPIWATCH_ECHO_MANIFEST --start 2023-01-01 --end 2023-02-11 --output "$work/normal.parquet"
& $python -m ml.training.pulse --features "$work/normal.parquet" --normal-start 2023-01-01 --normal-end 2023-02-11 --version smoke-v1 --training-manifest-ref mock-normal
& $python -m pipelines.feature_engineering snapshot --manifest $env:EPIWATCH_ECHO_MANIFEST --cutoff 2023-02-15T18:29:59Z --inference-run-id inf_echo_demo --snapshot-version mock-v1 | Set-Content -Encoding utf8 "$work/request.json"
& $python -m ml.inference.echo --request "$work/request.json" | Set-Content -Encoding utf8 "$work/details.json"
& $python -m ml.inference.pulse --request "$work/request.json" | Set-Content -Encoding utf8 "$work/result.json"
& $python -m ml.evaluation.echo
(Get-Content "$work/result.json" -Raw | ConvertFrom-Json).echo | Select-Object district_id, completeness, timeliness, blind_spot
```

To run the real HTTP check, go directly to the server launch block under Stage 3 with this request and these variables. Use a fresh shell for unrelated runs. The server reads its optional ledger at startup. Leave EPIWATCH_ECHO_MANIFEST unset for aggregate-only requests. Echo alone works with no model artifact. Add `--history` to the Echo CLI for per-day reporting diagnostics. Only trusted operators should have access to the detailed ledger.

The v1 endpoint remains `POST /internal/v1/infer` with `X-Internal-Token`. See `reports/validation/echo_normal.json` for both engines operating normally, `echo_disruption.json` for a mixed-quality day, `echo_details.json` for local evidence and facility metrics, `echo_stress.json` for the reporting scenarios and `echo_mock_checks.json` for the evaluation-only comparison. The old Pulse samples reflect the previous stage.

## Stage 3 • Pulse smoke test

Read `docs/architecture/pulse.md` for feature selection, formulas, thresholds, lifecycle rules and evaluation. The feature contract remains district-day-v2. The examples use a temporary directory, two fictional districts, 42 mock normal days per district and a separate replay period. They never write to the project data folders. Run these commands in PowerShell 7 from the directory containing requirements.txt, after setup above.

```powershell
$work = Join-Path $env:TEMP ("pulse-" + [guid]::NewGuid())
$fixture = Join-Path $work "fixture"
$manifest = Join-Path $fixture "manifest.json"
$env:EPIWATCH_ARTIFACT_ROOT = Join-Path $work "artifacts"
$env:EPIWATCH_PULSE_VERSION = "smoke-v1"
$env:EPIWATCH_ALLOW_MOCK = "true"

& $python tests/fixtures/pulse_smoke.py $fixture
& $python -m pipelines.feature_engineering batch --manifest $manifest --start 2023-01-01 --end 2023-02-11 --output "$work/normal.parquet"
& $python -m ml.training.pulse --features "$work/normal.parquet" --normal-start 2023-01-01 --normal-end 2023-02-11 --version smoke-v1 --training-manifest-ref mock-normal-v1
& $python -m pipelines.feature_engineering snapshot --manifest $manifest --cutoff 2023-02-15T18:29:59Z --inference-run-id inf_smoke_spike --snapshot-version smoke-v1 | Set-Content -Encoding utf8 "$work/request.json"
& $python -m ml.inference.pulse --request "$work/request.json" | Set-Content -Encoding utf8 "$work/result.json"
(Get-Content "$work/result.json" -Raw | ConvertFrom-Json).pulse | Select-Object district_id, date, anomaly_score, level, candidate
```

The spike should open a suspected candidate for DEMO-D01. DEMO-D02 should remain quiet. See `reports/validation/pulse_mock_response.json` and `reports/validation/pulse_mock_replays.json` for actual sample output. These are fictional smoke checks. The score is an index with no probability interpretation. No model binary is distributed.

To exercise the real internal route, keep those environment variables in the same session. The service loads the version once at startup. A new artifact requires a new version and a service restart. Missing or incompatible artifacts give explicit unavailable status. Health remains globally unready while other engines are absent.

```powershell
$env:EPIWATCH_INTERNAL_TOKEN = & $python -c "import secrets; print(secrets.token_hex(32))"
$server = Start-Process -FilePath $python -ArgumentList "-m uvicorn ml_service.app:app --host 127.0.0.1 --port 8000" -WindowStyle Hidden -PassThru
try {
    $url = "http://127.0.0.1:8000/internal/v1"
    $headers = @{"X-Internal-Token" = $env:EPIWATCH_INTERNAL_TOKEN}
    for ($i = 0; $i -lt 30; $i++) {
        try { $health = Invoke-RestMethod "$url/health" -Headers $headers -TimeoutSec 2; break }
        catch { if ($server.HasExited -or $i -eq 29) { throw }; Start-Sleep -Seconds 1 }
    }
    $health.model_versions
    $result = Invoke-RestMethod "$url/infer" -Method Post -Headers $headers -ContentType "application/json" -InFile "$work/request.json"
    $result.engine_statuses.pulse
    $result.pulse | Select-Object district_id, anomaly_score, level, candidate
} finally {
    if (!$server.HasExited) { Stop-Process -Id $server.Id }
    Remove-Item Env:EPIWATCH_ECHO_MANIFEST,Env:EPIWATCH_PULSE_VERSION,Env:EPIWATCH_ARTIFACT_ROOT,Env:EPIWATCH_ALLOW_MOCK,Env:EPIWATCH_INTERNAL_TOKEN -ErrorAction SilentlyContinue
}
```

Run tests in a fresh shell with no active artifact selected. Configuration is in `configs/models/pulse.toml`. The training CLI accepts `--config` to pin another policy. The smoke window is deliberately small. Before any final training, select representative normal periods, review data quality and reserve independent validation and test periods.

## Stage 2 commands

Read `docs/data_dictionary/stage2_features.md` for the 24 formulas, units, cutoff rules and optional imputation. The sample and validation files are in `reports/validation/`. The existing two-district fixture is copied to a temporary directory and extended with just enough history for every formula. These commands use the virtual environment above.

```powershell
$work = Join-Path $env:TEMP ("epiwatch-" + [guid]::NewGuid())
$fixture = Join-Path $work "fixture"
& $python tests/fixtures/feature_history.py $fixture
$manifest = Join-Path $fixture "manifest.json"
& $python -m pipelines.feature_engineering batch --manifest $manifest --start 2023-09-16 --end 2023-09-18 --output "$work/sample.parquet" --csv "$work/sample.csv"
& $python -m pipelines.feature_engineering snapshot --manifest $manifest --cutoff 2023-09-17T18:29:59Z --inference-run-id inf_demo_001 --snapshot-version mock-v2
```

The batch command creates a new Parquet file, validates its schema and sorted keys, counts nulls, and optionally writes a CSV. Use fresh output paths. Repeat `--manifest` once for each distinct simulation run. Add `--audit` to check duplicate keys with DuckDB and compare a Polars lazy null profile with the PyArrow scan. The snapshot command emits a validated private inference request only. There is no model call.

For incremental processing, run this Python example from the repository root. The release queue advances only through the supplied cutoff. Reuse one instance per run in nondecreasing cutoff order. Open a new instance for an earlier replay or a refreshed manifest. The queue reads a fixed set of releases at startup and does not poll files.

```python
from pathlib import Path
from pipelines.feature_engineering.district_day import FeaturePipeline

pipe = FeaturePipeline(Path("tests/fixtures/foundation/manifest.json"))
for i, stamp in enumerate(["2023-09-17T18:29:59Z", "2023-09-18T10:00:00Z"]):
    snapshot = pipe.snapshot(stamp, f"inf_demo_{i}")
    current = pipe.origin_rows(snapshot)
    request = pipe.request(snapshot, f"mock_{i}", history_days=29)
    print(snapshot.origin, current[0].features.case_count_input, current[0].features.cases_lag_1)
```

For custom intraday training cutoffs use `batch_rows([manifest_path], utc_cutoffs)` in `pipelines.feature_engineering.batch`. Pass strictly increasing UTC times. Use only `FEATURE_ORDER` as the predictive matrix. Keep run identifiers, version information, flags and dates alongside it for audit. The operational default is no imputation.

## Foundation HTTP check without a model

Run this check in a fresh session without EPIWATCH_PULSE_VERSION.

In PowerShell 7, run the following in the same session. The random token stays in the session. Keep it private. For persistent local configuration, copy `.env.example` to a new untracked `.env`, set a random token, and add `--env-file .env` to Uvicorn. Never use the browser to call Python.

```powershell
$env:EPIWATCH_INTERNAL_TOKEN = & $python -c "import secrets; print(secrets.token_hex(32))"
$env:EPIWATCH_ALLOW_MOCK = "true"
$server = Start-Process -FilePath $python -ArgumentList "-m uvicorn ml_service.app:app --host 127.0.0.1 --port 8000" -WindowStyle Hidden -PassThru
try {
    $headers = @{"X-Internal-Token" = $env:EPIWATCH_INTERNAL_TOKEN}
    $url = "http://127.0.0.1:8000/internal/v1"
    Start-Sleep -Seconds 4
    Invoke-RestMethod "$url/health" -Headers $headers
    $body = (& $python -m ml_service.sample) -join "`n"
    Invoke-RestMethod "$url/infer" -Method Post -ContentType "application/json" -Headers $headers -Body $body -SkipHttpErrorCheck -StatusCodeVariable status
    $status
} finally {
    if (!$server.HasExited) { Stop-Process -Id $server.Id }
}
```

Expect HTTP 200 with `ready=false` and Echo available. Without an artifact, Pulse stays unavailable. A valid reporting request can still return HTTP 200 with Echo results. The service returns 503 when no engine can provide a result. Shield commands require a pinned Horizon and PRISM result. Mock inputs require explicit opt-in.

## Integration points

- `ml/common/inputs.py` and `outputs.py` define the v1 schemas. The four private routes are in `ml_service/app.py`. Express owns public envelopes, authorization, Mongo writes, snapshot publication and Bridge. Preserve the exact request alongside the inference ID for snapshot and config versions. They are in the request only under v1. The service trusts Express to supply already cutoff-safe observations. The API has no source timestamps inside individual feature rows, so it cannot independently reconstruct their provenance.
- `configs/models/foundation.toml` sets the fixed feature/config versions, seed and artifact directory relative to the repository root. See `.env.example` for overrides. Call `seed_everything(settings.seed)` once per offline job and set estimator seeds explicitly.
- Use `pipelines.feature_engineering.district_day.build_request` as shown in `ml_service/sample.py`. Copy the fixture manifest to a dedicated source directory and set relative CSV or Parquet paths. Each table accepts a source-to-canonical `columns` mapping. CSV blanks or null represent unknowns. Use JSON numeric and boolean literals, string IDs, YYYY-MM-DD event dates and UTC timestamps with Z or +00:00. Extra columns, duplicate keys and invalid references fail validation. The manifest pins one run, mode, source and graph version. Reference masters must be valid as of that run. No real district IDs or borders are inferred from examples.
- Source adapters expect reconciled district aggregates. Set `available_at` to when the aggregate actually became observable, including acceptance and all upstream delays. Never supply final totals with earlier event timestamps. The report ledger counts each eligible due report once and uses the latest accepted revision for timeliness. NIL remains explicit. Payload validation, episode deduplication and facility-to-district reconciliation belong upstream. The evaluation-only labels are outside the manifest directory. Keep them off the service host.
- The request accepts up to 36 districts and a bounded 366-local-day window within 2016–2025. The exact 24-field order is `FEATURE_ORDER`. Lags use calendar offsets. Means and population standard deviation require all prior 7, 14 or 28 values as applicable. The recent z-score is null for zero variance. Annual sine/cosine start on January 1 and use the actual year length. Rates use cases per 100,000 and observed adjacent districts only. Positivity is null without a valid denominator. Unknowns remain null. The new district-day-v2 feature version pins the growth formula and complete-history rules. Align Express with this version before inference. The API contract version remains v1. Confirm these numerical choices before training. Change feature version if definitions change.
- `ArtifactStore.save` is for offline trusted jobs only. Save an immutable engine/version with feature version and training manifest reference. `Registry.register_artifact` loads and checks the saved joblib model once at startup and takes a factory that returns an inference callable. Only load from trusted, access-controlled storage. Checksums cannot authenticate a malicious publisher. Rule-based engines use `Registry.register`. Inject the assembled registry into `create_app`. The registry runs Echo, Pulse, Nexus, Horizon, PRISM and then SHIELD. Partial inputs require explicit opt-in. Bridge stays in Express.

## Pending integration

Confirm final source mappings, accepted-report timestamps, authoritative adjacency, model artifacts and thresholds with the team. The adapter reads Parquet in batches and indexes selected release queues and the report ledger in memory for one run at a time. Preselect bounded source partitions for large ledgers, retaining warm-up data and revisions. The contract leaves some private details open. Verify simulation identifiers, evidence, resource labels and numeric assumptions with the running Express service before deployment. Final data, trained models, full MERN smoke tests, deployment and predictive performance evaluation are outside this stage.
