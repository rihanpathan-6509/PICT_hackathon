"""Independent arithmetic for disease evidence, reporting and human review."""
from math import fsum, isclose, isfinite
from pathlib import Path
import tomllib

from pydantic import Field, model_validator

from ml.common.core import Amount, Contract, Ratio, ROOT, Version

CHANNELS = ("clinical", "laboratory", "spatial", "environmental")
BANDS = ("low", "watch", "high", "critical")
PRIORITIES = ("low", "medium", "high", "urgent")


class Policy(Contract):
    version: Version
    weights: tuple[Ratio, Ratio, Ratio, Ratio]
    minimum_weight: Ratio = Field(gt=0)
    positivity_bounds: tuple[Ratio, Ratio]
    rain_bounds_mm: tuple[Amount, Amount]
    humidity_bounds_pct: tuple[Amount, Amount]
    watch_factor: Ratio
    cluster_strength: tuple[Ratio, Ratio, Ratio, Ratio]
    bands: tuple[Amount, Amount, Amount]
    low_reliability: Ratio
    severe_reporting: Ratio
    growth_watch: Amount
    growth_high: Amount
    critical_gap_fraction: Ratio = Field(gt=0)

    @model_validator(mode="after")
    def validate_policy(self):
        if not isclose(fsum(self.weights), 1., abs_tol=1e-10) or not self.weights[0]:
            raise ValueError("weights must sum to one with positive clinical weight")
        if not 0 < self.bands[0] < self.bands[1] < self.bands[2] <= 100:
            raise ValueError("invalid index thresholds")
        if not 0 < self.severe_reporting < self.low_reliability or not 0 < self.growth_watch < self.growth_high:
            raise ValueError("invalid review thresholds")
        if self.cluster_strength[0] != 0 or tuple(sorted(self.cluster_strength)) != self.cluster_strength:
            raise ValueError("invalid spatial strength")
        if any(lo >= hi for lo, hi in (self.positivity_bounds, self.rain_bounds_mm,
                                      self.humidity_bounds_pct)) or self.humidity_bounds_pct[1] > 100:
            raise ValueError("invalid normalization bounds")
        return self

    @classmethod
    def load(cls, path=None):
        path = Path(path) if path else ROOT / "configs/models/prism.toml"
        with path.open("rb") as stream:
            return cls(**tomllib.load(stream))


def combine(values, policy):
    """Return the index, effective evidence mass, weighted points and missing channels."""
    if set(values) != set(CHANNELS):
        raise ValueError("unexpected evidence channels")
    weights = dict(zip(CHANNELS, policy.weights, strict=True))
    known = {k: v for k, v in values.items() if v is not None and weights[k]}
    if any(isinstance(v, bool) or not isfinite(v) or not 0 <= v <= 1 for v in known.values()):
        raise ValueError("normalized evidence required")
    mass = fsum(weights[k] for k in known)
    missing = [k for k in CHANNELS if weights[k] and k not in known]
    points = dict.fromkeys(CHANNELS)
    index = None
    if "clinical" in known and mass + 1e-12 >= policy.minimum_weight:
        points.update({k: 100 * weights[k] * v / mass for k, v in known.items()})
        index = round(min(100., fsum(points[k] for k in known)), 6)
    return index, mass, points, missing


def band(index, policy):
    return "unknown" if index is None else BANDS[sum(index >= cut for cut in policy.bands)]


def review(policy, category, *, candidate, reliability, blind, backlog, growth, pressure, watch):
    """A review can be urgent even where disease evidence is insufficient."""
    reasons = []
    rank = BANDS.index(category) if category in BANDS else 1
    if category == "unknown":
        reasons.append("VERIFY_INCOMPLETE_EVIDENCE")
    elif rank:
        reasons.append("REVIEW_DISEASE_SIGNAL")
    if candidate:
        rank = max(rank, 2)
        reasons.append("INVESTIGATE_PULSE_SIGNAL")
    if watch:
        rank = max(rank, 1)
        reasons.append("MONITOR_NEIGHBOURING_CLUSTER")
    if backlog or blind or reliability is None or reliability < policy.low_reliability:
        severe = reliability is not None and reliability < policy.severe_reporting
        rank = max(rank, 2 if severe or backlog else 1)
        reasons.append("CHECK_BACKLOG" if backlog else "VERIFY_REPORTING")
    if growth is not None and growth >= policy.growth_watch:
        rank = max(rank, 2 if growth >= policy.growth_high else 1)
        reasons.append("REVIEW_FORECAST_GROWTH")
    if pressure is not None and pressure > 0:
        rank = max(rank, 3 if pressure >= policy.critical_gap_fraction else 2)
        reasons.append("CHECK_RESOURCE_GAPS")
    return PRIORITIES[rank], reasons or ["ROUTINE_MONITORING"]
