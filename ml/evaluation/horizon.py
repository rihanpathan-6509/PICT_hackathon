"""Offline fixed-model rolling origins. Observations enter only after forecasting."""
import argparse
import json
import math
from collections import defaultdict
from datetime import date
from pathlib import Path
from statistics import fmean

from ml.baselines.horizon import baselines
from ml.common.core import DataError, Settings
from ml.engines.horizon.model import DAY
from ml.inference.horizon import load_model
from ml.training.horizon import examples, load_rows


def metrics(pairs):
    """Each row is (observed, predicted, lower, upper). Bias is forecast minus observed."""
    errors, intervals = [], []
    total = 0.
    for observed, predicted, lower, upper in pairs:
        if observed is None or predicted is None:
            continue
        if not all(math.isfinite(v) and v >= 0 for v in (observed, predicted)):
            raise ValueError("invalid observations")
        total += observed
        errors.append(predicted - observed)
        if lower is not None or upper is not None:
            if None in (lower, upper) or not 0 <= lower <= predicted <= upper < math.inf:
                raise ValueError("invalid interval")
            intervals.append((lower <= observed <= upper, upper - lower))
    return dict(n=len(errors), mae=fmean(map(abs, errors)) if errors else None,
                rmse=math.sqrt(fmean(e*e for e in errors)) if errors else None,
                bias=fmean(errors) if errors else None,
                wape=sum(map(abs, errors))/total if total else None,
                interval_n=len(intervals),
                coverage=fmean(x for x, _ in intervals) if intervals else None,
                width=fmean(x for _, x in intervals) if intervals else None)


def rolling_origins(model, path, start, end, *, horizon=14, settings=None, period=7, window=7):
    if horizon not in (7, 14) or start <= model.validation_end or end < start + horizon*DAY:
        raise DataError("test origins and targets must be wholly after calibration")
    settings = settings or Settings.load()
    context, rows = load_rows(path, settings)
    if (context != (model.run, model.mode) or settings.feature_version != model.feature_version
            or settings.config_version != model.config_version or end > max(d for d, _ in rows)):
        raise DataError("backtest context or range mismatch")
    history = defaultdict(dict)
    for (day, district), f in rows.items():
        if not f.cases_missing and f.reporting_completeness:
            history[district][day] = f.case_count_input
    # Batch by lead. Keep the target separate from each immutable origin vector.
    batches = defaultdict(list)
    for day, district, h, x, target in examples(rows, start, end, model.policy, horizon):
        if district in model.districts:
            batches[h].append((day, district, x, target))
    for h, group in sorted(batches.items()):
        forecasts = model.predict([x for _, _, x, _ in group], h)
        for (day, district, _, actual), forecast in zip(group, forecasts, strict=True):
            yield dict(simulation_run_id=model.run, district_id=district, origin=day,
                       target_date=day+h*DAY, lead=h, observed=actual, predicted=forecast,
                       interval=model.interval(forecast, h),
                       baselines=baselines(history[district], day, h, period, window))


def compare(rows):
    groups = defaultdict(list)
    for row in rows:
        actual = row["observed"]
        entry = (actual, row["predicted"], *row["interval"])
        groups["overall"].append(entry)
        groups[f"lead/{row['lead']}"].append(entry)
        groups[f"district/{row['district_id']}"].append(entry)
        for limit in (7, 14):
            if row["lead"] <= limit:
                groups[f"through/{limit}"].append(entry)
        for name, estimate in row["baselines"].items():
            if estimate is not None:
                groups["baseline/"+name].append((actual, estimate, None, None))
                groups["matched_model/"+name].append(entry)
    if not groups:
        raise DataError("no eligible observed targets")
    if "lead/14" not in groups:
        groups.pop("through/14", None)
    return {key: metrics(values) for key, values in groups.items()}


def resource_metrics(result, actuals):
    """Join observed outcomes by run, mode, district, day and resource type.

    Each actual is (demand, actual_capacity) in the corresponding point's units.
    Unknown outcomes do not contribute to errors or shortage classification.
    """
    errors, flags = defaultdict(list), defaultdict(list)
    for series in result.horizon.resource_forecasts:
        for p in series.forecasts:
            key = (result.simulation_run_id, result.data_mode, series.district_id,
                   p.target_date, p.resource_type)
            y, capacity = actuals.get(key, (None, None))
            errors[p.resource_type].append((y, p.projected_demand, None, None))
            if p.gap is not None and y is not None and capacity is not None:
                if not math.isfinite(capacity) or capacity < 0:
                    raise ValueError("invalid capacity")
                flags[p.resource_type].append((p.gap > 0) == (y > capacity))
    return {kind: dict(**metrics(pairs), shortage_n=len(flags[kind]),
                       shortage_accuracy=fmean(flags[kind]) if flags[kind] else None)
            for kind, pairs in errors.items()}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--features", required=True, type=Path)
    p.add_argument("--start", required=True, type=date.fromisoformat)
    p.add_argument("--end", required=True, type=date.fromisoformat)
    p.add_argument("--horizon", type=int, choices=(7, 14), default=14)
    p.add_argument("--period", type=int, default=7)
    p.add_argument("--window", type=int, default=7)
    args = p.parse_args()
    settings = Settings.load()
    model = load_model(settings)
    results = rolling_origins(model, args.features, args.start, args.end, settings=settings,
                              horizon=args.horizon, period=args.period, window=args.window)
    print(json.dumps(dict(run=model.run, mode=model.mode, version=model.version,
                          start=str(args.start), end=str(args.end), horizon=args.horizon,
                          metrics=compare(results)), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
