# EpiWatch local recording rehearsal

Use the fictional **Mock** run only. Node 24, npm and a private single-member MongoDB 8 replica set are enough. No Python, training artifacts or dataset downloads are needed. Run commands from `backend/`. Keep generated files and the local database private.

## Start a fresh take

1. Run `npm ci` on a fresh checkout. Start a dedicated replica set named `rs0` at `127.0.0.1:27027`. For a new local installation with `mongod` and `mongosh`, use an empty private directory **outside the repository**. These commands also work in PowerShell with an appropriate path.

   ```sh
   mongod --dbpath /path/to/private/rehearsal-db --bind_ip 127.0.0.1 --port 27027 --replSet rs0 --oplogSize 64
   ```

   Once per new database directory, in another terminal, initialize the replica set. Wait for a writable primary.

   ```sh
   mongosh "mongodb://127.0.0.1:27027/?directConnection=true" --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27027"}]})'
   ```

2. Run `npm run rehearsal -- take1` or `npm.cmd run rehearsal -- take1` on Windows. The script checks port 4000, creates a random database name and secrets in the ignored file `.env.rehearsal-take1`, creates indexes, seeds both runs and starts Express with its replay worker. It ignores the ordinary database and ML configuration. A second launch with the same label resumes the same database and credentials. Keep the file and data directory together. A new label such as `take2` starts clean.
3. Check [health](http://127.0.0.1:4000/health). Expect HTTP 200 with `db=ok`, `ml_service=unavailable` and `status=partial`. An unavailable database must fail readiness. Stop an existing listener before using its port or select another port with `npm run rehearsal -- take2 4015`. Adjust the Postman base URL and Vite API_ORIGIN accordingly.
4. Use [Postman folder 6](postman/EpiWatch.postman_collection.json) with the local password from that label. Leave cookies enabled. Sign-ins use the five role names followed by `@demo.invalid`. Keep credentials, cookie values and CSRF out of recordings and shared variables. Follow the [reporting walkthrough](REPORTING_PORTAL_INTEGRATION.md#end-to-end-demonstration). Use a different fresh label for the full collection or any destructive tests.

**Recording checkpoints.** Start on 17 September 2023. The server opens the 18 September schedules. Check the clinical receipt, zero resource writes after preview, then the capacity warning on confirmation. Check ORD-01 and EVT-01 at the lab. After admin publication, verify the new pointer and the unchanged original. The officer should see 3/3 on time, 145 fever visits and 9 positive tests among 30 valid tests (30%). Unique confirmed cases, risk and blind-spot classification remain unknown. Start a human investigation without an alert, reload the review, then verify analyst denials and logout. No dispatch occurs.

Stop Express with Ctrl+C. Restart the original instance using its own label or the original Compose project name and environment. Keep the same database directory and volume. Ordinary seeding preserves existing accounts, receipts and publications. The default `npm start` uses the ordinary environment.

## Browser and Compose

In a **separate** Frontend-Updated checkout under `frontend/`, run `npm ci`. Set `VITE_DATA_MODE=backend` and `API_ORIGIN=http://127.0.0.1:4000` before starting Vite.

```sh
export VITE_DATA_MODE=backend API_ORIGIN=http://127.0.0.1:4000
npm run dev -- --host localhost --port 5173 --strictPort
```

PowerShell uses `$env:VITE_DATA_MODE = "backend"` and `$env:API_ORIGIN = "http://127.0.0.1:4000"`. Open http://localhost:5173. Keep the browser hostname unchanged. Test an admin login and one Next day action on a **separate** take. The reviewed React branch lacks reporter screens. Record the reporting journey with the collection.

For a static demo, build with `npm run build` in the same backend-mode shell. Stop Vite and the native Express process. In `backend/`, use [the private Compose setup](DEPLOYMENT.md) to initialize a fresh local `.env` only if needed. Leave ML_URL empty. Point REACT_DIST at the absolute path to the readable build directory. Use a new project name for a new volume. The following commands use Bash on Linux or macOS.

```sh
export REACT_DIST=/absolute/path/to/frontend/dist
stack=(docker compose -p epiwatch_take1 --env-file .env -f ../deployment/docker/compose.yaml -f ../deployment/docker/compose.frontend.yaml)
"${stack[@]}" up -d --build --wait
export DEMO_PASSWORD="$(sed -n 's/^DEMO_PASSWORD=//p' .env)"
"${stack[@]}" exec -T -e DEMO_PASSWORD backend node app/seed.js
unset DEMO_PASSWORD
"${stack[@]}" ps
# After the rehearsal, preserve the named database volume.
"${stack[@]}" down
```

Use the same options on restart. In PowerShell use the [seed and cleanup commands](DEPLOYMENT.md#windows-powershell) with the same `-p` and both `-f` arguments. No MongoDB port is published in this configuration. Stop the stack before returning to the original project.

## Reproduce the checks

Use only the dedicated replica set above. Vitest creates and cleans up its own random test databases. Benchmarking leaves four separate random databases on that set and never writes to a rehearsal database. Supply the path to the reference UI geography file from the backend directory.

```sh
export TEST_MONGODB_URI='mongodb://127.0.0.1:27027/epiwatch_test?replicaSet=rs0&directConnection=true'
npm test
npm run benchmark -- ../../epi-ui-reference/frontend/public/geography/maharashtra.json
```

See [verification results](VERIFICATION.md) for measured behavior and remaining limitations.
