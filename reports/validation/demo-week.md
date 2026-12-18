# EpiWatch simulation validation

## Seven-day offline replay

The compact kit supplied all 36 districts each day from 22 to 28 October 2024. Forecasts were available for 36 districts on the 22nd and 35 on each following day. Insufficient data affected Washim on the 23rd, Mumbai Suburban on the 24th, 25th and 27th, and Mumbai City on the 26th and 28th. Missing forecasts stay unavailable. This check covers offline computation only.

## Historical backtest

These are exploratory results on synthetic data. Thresholds were selected using 2023 and the 2024–25 period was reviewed during development. Independent real-world performance remains unknown.

Run `python -m pipelines.generation.verify_demo_metrics` from the project root with the full processed simulation, event labels and frozen model artifacts. The compact kit has only 63 days. See [aggregate results](demo-week.json).

### Pulse sim-ops-v3

The standalone detector was evaluated before Echo corroboration across 26,316 district-days (36 districts over 731 days). Precision counts true alert days among alert days. Event recall counts simulated events detected at least once among 41 events. Multiple alerts may belong to one event.

| Selection | Alert-day precision | False alert days | Event recall | Median delay after onset |
|---|---:|---:|---:|---:|
| All candidates | 247/423 (58.39%) | 176 | 40/41 (97.56%) | 8 days |
| High priority | 163/200 (81.50%) | 37 | 37/41 (90.24%) | 9 days |

High priority requires a score of at least 0.8, at least one reported case today and lab positivity above zero on at least five of the last seven days. Filtering reduced false alerts but missed three additional events. These results do not demonstrate advance warning.

### Horizon sim-ops-v2

Rolling forecasts used 14 daily horizons, period 7 and window 7. Across 346,007 eligible forecast and target pairs, mean absolute error was 0.66683 cases, root mean square error was 1.07159 and bias was −0.08553. Day 7 and day 14 mean absolute errors were 0.6680 and 0.67119. Prediction intervals covered 92.02% of observations. Weighted absolute percentage error was high at 92.91%, so the small absolute errors should be interpreted cautiously.

Matched baseline mean absolute errors were 0.79658 for persistence, 0.70596 for moving average and 0.81029 for seasonal naive. Overall model metrics reproduced the saved results. The saved moving average and seasonal naive comparisons were 0.706514 and 0.810746, with different matched model errors. The cause remains unverified. Use the linked rerun for comparisons.
