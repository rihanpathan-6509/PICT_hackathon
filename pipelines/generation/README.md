# EpiWatch synthetic prototype | sim_001_v2

Directory sim_001_v2 retains simulation_run_id `sim_001`. Keep the earlier sim_001 directories separate. Never union these versions.

One reproducible Maharashtra simulation for development. All facility histories, outbreaks, test outcomes, delays and resource use are simulated. These are not patient records, verified outbreaks, or a measure of real-world model accuracy.

## Start here

Use `data/processed/sim_001_v2/features.parquet` with the repository's Stage 2 reader. Only the 24 fields in `ml.common.inputs.FEATURE_ORDER` are candidate features. Snapshot metadata, flags and identifiers describe the rows. The file has one row per district per day at 23:59:59 IST. An unknown signal remains null. In particular, zero valid tests means undefined positivity. Daily features use values available at that day's close. Late receipts are retained in the ledger and do not rewrite training history.

| Local path relative to data | Purpose |
|---|---|
| processed/sim_001_v2/splits | Train 2016–2022, validate 2023, reserve 2024–2025 for testing |
| processed/sim_001_v2/split_index.parquet | Eligibility flags for 7- and 14-day targets. Purge origins whose targets would cross the split. |
| processed/sim_001_v2/feature_validation.json | Column order, completeness and null counts |
| processed/sim_001_v2/audit.json | Cross-table audit, record counts and size |
| processed/sim_001_v2/annual_comparison.csv | State reference, synthetic confirmations, and counts visible on time |
| raw/synthetic/shared_simulation_state/sim_001_v2 | Registry, population, talukas, weather, adjacency, seeds and source hashes |
| raw/synthetic/06_reporting_status/sim_001_v2/district_day_asof.parquet | Same-day reporting and resources. Stock is diagnostic kits. |
| raw/synthetic/07_outbreak_ground_truth/sim_001_v2/restricted | Evaluation labels and hidden simulation state. Keep outside operational data and API responses. |

Do not scan the parent of a run recursively as a single table. The old provisional resource directory is incompatible and excluded. Each raw table is under its numbered dataset folder, then sim_001_v2. Tables are partitioned by district and usually year. Use the run plus facility or district and date to join daily counts. Events use their specific IDs within the run.

## Reproduce locally

From the repository root use Python with NumPy, pandas, PyArrow, Shapely 2 and project ML dependencies. Run without Python optimization so assertions are enabled. The code uses the current working tree. Back up an existing run before rebuilding it. Only resume partitions from identical code and inputs.

```powershell
python -m pipelines.generation.prepare
python -m pipelines.generation.simulate --workers 3
python -m pipelines.generation.finish
python -m pipelines.generation.audit
```

Inputs in `data/reference/epiwatch_v1` are local copies. Override with EPI_INPUTS. ew_d1.zip is the supplied D1 package, ew_contract.zip the common integration contract, ew_d7.zip the reference bundle 7.zip. ew_inputs.zip came from git archive of the epiwatch-data branch (9061afd), covering data/raw/real/13_historical_weather and data/raw/real/05_idsp_outbreak_reports/extracted/idsp_maharashtra_dengue_2016_2025.csv. The IDSP file is not used to assign labels. Data is excluded by the project's Git rules. Keep the inputs with the local workspace.

## Interpretation and limits

- D1 retains the supplied synthetic registry, staff and annual capacities. IDs remain unchanged. 357 reference polygons and 359 original taluka codes are different systems. The spatial join requires a unique interior match within the assigned district. The 266 misses remain null and still count toward district totals. Do not use these coordinates as verified facility locations.
- The weather adapter uses the 180 two-year district files once, excluding the combined copy. Representative ERA5 points are assigned a simulated release at 23:00 IST. The population denominator is the static rounded 2011 reference. Edges require a positive shared boundary longer than 0.000001 degrees.
- The integrated prototype uses a compact implementation of D2–D7, not the full standalone generators. State annual OpenDengue counts through 2020 and NCVBDC from 2021 set synthetic intensity. Monthly national shape uses only data through 2022. Annual anchors include held-out years for simulation design only. The test split is a synthetic exercise, not independent epidemiological validation. Disease pulses are generated before clinical events and reporting disruptions are separate.
- D2 uses one visit per fever episode. D3 includes NS1, IgM and rapid tests, repeats, invalid results, delayed results and pending counts across year boundaries. Lab events are partitioned by order year. Use result_date and source_available_ts for visibility. Follow-up results after 2025 remain outside the observed window. Only the first positive per episode contributes to confirmations. Testing capacity weights assignment, without a hard throughput limit.
- D4 counts are reconciled to D5. Hospital operations include transfers within districts, staffed ICU and ward beds, nurses, diagnostic kits, IV bags and oxygen units. Simulated ICU occupancy is a daily subset of the patient census. Transfers are aggregate movements between facilities. They are not individual treatment histories. The 266 unresolved locations are excluded from identified polygon totals.
- D6 uses simulated daily schedules for eligible sites rather than the source weekly cadence. Rejected submissions do not count. Partial receipts may be superseded by completed corrections. Use the latest accepted revision at the requested time. Published feature rows freeze at the original day close. Lab reports are site/day aggregates and require a batch adapter before entering any manual portal. D7 stays restricted to evaluation.
- The audit checks every district/year partition. The prototype has no clinical validation. Calendar-year case anchors influence the simulator, never enter the feature vector directly, and limit the interpretation of held-out performance.

## Forecast and scenario checks

The following commands follow the four dataset commands above. The existing trained version is immutable. To retrain, use a new version and update the loader accordingly.

```powershell
python -m pipelines.generation.planning
python -m ml.training.horizon --features data/processed/sim_001_v2/features.parquet --start 2016-01-01 --train-end 2022-12-31 --validation-end 2023-12-31 --version sim-ops-v2 --manifest-ref sim_001_v2/feature_validation.json --policy configs/models/horizon_sim_v2.toml
python -m pipelines.generation.planning --check
$env:EPIWATCH_HORIZON_VERSION = 'sim-ops-v2'
$env:EPIWATCH_HORIZON_CAPACITY = (Resolve-Path data/processed/sim_001_v2/capacity.json).Path
```

These environment variables configure the Python service in the current shell. Use the matching sim_001_v2 observations, resources and district IDs, simulation mode, and 23:59:59 IST daily cutoffs after 2023. Missing resource observations stay unavailable. The plans use only sites reporting at that cutoff. Scenario supplies are IV bags. A mobile ICU bed assumes dedicated external equipment and staffing. It increases ICU and total capacity equally. It does not reduce general capacity. All resource ratios are illustrative assumptions. Scenario checks exercise model predictions and scenario accounting for one eligible 7- and 14-day origin per district. They do not measure prediction accuracy.

For the UI, apply `pipelines/integration/epiwatch-scenarios.patch` from the root of a Frontend-Updated checkout with `git apply` using the patch's absolute path. Tested against 8a3d808. Build with VITE_DATA_MODE=backend. Expanded controls require a connected simulation snapshot. Mock mode remains staff only. The patch does not publish the new simulation to MongoDB or activate the Python service. Verify the live Express to Python path before recording the demo.

## Integrated evaluation and local service

The detector now supports a seven-day count window when the reference period and reporting history are adequate. An absent assay can leave the count-only score available. Missing or unreliable counts still suppress scoring. The older artifact retains the original one-day rule. Use these settings in a new PowerShell session at the repository root with the private service token configured separately.

```powershell
$env:EPIWATCH_PULSE_VERSION = 'sim-ops-v3'
$env:EPIWATCH_HORIZON_VERSION = 'sim-ops-v2'
$env:EPIWATCH_HORIZON_CAPACITY = (Resolve-Path data/processed/sim_001_v2/capacity.json).Path
$env:EPIWATCH_NEXUS_GRAPH = (Resolve-Path data/processed/sim_001_v2/graph.json).Path
$env:EPIWATCH_ECHO_POLICY = (Resolve-Path configs/models/echo_sim_v3.toml).Path
```

For a fresh evaluation on these local inputs run the commands below in order. Leave EPIWATCH_ECHO_MANIFEST unset for aggregate snapshots. Do not mix the simulation policy with operational reporting thresholds.

```powershell
python -m pipelines.generation.evaluate_windows
python -m pipelines.generation.precision
python -m pipelines.generation.calibrate_echo
python -m pipelines.generation.check_engines
python -m pipelines.generation.service_check
```

The standalone Pulse comparison uses reporting aggregates without Echo corroboration. Its training filter removes synthetic outbreak and disruption periods plus a 28-day washout. The 2023 rule comparison balances event detection and alert-day precision. The previous 2024-25 benchmark was reviewed before this revision, so the rerun is exploratory. A new independent simulation is needed for a fresh test.

### Pulse priority for the demo

After generating the example request and response, run `node tests/integration/pulse_contract.mjs ../EpiWatch_Complete` from the repository root with Node 24. Replace the last argument with the checkout containing Express. The check uses the backend validators directly, falling back to the checkout's frontend Zod installation if backend dependencies are absent. It does not write to MongoDB.

In the dashboard, import `pulsePriority` from `frontend/src/services/pulsePriority.ts` and call it on each alert. Express can drop the top-level tier while preserving Pulse evidence. Show `unknown` as “Priority unavailable” and preserve the original candidate flag.

Use `pulse[].priority_tier` for filtering the investigation queue. Keep the original `level` for episode severity. The existing notification lifecycle and deduplication keys are unchanged. A promotion can occur without a new notification, so read the current tier on every inference.

* `high` requires an existing candidate, score at least 0.80, at least one reported case today and positive lab results on at least five of the last seven calendar days including today.
* `watch` covers all remaining candidates. Keep these visible for review.
* `none` means a scored day with no candidate. `unscored` means no score was available. Missing or null tiers on older responses mean priority was never calculated.

The evidence field `positive_lab_days_7d` excludes missing lab reports. The comparison in `priority_comparison.json` uses validation event recall floors as keys. The 0.8 row corresponds to the selected rule on sim_001_v2. Precision counts district-days and outbreak detection counts distinct events. These thresholds are for the synthetic prototype only.

The integrated check uses 24 month ends with 56 days of history per snapshot. Graph construction checks identifiers against facilities and the registry, and all edges against the feature graph. Echo uses a synthetic reporting disruption proxy, not a minimum standard of actual public health coverage. Its thresholds should not be reused for live settings. Prism ranks investigation priority, not infection probability. One overlapping multi-district group does not establish transmission. Partial results remain explicitly marked. The service check runs locally with a temporary token and stops on completion. It does not test Express, MongoDB or a deployed frontend.
