"""Recompute the two demo benchmarks without writing to the trained model folders."""
from datetime import date
import json

from ml.evaluation.horizon import compare, load_model, rolling_origins
from .precision import collect, evaluate, inputs, proc, settings, store


def main():
    detector, _ = store.load("pulse", "sim-ops-v3", settings.feature_version)
    days = collect(detector, inputs(), 2024, 2025)
    assert len(days) == 36 * 731
    pulse = {name: evaluate(days, rule) for name, rule in (
        ("all_candidates", [0, 0, 0]), ("high_priority", [0.8, 1, 5]))}
    config = settings.model_copy(update={"horizon_version": "sim-ops-v2"})
    model = load_model(config)
    results = compare(rolling_origins(
        model, proc / "features.parquet", date(2024, 1, 1), date(2025, 12, 31),
        settings=config, horizon=14, period=7, window=7))
    horizon = {k: v for k, v in results.items() if not k.startswith("district/")}
    print(json.dumps({"synthetic": True, "period": "2024-2025",
                      "pulse": pulse, "horizon": horizon}, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
