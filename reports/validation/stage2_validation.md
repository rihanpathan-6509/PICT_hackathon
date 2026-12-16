# Stage 2 validation • district-day-v2

16 December 2026 • Fictional fixture only

The batch command emitted six rows for two districts at three day-end cutoffs, 16–18 September 2023 IST. The independent readback verified the typed Parquet schema, key uniqueness and order, UTC cutoff to local date mapping, feature version, finiteness and Pydantic feature constraints. One row has all 24 features. Five intentionally exercise missing values. All 24 columns have at least one observed value.

## Checks

- District A on 17 September has 40 observed cases, 80 fever cases, 40/60 lab positivity, an observed zero one day earlier, and 7 cases seven days earlier. Its prior 28-day mean is 14.464286, population standard deviation 8.139332, growth −0.595238, and deviation 3.137323. The prior 14-day rainfall mean is 7.5 mm/day. The observed neighbor contributes 3 cases per 100,000.
- District B has 1 of 2 due reports accepted that day. Its 6 cases remain 6 at 50% completeness. Its late weather stays unknown on 17 September.
- On 18 September, the corrected count of 52 enters district A’s lag. The 17 September training row remains 40. Current cases on the 18th are unknown.
- Both CLI modes ran successfully. The private request for 17 September passed validation with 31 district-day observations including history.
- All 46 tests passed. The suite includes hand calculations for all 24 columns, a 31-cutoff comparison between incremental and batch rows, CSV versus typed Parquet inputs, isolation across runs and time, and the previous service checks.
- The hash of the original data directory matched before and after implementation. SHA-256 over sorted relative paths and file digests was 7e15a214a5b6fbff0f191758cd2dc3cd324afa080a3b5a386724a28b39074387.

## Limits

This verifies the mock pipeline on Python 3.13.5 and PyArrow 23.0.1. Python 3.12 grammar validation passed, but that interpreter was unavailable. Pytest, DuckDB and Polars were unavailable and PyPI could not resolve. The optional DuckDB and Polars audit remains unverified. No full-scale load test, final dataset integration, engine implementation or training was performed. The fixture graph and reference values are fictional.

## Parquet readback

| Feature | Non-null | Null |
|---|---:|---:|
| case_count_input | 3 | 3 |
| fever_input | 3 | 3 |
| positivity_input | 2 | 4 |
| cases_missing | 6 | 0 |
| fever_missing | 6 | 0 |
| lab_missing | 6 | 0 |
| reporting_completeness | 3 | 3 |
| cases_lag_1 | 4 | 2 |
| cases_lag_7 | 3 | 3 |
| cases_mean_7 | 3 | 3 |
| cases_mean_28 | 2 | 4 |
| cases_std_28 | 2 | 4 |
| case_growth_smoothed | 3 | 3 |
| seasonal_deviation_z | 1 | 5 |
| cases_per_100k | 3 | 3 |
| rainfall_mm | 3 | 3 |
| temperature_c | 3 | 3 |
| humidity_pct | 3 | 3 |
| rainfall_prior_14_mean | 2 | 4 |
| rainfall_lag_14 | 2 | 4 |
| season_sin | 6 | 0 |
| season_cos | 6 | 0 |
| neighbor_mean_cases_per_100k | 3 | 3 |
| population | 6 | 0 |
