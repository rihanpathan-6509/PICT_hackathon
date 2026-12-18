# Start the isolated 21-28 October 2024 simulation. Stop with Ctrl+C.
param([switch]$Reporting, [switch]$Fixture)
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
    if ($Reporting -and $Fixture) { throw "Choose either -Reporting or -Fixture." }
    Write-Host "Starting the local simulation. Each run uses a fresh temporary database and password."
    $mode = if ($Reporting) { "portal-serve" } elseif ($Fixture) { "fixture-serve" } else { "serve" }
    python scripts/run/check_mongo.py --backend $backend --replay $mode
    if ($LASTEXITCODE) { throw "EpiWatch stopped. Check the error above." }
} finally {
    Pop-Location
}
