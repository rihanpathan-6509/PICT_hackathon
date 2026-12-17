# Local Compose setup

Use Node 24, Git, Docker with Linux containers and Compose 2.20 or later. The default starts a single-member MongoDB replica set and Express. The optional overlays add private FastAPI and a static React build. Only loopback ports 4000 and optionally 5173 are published. This is local development infrastructure. Use a secured replica set, HTTPS and managed secrets before any shared deployment.

For a fresh isolated take, including a backend-mode React build without Python, see [Recording rehearsal](REHEARSAL.md).

## Linux

From the directory containing the Backend checkout named `PICT_hackathon`, run the following. If using the ZIP, substitute its extracted directory name. Run init:demo once on a fresh checkout.

```sh
cd PICT_hackathon/backend
npm run init:demo
docker compose --env-file .env -f ../deployment/docker/compose.yaml up -d --build --wait
export DEMO_PASSWORD="$(sed -n 's/^DEMO_PASSWORD=//p' .env)"
docker compose --env-file .env -f ../deployment/docker/compose.yaml exec -T -e DEMO_PASSWORD backend node app/seed.js
unset DEMO_PASSWORD
curl -fsS http://127.0.0.1:4000/health
```

## Windows PowerShell

Use Docker Desktop in Linux container mode. From the directory containing the checkout run the following.

```powershell
Set-Location PICT_hackathon\backend
npm.cmd run init:demo
docker compose --env-file .env -f ../deployment/docker/compose.yaml up -d --build --wait
$env:DEMO_PASSWORD = ((Get-Content .env | Where-Object { $_ -match '^DEMO_PASSWORD=' }) -replace '^DEMO_PASSWORD=', '')
docker compose --env-file .env -f ../deployment/docker/compose.yaml exec -T -e DEMO_PASSWORD backend node app/seed.js
Remove-Item Env:DEMO_PASSWORD
Invoke-RestMethod http://127.0.0.1:4000/health
```

The initializer creates secrets locally and refuses to overwrite .env. For an existing environment provide a random ML_TOKEN of at least 24 characters before adding Python. Use the [demo accounts](README.md#run-a-local-demo) and the DEMO_PASSWORD from your private file. The volume persists across restarts. A previous seed retains its original accounts. With Python disconnected the health response should show db ok, ml_service unavailable and status partial.

## Add private FastAPI

The backend package references the AIML owner's sources. Clone the separate checkout once. These commands start in `backend/`. Use a fresh checkout without local data or credentials. The reviewed commit is pinned for reproducibility. No merge is needed.

```sh
git clone --single-branch --branch AIML https://github.com/rihanpathan-6509/PICT_hackathon.git ../../PICT_aiml
git -C ../../PICT_aiml checkout --detach f008f37077a1eb68cbb480517ae040e7a63243e2
```

On Linux set the directories in the shell.

```sh
mkdir -p ../../epiwatch-models
export AIML_DIR="$(cd ../../PICT_aiml && pwd)"
export MODEL_DIR="$(cd ../../epiwatch-models && pwd)"
```

On Windows PowerShell set the same directories as follows.

```powershell
New-Item -ItemType Directory -Force ../../epiwatch-models | Out-Null
$env:AIML_DIR = (Resolve-Path ../../PICT_aiml).Path
$env:MODEL_DIR = (Resolve-Path ../../epiwatch-models).Path
```

From the same shell on either platform run the following.

```sh
docker compose --env-file .env -f ../deployment/docker/compose.yaml -f ../deployment/docker/compose.ml.yaml config --quiet
docker compose --env-file .env -f ../deployment/docker/compose.yaml -f ../deployment/docker/compose.ml.yaml up -d --build --wait
docker compose --env-file .env -f ../deployment/docker/compose.yaml -f ../deployment/docker/compose.ml.yaml ps
```

The backend resolves `http://ml:8000` on the inference network. The same private token goes to ML_TOKEN and EPIWATCH_INTERNAL_TOKEN. A successful authenticated health response with six statuses permits startup, including partial readiness. Check /health and the published snapshot's data-quality for model status. A mock seed stays on the JS demo even with Python enabled. Use the [HTTP test](ML_COMPATIBILITY.md) to exercise actual inference with the upstream fixture.

MODEL_DIR mounts read-only at /models. Only mount trusted, verified artifacts readable by UID 65534. An empty directory leaves optional artifacts absent. Supply EPIWATCH_PULSE_VERSION for an owner-provided /models/artifacts/pulse/<version> directory, EPIWATCH_ECHO_MANIFEST for a ledger manifest under /models and EPIWATCH_NEXUS_GRAPH for the compiled graph under /models. Set these in .env as container paths where applicable. The owner must provide matching versions, feature inputs and an approved simulation run. Never load untrusted serialized models. Python has no published port and cannot reach MongoDB through Compose.

## Add the future React build

When a compiled frontend with index.html exists, set `REACT_DIST` to its absolute directory. For example, use `export REACT_DIST="$(cd ../frontend/dist && pwd)"` on Linux or `$env:REACT_DIST = (Resolve-Path ../frontend/dist).Path` in PowerShell. Include the frontend overlay in the same command.

```sh
docker compose --env-file .env -f ../deployment/docker/compose.yaml -f ../deployment/docker/compose.ml.yaml -f ../deployment/docker/compose.frontend.yaml up -d --build --wait
```

Omit the ML overlay to run the frontend against the local demo alone. Open http://localhost:5173 with APP_ORIGIN set to that exact origin. Nginx forwards /api/ to Express. The static React build is external. To stop, use the same list of files and substitute `down` for `up -d --build --wait`. Keep the volume for later runs. See [verification](VERIFICATION.md) for actual runtime coverage.
