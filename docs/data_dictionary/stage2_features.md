# District-day feature dictionary

Feature version `district-day-v2` • API contract v1 • Maharashtra

## Reading a row

The key is simulation run, district, local event date and UTC cutoff. Each run pins a data mode, immutable source version, graph and configuration. The 24 columns below are the only predictive inputs, in `ml.common.inputs.FEATURE_ORDER`. Identity, provenance and quality columns never enter this list.

For local date t, C(t) is the latest available district case aggregate, F(t) the corresponding fever count, R(t) the rainfall and P the district master population. All releases used in a row must be visible by its cutoff. For every source and event date, select the greatest available_at at or before that cutoff. A later explicit null withdraws the older value. Retain genuine zeros. No interpolation, scaling by reporting completeness, or backfill from future observations.

In the table, a range such as C[1..7] means the seven values C(t−1) through C(t−7). Every calendar date in a window is required unless stated otherwise. Windows exclude t. Use float64 for continuous features, int64 for counts and population, and int8 for flags. Missing numbers are null in JSON and Parquet, blank in CSV.

| # | Feature | Formula | Unit | Missing and boundary behavior |
|---|---|---|---|---|
| 1 | case_count_input | C(t) | cases/day | Null if unobserved. Accepted aggregate zero stays zero. |
| 2 | fever_input | F(t) | fever cases/day | Null if unobserved. Zero stays zero. |
| 3 | positivity_input | positive_tests / valid_tests | fraction 0–1 | Null for unknown numerator or absent/zero valid tests. Reject positives above total. |
| 4 | cases_missing | 1 if raw C(t) is null, else 0 | binary | Always present, including after optional imputation. |
| 5 | fever_missing | 1 if raw F(t) is null, else 0 | binary | Always present. |
| 6 | lab_missing | 1 if raw positivity is undefined, else 0 | binary | Includes zero valid tests. Zero positives with valid tests gives 0. |
| 7 | reporting_completeness | distinct eligible due report IDs accepted by cutoff / distinct eligible due IDs | fraction 0–1 | Null without a denominator. Zero when due but none accepted. NIL counts as accepted. |
| 8 | cases_lag_1 | C(t−1) | cases/day | Null if that exact date is missing. |
| 9 | cases_lag_7 | C(t−7) | cases/day | Null if that exact date is missing. |
| 10 | cases_mean_7 | A = sum(C[1..7]) / 7 | cases/day | Needs all 7. |
| 11 | cases_mean_28 | M = sum(C[1..28]) / 28 | cases/day | Needs all 28. |
| 12 | cases_std_28 | S = sqrt(sum((C(t−i)−M)² for i=1..28) / 28) | cases/day | Population standard deviation. Constant history gives zero. Null if incomplete. |
| 13 | case_growth_smoothed | B = mean(C[8..14]). Growth = (A−B)/(B+1) | dimensionless | Needs 14 complete prior days. One case/day stabilizes the denominator. Both weeks zero gives zero. |
| 14 | seasonal_deviation_z | (C(t)−M)/S | standard deviations | Null for missing current count, incomplete history or S=0. Recent baseline only. |
| 15 | cases_per_100k | 100000 × C(t) / P | daily cases per 100,000 people | Null for unknown cases or P. Reject nonpositive master populations. |
| 16 | rainfall_mm | R(t) | mm/day | Null until observed. Zero rainfall stays zero. |
| 17 | temperature_c | district daily temperature t | °C | Null until observed. |
| 18 | humidity_pct | district daily relative humidity t | percent 0–100 | Null until observed. Reject values outside range. |
| 19 | rainfall_prior_14_mean | sum(R[1..14]) / 14 | mm/day | Needs all 14. |
| 20 | rainfall_lag_14 | R(t−14) | mm/day | Null if that date is missing. |
| 21 | season_sin | sin(θ) | unitless | Always defined for valid dates. |
| 22 | season_cos | cos(θ) | unitless | Always defined for valid dates. |
| 23 | neighbor_mean_cases_per_100k | unweighted arithmetic mean of adjacent districts’ feature 15 on t at this cutoff | daily cases per 100,000 people | Exclude missing neighbors, include observed zeros. Null if no usable neighbor. |
| 24 | population | P from the pinned master | people | Unknown is null. Reject zero or negative. |

θ = 2π × (local day of year − 1) / (365 or 366 for that year). January 1 starts at zero. The growth definition is a Stage 2 choice because contract v1 does not prescribe a formula. It compares two non-overlapping weeks and is a smoothed relative change, not a calibrated probability. For the mock district A on 17 September, A = 27/7 and B = 11, so growth is −0.595238 even though the current count jumps to 40. Only the deviation uses today's value against the baseline.

## Replay and missingness

- Batch emits one row per district per requested cutoff, including days with no releases. Day-end replay uses 23:59:59.999999 IST. Incremental origin rows use the supplied UTC instant. Follow calendar offsets across month, year and leap-day boundaries.
- A full inference request can revise historical context based on what has arrived by that request. Never turn those context rows into past training examples. Each training origin has its own cutoff. The day-17 example remains 40 even when the day-18 lag becomes 52.
- The source ledger must contain eligible schedules and the correct effective release times for reconciled aggregates. The pipeline selects the highest accepted revision per report by cutoff. Submission alone confers no visibility. Report status governs completeness. A NIL ledger entry alone cannot establish an entire district's case count. Aggregate adapters must preserve actual acceptance delays, including for late corrections.
- Raw features preserve missing values. For a separate model-only view, `pipeline.model_inputs(snapshot, max_age_days=1)` optionally takes the last known raw case count, fever count or positivity over the previous 1–28 days, independently. Missing flags stay set, and quality flags name each imputed field. No source means null. Never cascade imputed values into lags, baselines, spatial rates, other districts or training exports. Use the same explicitly pinned policy at training and inference if adopted.
- Edges are undirected. Each distinct neighbor contributes once. Reject self-edges and unknown districts. Manifests must pin a graph and population master valid for the entire replay interval. Split the input interval at reference changes. The bundled graph is fictional.
- Raw observations and reporting records are run-scoped. A new immutable input revision requires a new source version. Future or hidden truth is excluded from the feature schema. Keep labels out of adapter directories. Do not pass final revised values with earlier timestamps.
