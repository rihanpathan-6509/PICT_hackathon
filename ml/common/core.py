"""Canonical contract values, configuration and shared process utilities."""
import logging
import os
import random
import tomllib
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal

import numpy as np
from pydantic import (
    AfterValidator, AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field,
    SecretStr, StrictFloat, StrictInt, StringConstraints,
)

ROOT = Path(__file__).resolve().parents[2]
IST = timezone(timedelta(hours=5, minutes=30))
Engine = Literal["echo", "pulse", "horizon", "nexus", "prism", "shield"]
Status = Literal["ok", "partial", "unavailable"]
Mode = Literal["mock", "simulation"]
Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")]
DistrictId = FacilityId = RunId = Identifier
Version = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")]
Count = Annotated[StrictInt, Field(ge=0)]
Ratio = Annotated[StrictFloat, Field(ge=0, le=1)]
Amount = Annotated[StrictFloat, Field(ge=0)]
HorizonDays = Literal[7, 14]


class FoundationError(Exception):
    """Base for errors safe to classify at the API boundary."""


class DataError(FoundationError):
    """Invalid source data or adapter configuration."""


class Unavailable(FoundationError):
    """A required dependency is missing or incompatible."""


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False,
                              revalidate_instances="always")


def _date(value):
    if type(value) is date:
        return value
    if isinstance(value, str) and len(value) == 10 and value[4] == value[7] == "-":
        return date.fromisoformat(value)
    raise ValueError("expected YYYY-MM-DD")


def _timestamp(value):
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and "T" in value:
        return datetime.fromisoformat(value)
    raise ValueError("expected an ISO timestamp with timezone")


def _utc(value: datetime) -> datetime:
    if value.utcoffset() != timedelta(0):
        raise ValueError("expected UTC")
    return value.astimezone(timezone.utc)


Day = Annotated[date, BeforeValidator(_date)]
EventDay = Annotated[Day, Field(ge=date(2016, 1, 1), le=date(2025, 12, 31))]
Timestamp = Annotated[AwareDatetime, BeforeValidator(_timestamp), AfterValidator(_utc)]


class Settings(Contract):
    feature_version: Version
    config_version: Version
    seed: Count = Field(le=2**32 - 1)
    artifact_root: Path
    pulse_version: Version | None = None
    echo_manifest: Path | None = None
    echo_policy: Path | None = None
    nexus_graph: Path | None = None
    horizon_version: Version | None = None
    horizon_capacity: Path | None = None
    prism_policy: Path | None = None
    token: SecretStr | None = Field(default=None, repr=False)
    allow_mock: bool = False
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    @classmethod
    def load(cls, path: Path | None = None):
        path = path or Path(os.getenv("EPIWATCH_CONFIG", ROOT / "configs/models/foundation.toml"))
        with path.open("rb") as stream:
            values = tomllib.load(stream)
        values["artifact_root"] = ROOT / os.getenv("EPIWATCH_ARTIFACT_ROOT", values["artifact_root"])
        return cls(**values, pulse_version=os.getenv("EPIWATCH_PULSE_VERSION") or None,
                   echo_manifest=os.getenv("EPIWATCH_ECHO_MANIFEST") or None,
                   echo_policy=os.getenv("EPIWATCH_ECHO_POLICY") or None,
                   nexus_graph=os.getenv("EPIWATCH_NEXUS_GRAPH") or None,
                   horizon_version=os.getenv("EPIWATCH_HORIZON_VERSION") or None,
                   horizon_capacity=os.getenv("EPIWATCH_HORIZON_CAPACITY") or None,
                   prism_policy=os.getenv("EPIWATCH_PRISM_POLICY") or None,
                   token=os.getenv("EPIWATCH_INTERNAL_TOKEN") or None,
                   allow_mock=os.getenv("EPIWATCH_ALLOW_MOCK", "false"),
                   log_level=os.getenv("EPIWATCH_LOG_LEVEL", "INFO"))


def logger(name: str) -> logging.Logger:
    return logging.getLogger(f"epiwatch.{name}")


def seed_everything(seed: int) -> np.random.Generator:
    """Call once per offline job. Pass seed explicitly as estimator random_state too."""
    random.seed(seed)
    np.random.seed(seed)
    return np.random.default_rng(seed)
