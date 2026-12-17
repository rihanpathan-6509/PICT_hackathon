"""Unfitted comparators. Missing history is never replaced by a forecast."""
from statistics import mean

from ml.engines.horizon.model import DAY


def baselines(history, origin, lead, period=7, window=7):
    if lead < 1 or period < 1 or window < 1:
        raise ValueError("positive lead, season and window required")
    recent = [history.get(origin - i*DAY) for i in range(window)]
    return {
        "persistence": history.get(origin),
        "moving_average": mean(recent) if None not in recent else None,
        "seasonal_naive": history.get(origin - ((-lead) % period)*DAY),
    }
