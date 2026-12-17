# Pulse | District-day anomaly screening

Stage 3 uses the v1 internal contract and `district-day-v2` features. Pulse returns a suspected activity signal for human investigation. A score of 0.91 is an anomaly index on a 0–1 scale. It has no interpretation as a 91% outbreak probability. No threshold or score has been clinically validated.

## Inputs and isolation

| Component | Inputs | Purpose |
|---|---|---|
| EWMA | Observed case_count_input and its local date | Estimate recent expected counts for one district. |
| Fixed and rolling baselines | The same screened count series | Compare a constant trigger with a history-dependent trigger. |
| Isolation Forest | case_count_input, fever_input, positivity_input, season_sin, season_cos, in this order | Detect unusual combinations of reported burden, fever volume and laboratory signal in annual context. |
| Quality checks | cases_missing, fever_missing, lab_missing, reporting_completeness, quality flags, due/received/on-time/backlog counts | Avoid interpreting reporting failures as disease signals. |

Stage 2 supplies all 24 fields. Local models avoid comparing raw counts across district sizes. Weather, static population, neighboring rates, duplicate lag summaries, identifiers and hidden labels do not enter the forest. The two cyclic date fields are context features. Six weeks of smoke data cannot establish annual seasonality.

A trusted offline operator selects a reviewed, representative normal period. Include normal high and low seasons and variation in reporting without known disruption. Keep calibration and final evaluation periods separate. Never choose the interval by examining test predictions. The training command validates the Stage 2 Parquet schema and day-end provenance, restricts to the supplied inclusive interval, enforces one snapshot per district-day, and rejects mixed runs, modes and incompatible versions. It uses raw values with all five inputs present, no missing indicators, sufficient completeness and no known blocking flags. At least 28 qualifying days per represented district are required by default. The Parquet feature table does not include detailed reporting ledgers. Exclude delayed or backfilled training intervals upstream or supply blocking quality flags. The program cannot decide whether a caller's selected interval is representative.

Fit one scikit-learn IsolationForest per district, with 100 trees, subsamples of min(256, eligible days), contamination set to auto, one worker and the foundation seed. Sort dates before fitting. The joblib bundle contains the policy, seed, column order, training interval, counts, scikit-learn version, context and estimators. The foundation registry also verifies the artifact checksum, model version and feature schema. Use only trusted artifacts. Choose a new artifact version after changing configuration. Serve one pinned run and mode per active registry. No district borrows another district's model. An absent artifact is unavailable. No training or automatic fallback occurs in inference.

## Availability and chronology

At local day t, replay only the submitted immutable snapshot at its UTC cutoff. Stage 2 selects releases by available_at, and reporting uses accepted eligible revisions. Express must supply trustworthy as-of features. Pulse cannot infer the original availability time of a numeric value stripped of its source ledger.

1. Exclude missing or imputed counts. Require known reporting completeness of at least 0.80. If a ledger aggregate exists, require positive expected and accepted counts and check their ratio independently. Pause on backlog above 15% of expected or known timeliness below 75% of received reports. Blocking flags are BACKLOG, BACKLOG_SPIKE, BACKLOG_RELEASE, DELAYED_REPORT and DELAYED_REPORTS. For Stage 4, see `echo.md` for the corroborated low-coverage exception, evidence and backlog rules. An unmarked catch-up spike with a clean-looking ledger cannot be distinguished automatically.
2. Collect eligible counts from calendar days t−28 through t−1. Keep observed zeros. Require at least 14 values and a latest eligible observation within three days. Missing days never contribute zero. Missing fever or lab inputs prevent a combined score that day, but a reliable observed case count may still inform later EWMA.
3. Score only days strictly later than the fitted interval. Compare the current observation with its prior baseline before adding it to future history. Reconstruct persistence in order and emit only the requested origin. For evaluation, save one as-of result per day. Later revisions can change the context in a new request and never rewrite an earlier output.

## Scoring equations and decision rules

Defaults are editable in `configs/models/pulse.toml`. They are engineering choices for smoke testing. Tune on held-out validation runs before making performance claims.

For chronological eligible prior counts x₁ through xₙ, initialize m₁ = x₁ and update mᵢ = 0.20 xᵢ + 0.80 mᵢ₋₁. Reinitialize at the oldest point of each 28-day window. Gaps skip an update. Let s be the population standard deviation of those same prior values.

- Expected count μ = mₙ. Scale D = max(1, √μ, s). Upward deviation z = (Cₜ − μ) / D. The scale floor keeps flat and zero-count histories finite.
- Reference fixed detector fires at Cₜ ≥ 20. The rolling detector fires at Cₜ ≥ mean(x) + 3 × max(1, s). Both use screened counts. Only the rolling test needs a prior history.
- Raw isolation I = −forest.score_samples(Xₜ). Higher values indicate shorter isolation paths. The estimator uses the standard isolation score based on 2 raised to minus mean adjusted path length divided by expected random-tree path length. No scoring-window percentiles or model retraining are used.
- N(x, a, b) = min(1, max(0, (x−a)/(b−a))). E = N(z, 1, 4). F = N(I, 0.48, 0.70). Combined index = (w₁E + w₂F)/(w₁+w₂) with defaults 0.70 and 0.30. If either input is unavailable the combined index is null.
- Require z ≥ 1.5 and index ≥ 0.40. This directional check prevents unusual decreases from triggering a suspected increase. Watch starts at 0.40, high at 0.65, critical at 0.85. A first crossing is a pending watch until two consecutive qualifying calendar days, unless z ≥ 5 allows an immediate opening. A pending watch has candidate=false.

## Lifecycle and API behavior

Each district returns a single v1 alert DTO for the origin, including non-candidates and null scores. Read the evidence quality metric before interpreting level=none. Evidence includes values, units, model version, cutoff timestamp and a reference to the run, inference snapshot, district and day. The observation timestamp is the snapshot observation time. Backend persistence assigns alert_id.

A sustained crossing opens an episode. Continuing high activity keeps candidate=true. Only an opening or a new peak severity requests a notification. One clear day enters cooling and two resolve the episode. An unknown day interrupts both consecutive counts and pauses an open episode. It never establishes recovery. New activity after resolution starts a new episode. This statistical lifecycle has no authority over investigation or confirmation.

The engine reconstructs state from the bounded history supplied with each request, without process-global caches. Supply consistent history including the episode start and at least 28 preceding days when available. A truncated history may lose earlier episode context. `unique_notifications(results)` filters repeated keys within a replay stream using mode, run, district, opening date, transition and level. Express must persist these keys for cross-process idempotency and reconcile revised historical snapshots. Pulse never sends a notification itself.

Use the existing token-protected POST `/internal/v1/infer`. Stage 4 runs Echo before Pulse. Disabling Echo for evaluation reproduces the earlier partial status. Unscored districts carry explicit reasons. Missing artifacts, training overlap or mismatched run/mode fail closed. Health reports the pinned model version when loaded. Overall readiness stays false until the other engines are installed.

## Offline evaluation

Only `ml/evaluation/pulse.py` accepts truth. Call `compare(truth, results)` on frozen results. Truth maps (simulation_run_id, district_id, Python date) to a nonempty event ID or None for a known negative. Omit unlabeled days. Keep event IDs distinct for separate outbreaks within a district. A positive prediction is candidate=true. False alert days count all positive district-days outside labeled events. False episode starts count only openings. Both are grouped by run, district and calendar month.

| Measure | Definition |
|---|---|
| Precision | TP / (TP + FP) |
| Recall | TP / (TP + FN) |
| F1 | 2TP / (2TP + FP + FN) |
| False-positive rate | FP / (FP + TN) |
| District-day accuracy | (TP + TN) / scored days |
| Coverage | scored labeled days / all labeled days |
| Outbreak detection rate | distinct district events with at least one positive within the labeled event / all labeled district events |
| Lead time | first baseline positive date minus first Pulse candidate date in the same event, in calendar days |

Positive lead means earlier Pulse detection. Report fixed and rolling comparisons separately. Mean lead uses only events both methods detected. Counts of unmatched detections accompany it. Undefined denominators yield null. Missing predictions are excluded from the day confusion matrix, counted as unscored, and cannot detect an event. Compare coverage alongside metrics. Duplicate result keys are rejected. No event matching outside labeled intervals is assumed.
