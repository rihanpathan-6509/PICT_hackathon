"""One origin feature vector for all fourteen direct regressors."""
import math
import tomllib
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
from pydantic import Field, PositiveInt

from ml.common.core import Amount, Contract, Mode, Ratio, ROOT, Version
from ml.common.inputs import FEATURE_ORDER

DAY = timedelta(days=1)
LEADS = range(1, 15)
COLUMNS = tuple(k for k in FEATURE_ORDER if k not in ("cases_missing", "population"))
TARGET = "Reported district dengue cases by event day at local day close"


class Assumptions(Contract):
    mode: Mode
    reference: Version
    admission_rate: Ratio
    icu_share: Ratio | None
    general_los: PositiveInt
    icu_los: PositiveInt
    tests_per_case: Amount
    staff_per_bed: Amount
    supply_per_patient_day: Amount


class Policy(Contract):
    include_population: bool = False
    n_estimators: PositiveInt
    max_depth: PositiveInt
    learning_rate: float = Field(gt=0, le=1)
    min_child_weight: Amount
    min_fit: PositiveInt
    min_calibration: PositiveInt
    coverage: float = Field(gt=0, lt=1)
    min_reporting: Ratio
    low_reliability: Ratio
    resources: Assumptions | None = None

    @classmethod
    def load(cls, path=None):
        path = path or ROOT / "configs/models/horizon.toml"
        return cls(**tomllib.loads(path.read_text(encoding="utf-8")))


def columns(policy):
    # Previously serialized policies predate the optional population input.
    return COLUMNS + (("population",) if getattr(policy, "include_population", False) else ())


def vector(f, policy):
    if (f is None or f.cases_missing or f.case_count_input is None or f.cases_mean_7 is None
            or f.reporting_completeness is None or f.reporting_completeness <= 0
            or f.reporting_completeness < policy.min_reporting):
        return None
    values = f.model_dump()
    if f.fever_missing:
        values["fever_input"] = None
    if f.lab_missing:
        values["positivity_input"] = None
    return [values[k] for k in columns(policy)]


def radius(residuals, policy):
    rank = math.ceil((len(residuals) + 1) * policy.coverage)
    if len(residuals) < max(rank, policy.min_calibration):
        return None
    return float(sorted(abs(x) for x in residuals)[rank-1])


@dataclass
class Model:
    run: str
    mode: str
    version: str
    feature_version: str
    config_version: str
    library: str
    columns: tuple
    train_end: date
    validation_end: date
    policy: Policy
    seed: int
    districts: frozenset
    regressors: dict
    radii: dict
    counts: dict

    def predict(self, vectors, lead):
        raw = self.regressors[lead].predict(np.asarray(vectors, dtype=np.float32))
        if not np.isfinite(raw).all():
            raise ValueError("nonfinite model output")
        return np.maximum(raw, 0).tolist()

    def interval(self, value, lead):
        width = self.radii[lead]
        return (None, None) if width is None else (max(0., value-width), value+width)

    def importance(self, lead):
        scores = self.regressors[lead].feature_importances_
        return {k: float(v) for k, v in zip(self.columns, scores, strict=True)}

    def explain(self, vectors, leads):
        """Exact tree contributions in reported-case units before nonnegative clipping."""
        from xgboost import DMatrix
        matrix = DMatrix(np.asarray(vectors, dtype=np.float32), nthread=1)
        result = [{} for _ in vectors]
        for lead in leads:
            values = self.regressors[lead].get_booster().predict(matrix, pred_contribs=True)
            for row, contributions in zip(result, values, strict=True):
                ranked = sorted(zip(self.columns, map(float, contributions[:-1]), strict=True),
                                key=lambda item: -abs(item[1]))
                row[lead] = dict(base=float(contributions[-1]), strongest=dict(ranked[:3]),
                                 remaining=sum(v for _, v in ranked[3:]))
        return result
