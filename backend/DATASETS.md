# Offline dataset staging

Run from `backend/` after `npm ci`. This interface accepts trusted local partitions. It has no HTTP upload or automatic publication. Source files, ID registries and exports belong outside Git.

```sh
npm run stage:dataset -- tests/fixtures/weather.csv tests/fixtures/weather-map.json
npm run stage:dataset -- tests/fixtures/weather.csv tests/fixtures/weather-map.json ../weather-check.jsonl
npm run stage:facilities -- tests/fixtures/facilities.csv tests/fixtures/facility-map.json
```

The first two commands process a tiny fictional fixture. The result is one row, one exact duplicate and a null temperature. With an output path, a temporary file is published by hard link only after validation. Use a local filesystem supporting hard links. The command refuses to replace a file. A failed validation exits nonzero and reports the failing record where available.

## Mapping contract

See [weather](tests/fixtures/weather-map.json), [facility master](tests/fixtures/facility-map.json) and [all adapter test cases](tests/datasets.test.js). These are provisional aggregate formats. Final source owners still need to confirm identifiers, units, dates, granularity and the meaning of revisions.

Supply source, version, a district_ids lookup and a columns object mapping each canonical key to a distinct source column. Facility master uses the [existing facility mapping](INTEGRATION.md#stage-a-facility-master-offline) without a dataset field. The other adapters require dataset, simulation_run_id, data_mode (mock or simulation), and a UTC as_of_timestamp. If present, source columns named simulation_run_id and data_mode must match. Keep each untagged file in a single trusted partition. Preserve leading zeroes using string identifiers.

- `site` below means district_id and facility_id. A `facility_ids` entry looks like `"site-code": {"facility_id":"F01","district_id":"D01"}`. Membership must match the mapped district.
- `daily` means district_id, date and available_at. For site totals also add facility_id. Availability is the first time the value was known. Use ISO UTC timestamps ending in Z and calendar dates in IST from 2016 through 2025.
- Blank numeric cells mean unknown. Counts are nonnegative safe integers. Booleans are true or false. Every named field requires a mapping, even when its values can be null.

| dataset | Canonical fields |
| --- | --- |
| visits | daily, facility_id, fever_visits, suspected_dengue_visits, admissions, discharges |
| lab | daily, facility_id, valid_tests, positive_tests |
| surveillance | daily, reported_cases, fever_cases, valid_tests, positive_tests, completeness |
| resources | daily, facility_id, staffed_beds, occupied_beds, dengue_occupied_beds, available_staff, stock_units |
| schedules | site, report_id, channel, period_start, period_end, due_at, eligible |
| events | site, report_id, revision, submitted_at, received_at, accepted_at, acceptance_status, is_nil |
| weather | daily, rainfall_mm, temperature_c, humidity_pct |
| boundaries | district_id and WGS84 Polygon or MultiPolygon from GeoJSON geometry |
| features | district_id, date, as_of_timestamp, quality_flags and each of the [24 flat feature columns](app/core/utils.js) |

Events also require a `schedules` lookup keyed by report_id with canonical facility_id and district_id, built from accepted schedule mappings. Use positive revisions, a status of accepted, pending or rejected, and an acceptance time only for accepted rows. Schedules use hospital, lab or resources. Restrict schedules to those due at the cutoff. For feature rows use the exact cutoff and an array or pipe-separated quality_flags. The validator checks missingness flags and nests the features. Boundary checks cover coordinate ranges, distinct vertices and closed rings. Full topology validation belongs in the upstream geography pipeline.

## Provenance and promotion

CSV streams and Parquet reads use batches of 500 by default, configurable up to 2,000 through `stageDataset`. GeoJSON is limited to 32 MiB. Split at 100,000 unique keys. A partition identifies a record by report and revision for events, report for schedules, district for geometry, and district, optional site, day and availability or cutoff for daily records. Exact normalized repeats count once. Conflicting values for a key fail the partition. Versioned changes at different availability times are distinct. Cross-partition checks and revision sequence reconciliation are required before promotion.

The output carries source reference, version and source SHA-256. Extended adapters also attach run, mode, dataset, cutoff and mapping checksum. The last JSONL line contains the manifest with counts, duplicates and date range where applicable. Preserve immutable input partitions during reads. Only allowlisted mapped fields enter the output. Never point mappings at labels, patient identifiers, hidden simulation truth or evaluation tables.

Keep historical events and features in versioned Parquet. Retain only the necessary operational views in MongoDB. The existing worker consumes district-day surveillance plus features, facility resources, reporting schedules and accepted event revisions, and graph edges. The data owner must reconcile reporting revisions, aggregate visits and tests, and approve a versioned cutoff before an importer promotes those collections and their manifest. The CLI does not perform that promotion, infer missing values, generate features or calibrate models.
