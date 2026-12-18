# Start the isolated 21-28 October 2024 simulation. Stop with Ctrl+C.
param([switch]$Reporting)
$ErrorActionPreference = "Stop"
Push-Location (Resolve-Path "$PSScriptRoot/../..")
try {
    $backend = "backend"
    if (!(Test-Path "$backend/app/server.js")) {
        $backend = "logs/integration-9f02ff7/backend"
    }
    if (!(Test-Path "$backend/node_modules/mongoose/package.json") -or
        !(Test-Path "$backend/../frontend/node_modules/vite/package.json")) {
        throw "Install the backend and frontend lockfile dependencies before starting the replay."
    }
    if (!$Reporting) {
        $required = @(
            "data/processed/sim_001_v2/features.parquet",
            "data/processed/sim_001_v2/district_daily",
            "data/processed/sim_001_v2/capacity.json",
            "data/processed/sim_001_v2/graph.json",
            "data/raw/synthetic/shared_simulation_state/sim_001_v2/registry.parquet",
            "data/raw/synthetic/shared_simulation_state/sim_001_v2/adjacency.parquet",
            "ml/artifacts/pulse/sim-ops-v3/model.joblib",
            "ml/artifacts/pulse/sim-ops-v3/metadata.json",
            "ml/artifacts/horizon/sim-ops-v2/model.joblib",
            "ml/artifacts/horizon/sim-ops-v2/metadata.json"
        )
        $missing = @($required | Where-Object { !(Test-Path -LiteralPath $_) })
        if ($missing.Count) {
            throw ("Missing replay kit files. See README.md for setup. " + ($missing -join ", "))
        }
    }
    if (!$Reporting -and !(Test-Path "data/processed/sim_001_v2/replay_request.json")) {
        python -m pipelines.generation.replay --refresh
        if ($LASTEXITCODE) { throw "Replay generation failed." }
    }
    Write-Host "Starting the local simulation. Each run uses a fresh temporary database and password."
    $mode = if ($Reporting) { "portal-serve" } else { "serve" }
    python scripts/run/check_mongo.py --backend $backend --replay $mode
    if ($LASTEXITCODE) { throw "EpiWatch stopped. Check the error above." }
} finally {
    Pop-Location
}
