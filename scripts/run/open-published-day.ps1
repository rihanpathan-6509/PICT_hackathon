# Browse an already running Windows demo without stopping its temporary database.
param(
    [Parameter(Mandatory)][datetime]$Date,
    [ValidateRange(1,65535)][int]$Port = 5190
)
$ErrorActionPreference = "Stop"
$day = $Date.ToString("yyyy-MM-dd")
$servers = @(Get-CimInstance Win32_Process -Filter "Name='mongod.exe'" |
    Where-Object { $_.CommandLine -match 'epiwatch-db-' -and $_.CommandLine -match '--replSet\s+demo[0-9a-f]+' })
if ($servers.Count -ne 1 -or $servers[0].CommandLine -notmatch '--port\s+(\d+)') {
    throw "Expected one running local EpiWatch demo database. Keep the original demo terminal open."
}
$mongoPort = $Matches[1]
# The launcher publishes each day at 23:59:59 IST. Only return its snapshot ID.
$query = @'
const row = db.inference_runs.findOne({
    simulation_run_id: "sim_001", data_mode: "simulation",
    as_of_timestamp: new Date("DAYT18:29:59Z"), status: { $in: ["partial","succeeded"] }
}, { inference_run_id: 1 });
if (row) print(row.inference_run_id);
'@
$uri = "mongodb://127.0.0.1:${mongoPort}/epiwatch_test?directConnection=true"
$pin = & mongosh $uri --quiet --norc --eval ($query.Replace("DAY", $day))
if ($LASTEXITCODE -ne 0 -or !$pin -or ([string]$pin).Trim() -notmatch '^[a-zA-Z0-9_.:-]+$') {
    throw "Could not find a published snapshot for $day in the running sim_001 demo."
}
$address = "http://127.0.0.1:${Port}/pulse#run=sim_001&snapshot=" + ([string]$pin).Trim()
Write-Host "Open in your signed-in demo browser: $address"
Start-Process $address
