"""Pinned scoring policy and trusted offline model bundle."""
import tomllib
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

from pydantic import Field, PositiveFloat, PositiveInt, model_validator

from ml.common.core import ROOT, Contract, Ratio
from ml.common.inputs import Features

COLUMNS = ("case_count_input", "fever_input", "positivity_input", "season_sin", "season_cos")
BLOCKING_FLAGS = {"BACKLOG", "BACKLOG_SPIKE", "BACKLOG_RELEASE", "DELAYED_REPORT", "DELAYED_REPORTS"}


class Policy(Contract):
    count_window: int = Field(default=0, ge=0, le=7)
    alpha: Ratio = Field(gt=0)
    history_days: PositiveInt = Field(le=365)
    min_history: PositiveInt = Field(ge=2)
    max_gap_days: PositiveInt
    scale_floor: PositiveFloat
    min_completeness: Ratio
    min_timeliness: Ratio
    max_backlog_fraction: Ratio
    fixed_cases: PositiveInt
    rolling_sigma: PositiveFloat
    ewma_bounds: tuple[float, float]
    forest_bounds: tuple[Ratio, Ratio]
    ewma_weight: PositiveFloat
    forest_weight: PositiveFloat
    min_z: PositiveFloat
    immediate_z: PositiveFloat
    watch: Ratio = Field(gt=0)
    high: Ratio
    critical: Ratio
    persistence_days: PositiveInt
    clear_days: PositiveInt
    trees: PositiveInt
    max_samples: PositiveInt = Field(ge=2)
    min_normal_days: PositiveInt = Field(ge=2)

    @model_validator(mode="after")
    def ordered(self):
        if not self.watch < self.high < self.critical or self.min_z > self.immediate_z:
            raise ValueError("invalid severity or deviation thresholds")
        if self.min_history > self.history_days or self.max_gap_days > self.history_days:
            raise ValueError("invalid history bounds")
        if any(not 0 <= low < high for low, high in (self.ewma_bounds, self.forest_bounds)):
            raise ValueError("invalid normalization interval")
        return self

    @classmethod
    def load(cls, path: Path = ROOT / "configs/models/pulse.toml"):
        with path.open("rb") as stream:
            return cls(**tomllib.load(stream))


def vector(features: Features):
    if features.cases_missing or features.fever_missing or features.lab_missing:
        return None
    values = tuple(getattr(features, key) for key in COLUMNS)
    return None if None in values else values


@dataclass(frozen=True)
class PulseModel:
    run: str
    mode: str
    version: str
    feature_version: str
    config_version: str
    policy: Policy
    seed: int
    sklearn_version: str
    train_start: date
    train_end: date
    samples: dict[str, int]
    forests: dict[str, Any]
    columns: tuple[str, ...] = COLUMNS
