param([string]$Checkout = "logs/integration-9f02ff7")
$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "../..")
$previous = $env:EPIWATCH_ALERT_FIXTURE
try {
    $frontend = (Resolve-Path "$Checkout/frontend").Path
    $fixture = Join-Path $PWD "data/processed/sim_001_v2/live_alerts.json"
    if (!(Test-Path "data/processed/sim_001_v2/replay_request.json")) {
        python -m pipelines.generation.replay --refresh
        if ($LASTEXITCODE) { throw "Replay generation failed" }
    }
    python -m pipelines.generation.service_check --backend $Checkout
    if ($LASTEXITCODE) { throw "Live backend client check failed" }
    $env:EPIWATCH_ALERT_FIXTURE = $fixture
    $test = "src/tests/epiwatch_replay_$PID.test.tsx"
    Copy-Item tests/integration/live_alerts.tsx "$frontend/$test" -ErrorAction Stop
    Push-Location $frontend
    try {
        node node_modules/vitest/vitest.mjs run $test
        if ($LASTEXITCODE) { throw "React replay failed" }
    } finally {
        Remove-Item -LiteralPath "$frontend/$test"
        Pop-Location
    }
} finally {
    $env:EPIWATCH_ALERT_FIXTURE = $previous
    Pop-Location
}
