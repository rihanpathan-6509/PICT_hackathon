# PRISM | Explainable district risk and investigation priority

PRISM consumes the existing private v1 snapshot after Echo, Pulse, Nexus and Horizon. The engine is a deterministic rule set for the dengue prototype. Its 0–100 index describes the strength of available disease evidence. It has no interpretation as a probability or confirmed outbreak. Every threshold and weight in configs/models/prism.toml is provisional. No extra training is required.

## How a district is scored

Use the current IST event day at the request cutoff. Stage 2 supplies as-of inputs. The registry validates dated rows, versions, geographic scope and forecast dates before handing the results to PRISM. Pulse and Echo evidence references must match the current run, inference, district and day, and their timestamp must match the request. Nexus map metadata must match the pinned snapshot. A mismatched reporting ledger, future evidence or missing Pulse engine withholds PRISM. Missing or invalid artifacts never cause simulated fallback scores.

Define N(x,a,b) = min(1,max(0,(x−a)/(b−a))). Each channel produces a value in [0,1] or null.

| Channel | Default weight | Rule |
| --- | ---: | --- |
| Clinical | 0.45 | Use the current Pulse ewma_score only if the district has observed cases, positive reporting coverage and a valid Pulse score. The combined anomaly and candidate flag are retained for context. The Isolation Forest already consumes positivity, so its score gets no second vote. |
| Laboratory | 0.30 | N(positivity_input,0,0.5) for an observed laboratory result. An imputed value or missing denominator is unavailable. |
| Spatial | 0.15 | Nexus cluster strength for none, watch, high and critical equals 0, 0.4, 0.75 and 1. A multi-district member receives that strength. A singleton adds zero corroboration. A watch district receives half the strongest adjacent cluster strength. Membership takes precedence. Repeated links never add. A known outside district gets zero. Missing geography, unavailable Nexus or uncertain absence under partial coverage gives null. Borders do not establish transmission. |
| Environmental | 0.10 | Average N(prior 14-day mean rainfall in mm/day,0,20) and N(current humidity in percent,50,90). Both observations are required. This illustrative proxy has no established clinical threshold. |

Let W be the sum of configured weights for available channels. Require the clinical component and W ≥ 0.60. Otherwise risk_index is null and the category is unknown. For an eligible row, each contribution is 100 × weight × score / W. Sum these contributions and round once to six decimal places. Nominal weights, coverage and missing channels are reported. A missing component has a null contribution. A measured zero remains in the denominator. Removing evidence can move an index in either direction, so compare coverage before interpreting changes.

A worked example with channel values 0.80, 0.90, 0.60 and 0.50 yields 36 + 27 + 9 + 5 = 77 points. Default bands align with the Frontend display.

| Index | Band | Initial review priority |
| --- | --- | --- |
| Below 40 | low | low |
| 40 to below 65 | watch | medium |
| 65 to below 80 | high | high |
| 80 through 100 | critical | urgent |
| Withheld | unknown | medium |

## Separate reporting and preparedness decisions

Reliability is Echo's reporting index. Missing reliability stays null. Echo completeness alone is insufficient to compute it. PRISM never multiplies risk by reliability. Coverage problems can prevent Pulse from providing an eligible clinical observation. Poor reporting must not be interpreted as absence of disease.

Use the first seven target dates for both Horizon request lengths. Forecast growth = (mean predicted daily cases − prior seven-day mean)/(prior seven-day mean + 1). Require all seven targets and a known historical mean. The extra count stabilizes a zero baseline. The peak unmet fraction is the maximum known gap divided by projected demand over ICU, general, total beds, staff, diagnostics and cumulative stock. Known zero demand yields zero. Missing capacity contributes no observation. Resolve ties by earliest date and resource name. Record the bottleneck and date only if positive. This maximum avoids adding unlike units or double counting wards and pooled beds.

Take the highest applicable review priority. Review reasons are cumulative.

| Condition | Minimum priority |
| --- | --- |
| Pulse candidate | high |
| Nexus watch district | medium |
| Unknown Echo reliability, reliability under 0.80, or blind spot | medium |
| Reliability below 0.45 or backlog spike | high |
| Growth at least 0.25 or 0.75 | medium or high respectively |
| Any projected shortage, or unmet fraction at least 0.25 | high or urgent respectively |

Rank by priority descending, then risk descending with null last in a tie, then district ID ascending. These are human review suggestions. No dispatch, allocation, medical decision, automatic case confirmation or Bridge write occurs. A low disease index can still carry an urgent preparedness review.

## Service and replay

The only inference route remains POST /internal/v1/infer with X-Internal-Token. Each prism row carries district_id, risk_index, reliability, investigation_priority, evidence and model_version. The queue CLI adds rank and copies the full model-version map. Evidence contains normalized scores, nominal weights, contributions, missing channels, review actions and operational context. Every evidence item includes a source reference, derivation version and observation cutoff. When Echo has ledger details, the latest event-day receipt and acceptance times are included separately. The private contract has no per-feature receipt timestamp. Do not infer one from the cutoff.

A partial result can carry eligible scores with missing context. Check engine_statuses and the per-row evidence. Invalid policy files disable PRISM independently. Use a new policy version after any threshold change. Model outputs and upstream diagnostics must come from the same registry invocation. The operational interface accepts no caller-supplied risk labels or forecasts.

The timeline function processes frozen outputs in strictly increasing event-day order within a single run, mode, feature version and PRISM version. It records the original decisions. Missing days are never interpolated. The sample evaluator uses consecutive Nexus replay, preserving spatial episode identity. A single snapshot instead reconstructs Nexus history from the data visible at that cutoff.

## Offline evaluation

Use ml.evaluation.prism.compare after freezing predictions. Label keys are (simulation_run_id, district_id, event_day). An event ID denotes a positive day. Explicit None denotes a reviewed negative. Exclude unlabeled days. The default positive decision threshold is 65. When using a different policy, pass its high threshold explicitly.

The evaluator reuses Pulse's confusion matrix, district-day accuracy, event recall, false-positive rate, coverage and matched-event detection lead time. Positive lead means PRISM crossed the threshold earlier. Results are stratified by known Echo reliability below 0.8, at least 0.8 and unknown for rows present. Unknown predictions count toward the unscored count and are excluded from the confusion matrix. Precision at K is labelled positive rows among labelled top K review slots per run-day, pooled across dates. Recall at K divides those hits by all labelled positive rows. A review queue also serves surveillance and preparedness, so disease labels alone cannot measure all of its value. Return null for undefined ratios.

The fixture's four-day labels are explicitly fictional and held in tests/fixtures/evaluation_only. No final calibration, deployment or validation is implied. Before use, validate across independent simulation runs and seasons, examine biases from missing testing volumes, and calibrate both the false-alert cost and available review capacity with the team.
