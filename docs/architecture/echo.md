# Echo | Reporting reliability and blind spots

Echo runs before Pulse. A blind spot means the available surveillance data deserves review. It does not confirm an outbreak. Echo never estimates unreported cases. The rule weights and cutoffs are provisional development choices in `configs/models/echo.toml`. Change the policy version when changing the rules.

## Inputs and trust boundaries

- The private v1 endpoint accepts the existing district-day reporting totals, observations and adjacency. It returns the contract's district/date, expected and received counts, completeness, timeliness, blind spot, affected facilities and prior history. Scores, timing details and field masks are internal diagnostics. The richer local report is available through `python -m ml.inference.echo`. No extra browser or service endpoint was introduced.
- Without a ledger, Echo trusts the supplied aggregate counts. Missing reporting rows mean unknown coverage. It cannot infer individual submissions, field presence or precise delays from district totals. Partial field-level reports must be supplied through the ledger adapter to affect reliability.
- With a trusted local manifest, the pipeline verifies the simulation run, mode, district and facility references. Echo checks each day's totals, backlog when present, and missing facility set against the request. Mismatched ledgers make Echo and Pulse unavailable. The operator must pin the correct source version for the replay. Reload the service to switch manifests. Never let a client supply filesystem paths.
- The v1 district-day key uses local event date in Maharashtra. Deadlines, submissions, receipts, acceptances and cutoffs are UTC timestamps. A schedule slot is identified by run and report ID. Its facility must belong to the district and be operational on the event date. Optional facility columns operational_from and operational_to are inclusive. Upstream adapters must issue distinct IDs for distinct scheduled channels or periods and mark only eligible slots. Schedules and master data must be valid for the selected replay interval.
- Count only slots due at or before the cutoff. Ignore future event dates. Count a slot at most once using its greatest accepted revision number visible at cutoff. Identical ledger retries collapse at ingestion. Conflicting versions fail validation. Pending and rejected submissions never displace an earlier accepted revision. Acceptance of the selected revision determines punctuality, so late corrections can change a later snapshot. Earlier snapshots must be retained separately.
- A report stays missing until received. Received but unaccepted submissions are pending or rejected according to the visible ledger. A rejected record should have its effective receipt timestamp set when the rejection is known, since this adapter has no separate decision timestamp. Received in the v1 totals means accepted, not just transported. Explicit NIL is a distinct accepted report. An accepted non-NIL zero and a missing report are separate. No count is inferred from NIL status alone. Upstream ingestion verifies the actual NIL payload and deduplicates clinical episodes.
- Optional revision fields are field_completeness (0–1) and field_presence (a JSON object of expected field names mapped to booleans). Supply only applicable required fields for that channel or NIL form. A valid zero is present. For example, a lab mask with valid_tests true and positive_tests false scores 0.5. The adapter accepts only contract field names, never values or patient identifiers. It rejects inconsistent ratios. An absent mask and absent ratio mean unknown field completeness. A known fraction below 1 marks a non-NIL report partial.

## Measurements

Compute the following separately per facility and for all eligible slots pooled within each district-day. E is the number due, A the accepted count, and T the accepted count at or before the deadline. Every division by zero or an unknown denominator returns null.

| Quantity | Formula or rule |
|---|---|
| Completeness C | A / E. If E is positive and none were accepted, C = 0. |
| Timeliness L | T / A. Undefined when nothing is accepted. |
| On-time coverage O | T / E. |
| Backlog | E − A unresolved due slots. Supplied v1 backlog is retained when provided. |
| Field coverage F | Per-report present / required, then mean across accepted reports with known masks or ratios. Field rates average each named boolean over reports requiring that field. Field observation count records the available denominator. |
| Submission delay | max(0, submitted_at − due_at) in hours for visible submissions. |
| Acceptance delay | max(0, accepted_at − due_at) in hours. The mean includes on-time zeros. |
| Overdue age | cutoff − due_at in hours for unresolved slots. The maximum is null if no slot is outstanding. |
| Reliability | Weighted mean of C, L, O, F with weights 0.50, 0.15, 0.20, 0.15. Omit undefined components and divide by the sum of included weights. Return null if C is unknown. |

Healthy disease indicators cannot increase the reliability score. No illness features enter it. The affected facility list in ledger mode includes missing, late and below-threshold field coverage. Results without field data should be compared with other scores having similar component availability.

## History and decisions

Use the prior 28 calendar days at the current cutoff, excluding today, with at least seven defined daily completeness observations for a baseline. Compare today's C to the unweighted prior mean. A blind spot requires known reliability plus at least one of these conditions.

- C below 0.85, L below 0.80, F below 0.90 or reliability below 0.85.
- Completeness dropped at least 0.15 relative to the historical mean.
- A possible backlog spike. The observed case deviation is at least 2 and either 25% or more of accepted reports were late or a late earlier-event report was accepted on this local day. The latter requires ledger history covering the earlier event. This is a temporal association and does not assign case counts to individual reports.

For an identified gap, start at watch. Reliability below 0.70 gives high and below 0.45 gives critical. Increase one level at most if any contextual indicator is elevated, capped at critical. Indicators are a case deviation of at least 2, observed positivity of at least 0.20, or mean neighboring observed burden of at least 10 cases per 100,000. Stage 2 computes that burden using same-cutoff adjacency. Unknown indicators provide no corroboration. Elevated activity alone cannot create a reporting alert. The evidence flags indicate whether each threshold was met.

The first blind day opens an episode. Only a new peak severity escalates it. Other blind days continue it. Unknown coverage pauses the episode and breaks recovery. Two consecutive clear days resolve it. A stable key combines engine, mode, run, district, opening date and peak rank. `unique_notifications` filters repeats within a stream. Express owns persistent delivery and cross-process deduplication. Supply history covering the episode start and baseline. Truncation or later revisions can alter replayed state. For performance evaluation, freeze one result at each original cutoff.

## Pulse interaction

Pulse consumes Echo's internal daily context through the existing dependency registry. It never feeds scores back into Echo. Its ordinary quality gates still apply. A low-coverage or outstanding-backlog day can be screened when accepted observations exist, timeliness meets the Pulse minimum, case deviation is elevated, lab positivity corroborates the excess and no possible release spike is flagged. Both observed inputs must be present. Such a day is marked CORROBORATED_LOW_COVERAGE and excluded from later EWMA history. No scaling or imputation occurs. Missing cases or missing forest inputs remain unscored. A measured delay retains the LATE_REPORTS reason. A possible backlog spike has its own evidence flag. Unavailable history or reporting is never proof of recovery.

When both engines have usable data, their statuses are ok even if a blind spot exists. A partial Pulse result can still occur for an unscored district. Echo does not need a trained artifact. Global service readiness stays false while other engines remain unimplemented.

## Evaluation only

`ml/evaluation/echo.py` accepts separate evaluation labels after inference. Key them by run, district and date. Use a distinct failure ID per episode, None for known negatives and omit unlabeled dates. Never put truth in the operational manifest. Store disease episode labels separately from reporting-failure labels.

- Precision = TP / (TP + FP), recall = TP / (TP + FN), F1 = 2TP / (2TP + FP + FN). Unknown decisions are unscored. Report coverage and false-positive days by district and calendar month. An undefined denominator yields null.
- Detection delay is the first flagged day in a labeled failure minus its onset, in calendar days. Missed events are counted separately. No artificial delay is assigned to them.
- `compare_pulse` replays identical snapshots with the same pinned Pulse model, with and without Echo. Compare the number scored as well as metrics. A withheld score is not a negative.
- `stress` uses 100 expected slots with 95, 80, 60 or 40 accepted. Each case is run once with every receipt timely and once with floor(A/2) timely. Fields are unknown. `reliability_by_condition` groups observed score means and unknown counts by an offline scenario label.

## Smoke observations

The example uses two fictional districts, 42 mock training days per district and seven later snapshots. On 15 February 2023 district A had one of two reports accepted, on time, with complete fields. Reliability was 0.65. The observed 42 cases and 0.42 positivity remained eligible for Pulse review. District B had one of one accepted two hours late with one of two fields present. Reliability was 0.575. Pulse withheld the second score. See `reports/validation/echo_details.json` and `echo_disruption.json`. These tiny examples check logic only. They provide no validated real-world estimates or clinical thresholds.
