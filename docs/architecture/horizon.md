# Horizon | Daily district forecasts and hospital planning

## Prediction target and time boundary

For each eligible district and IST event date t, estimate the dengue count **reported by the close of the target event day** t+h, for h from 1 to 7 or 14. Outputs are expected counts and can be fractional. Later revisions of a target cannot retroactively replace that day's label. Under-reporting remains in the target. The estimator cannot infer unreported infections.

Use Stage 2 day-close snapshots only. The accepted cutoff is the final second of the local day (18:29:59 UTC, including fractions). The canonical batch uses the last microsecond. Keep the same precision for all snapshots in an experiment. The API rejects future event dates and the engine withholds intraday forecasts. Upstream must enforce release timestamps for every feature and census, since v1 carries one cutoff for the entire snapshot. Use the release queue to build inputs, never a reconstruction of old origins using today's revised data.

## Model and features

The direct strategy fits 14 independent XGBoost squared-error regressors. Each uses the **same origin vector** x(d,t). The seven-day response selects the first seven models. A direct fit avoids compounding recursive errors and requires no forecast of future observations. Each regressor pools eligible districts within one simulation run and mode. Its prediction is max(0, f_h(x)). District IDs are keys only. The training script orders observations deterministically, uses CPU histogram trees with one worker and pins the seed from foundation.toml.

The model selects 22 columns from district-day-v2 in the existing FEATURE_ORDER. See docs/data_dictionary/stage2_features.md for the upstream formulas.

| Inputs | Reason |
| --- | --- |
| case_count_input, cases_lag_1, cases_lag_7, cases_mean_7, cases_mean_28, cases_std_28, case_growth_smoothed, seasonal_deviation_z | Current burden, recent level, weekly persistence and departure from recent history |
| fever_input, positivity_input, fever_missing, lab_missing, reporting_completeness | Syndromic and laboratory signals with ascertainment context |
| cases_per_100k, neighbor_mean_cases_per_100k | Local and adjacent burden measured at the same cutoff |
| rainfall_mm, temperature_c, humidity_pct, rainfall_prior_14_mean, rainfall_lag_14 | Observed environmental context through the origin |
| season_sin, season_cos | Calendar phase at the origin |

cases_missing is an eligibility check. Population enters the normalized features rather than being supplied separately. Missing or imputed cases, a missing prior-seven-day mean, unknown or zero completeness, and reporting below the configured minimum prevent an origin from entering training or inference. Explicit zero cases remain observations. Mask imputed fever and laboratory inputs using their flags. Other absent values become NaN for XGBoost's native missing branch. Never carry forward an unavailable forecast. Observed targets with positive reporting coverage are eligible even if coverage is partial. Skip missing or imputed targets individually.

Echo reliability, blind spots and backlog warnings accompany each decision. A reporting ledger mismatch blocks Horizon. Nexus membership, neighbouring watch status and cluster severity are same-origin evidence. These diagnostics do not change the fitted prediction or its interval. This keeps the offline and online feature matrices identical. When spatial context is unavailable the registry marks otherwise successful outputs partial.

## Time splits and uncertainty

For an inclusive partition [a,b] and maximum forecast length H, allow origins a through b−H only. Targets must belong to the same district. Lag history may predate a. Fit and calibration always purge 14 days at each boundary. Calibration starts the day after training ends. A replay origin must be later than calibration. Select hyperparameters on earlier development data before locking a calibration partition and reserve the test dates for evaluation.

Require at least min_fit observed pairs **per lead per retained district**. Pool validation absolute errors per lead across retained districts. For n residuals and nominal coverage c, take the k-th smallest absolute error with k = ceil((n+1)c). An empty calibration partition fails training. With fewer than min_calibration errors or k > n, keep the point and return null bounds. Otherwise the daily interval is [max(0, prediction−q), prediction+q]. Time dependence, overlapping targets and distribution shifts limit calibration. These are marginal per-day intervals. Summing endpoints does not give a calibrated interval for a week or a state total.

The immutable artifact stores the run, mode, eligible districts, feature order, feature and configuration versions, seed, model parameters, XGBoost version, split ends, regressors, sample sizes and residual radii. The foundation checks the model checksum and manifest. Only load trusted joblib files. Missing, damaged, incomplete or incompatible artifacts withhold output. Use a new version when changing parameters or assumptions.

The optional evidence JSON records the origin inputs, normalized gain by lead, and local XGBoost tree contributions in reported-case units. Sum the base, the three largest absolute feature contributions and the remainder, then clip at zero to reconstruct a forecast within floating-point precision. Contributions explain the fitted model and do not establish causation.

## Dataset 5 interface and scenario arithmetic

The canonical resources table in the Stage 2 manifest supplies district, event date, release timestamp, staffed beds, total and dengue occupancy, available staff, and stock. Capacity details come from a trusted JSON array configured by EPIWATCH_HORIZON_CAPACITY. See reports/validation/horizon_capacity.json for a fictional example. Select the latest visible revision matching the exact run, mode, origin and district. Reject duplicate revision keys. The file is read once at service startup. Refresh the service when the trusted file changes.

Each revision contains physical and operational beds. Its optional ICU breakdown must contain staffed, occupied and dengue-occupied counts together. Diagnostic capacity is tests_per_day. Each dated flow is a plan known at origin. Future actuals are prohibited. Ward is general or icu. Optional counts cover other_admissions, other_discharges, other_transfer_in, other_transfer_out, dengue_transfer_in and dengue_transfer_out. A missing planned flow means a scenario of no planned movement. Keep capacities constant through the horizon. Staffed beds include ICU and must be at most operational beds, which must be at most physical beds. No individual hospital allocation is performed.

**All bundled rates and durations are fictional test parameters.** The default resource policy applies only to mock data. To enable simulation estimates, obtain reviewed estimates and source references from the integrated dataset, provide a matching policy with a new reference and mode, and publish a newly versioned artifact. Without matching assumptions the service can still return case forecasts. No clinical guidance is implied.

For forecast C at day h, admission rate a, ICU fraction s and ward length of stay L, use the following recurrence.

| Quantity | Calculation and units |
| --- | --- |
| Dengue admissions | A = a × C expected admissions/day. With a supported split, ICU receives sA and general receives (1−s)A. |
| Existing dengue patients | Distribute origin dengue occupancy uniformly across L remaining-stay cohorts. Remove the oldest cohort each day. Add new admissions and incoming transfers at the full stay, then remove outgoing transfers from earliest discharges first. |
| Other patients | Prior non-dengue need + planned other admissions + transfers in − discharges − transfers out. Initial value is total occupancy minus dengue occupancy in that ward. |
| Bed requirements | B_w = remaining dengue need + other need per ward. Sum the ward needs for total_beds. Demand carries forward unconstrained, including unmet need. |
| Occupancy and shortage | Occupancy = sum of min(B_w, staffed_w). Unmet beds = sum of max(0, B_w−staffed_w). A pooled total_beds gap can be smaller if ICU and general capacity cannot substitute. Use unmet_beds for ward-constrained planning. |
| Diagnostics | C × tests_per_case tests/day. |
| Medical staff | Sum of bed needs × staff_per_bed in staff equivalents. |
| Supply stock | Cumulative dengue bed-days × supply_per_patient_day in generic units through the given date, assuming no restocking. |
| Capacity gap | max(0, demand−capacity) when both are known. Unknown capacity produces a null gap. The first shortage is the first positive gap. Peak date is the earliest maximum for that series. |

Without ICU details, use pooled ward demand and general stay duration. Omit separate ICU and general estimates. With ICU details but no ICU share, omit census-dependent projections. Missing census values permit only admissions and diagnostic estimates. Invalid counts, impossible departures or mismatched capacity suppress affected resource projections. Diagnostics identify withheld districts, plan parameters, first shortage dates and peaks. These are point scenarios without propagated case uncertainty.

## Private API and evaluation

The existing authenticated POST /internal/v1/infer returns horizon.case_forecasts and horizon.resource_forecasts together. Use X-Internal-Token, matching versions and horizon_days of 7 or 14. Keep simulation_run_id, inference_run_id, origin, district and target_date together. Responses use the existing ForecastPoint and ResourcePoint schemas, model_versions and engine_statuses. An unavailable Horizon has empty arrays. If every engine is unavailable, the service returns the existing 503 envelope. The shared registry order is Echo, Pulse, Nexus, Horizon, then the unimplemented downstream engines. Extended evidence stays in infer_with_context or the local CLI. No new public endpoint is needed.

Rolling-origin evaluation holds the fitted model fixed. Each successive date uses only that day's frozen features. Persistence repeats the origin count. The moving average requires every count in the last W calendar days including the origin. Seasonal naive uses t−((−h) mod P), repeating the last observed cycle. W and P default to seven. Missing baseline inputs omit the corresponding prediction. Compare each baseline with its matched_model subset. The through/7 group of a 14-day run uses 14-day-eligible origins. Pass --horizon 7 for a separate seven-day test window.

For error e = prediction−observed, MAE = mean(|e|), RMSE = sqrt(mean(e²)), bias = mean(e), and WAPE = sum(|e|)/sum(observed). Return null for an empty denominator. Interval coverage is the fraction of observed points inside both inclusive bounds. Mean width uses upper−lower. Both omit missing intervals. Results include counts, lead-wise, district-wise and pooled summaries.

For offline resource evaluation call ml.evaluation.horizon.resource_metrics(result, actuals). Key each actual by (simulation_run_id, data_mode, district_id, target_date, resource_type) using Python dates and the exact point units. Values are (observed_demand, observed_capacity). Admission and occupancy errors use the same formulas. Shortage accuracy compares predicted gap > 0 with observed demand > observed capacity on complete pairs only. Use independent observed unmet demand where needed. Capped occupancy by itself cannot identify unmet need. Keep evaluation outcomes separate from the deployed service.
