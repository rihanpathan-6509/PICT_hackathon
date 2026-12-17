"""Small typed adapter boundary for trusted, pre-aggregated local sources."""
import csv
import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, StrictBool, StrictFloat, ValidationError, model_validator

from ml.common.core import (
    IST, Amount, Contract, Count, DataError, DistrictId, FacilityId, Identifier, Mode,
    Day, Ratio, RunId, Timestamp, Unavailable, Version,
)
from ml.common.inputs import Adjacency, DistrictDay, Resources


class District(Contract):
    district_id: DistrictId
    name: str = Field(min_length=1)
    population: Annotated[Count, Field(gt=0)] | None


class Facility(Contract):
    facility_id: FacilityId
    district_id: DistrictId
    operational_from: Day | None = None
    operational_to: Day | None = None

    @model_validator(mode="after")
    def active_dates(self):
        if self.operational_from and self.operational_to and self.operational_from > self.operational_to:
            raise ValueError("invalid facility dates")
        return self

    def active(self, day):
        return (not self.operational_from or day >= self.operational_from) and (
            not self.operational_to or day <= self.operational_to)


class Observed(DistrictDay):
    simulation_run_id: RunId
    data_mode: Mode
    available_at: Timestamp

    @model_validator(mode="after")
    def observed_by_release(self):
        if self.date > self.available_at.astimezone(IST).date():
            raise ValueError("release precedes observation")
        return self


class Surveillance(Observed):
    reported_cases: Count | None
    fever_cases: Count | None


class Lab(Observed):
    valid_tests: Count | None
    positive_tests: Count | None

    @model_validator(mode="after")
    def totals(self):
        if self.valid_tests is not None and self.positive_tests is not None:
            if self.positive_tests > self.valid_tests:
                raise ValueError("positives exceed valid tests")
        return self


class Weather(Observed):
    rainfall_mm: Amount | None
    temperature_c: StrictFloat | None
    humidity_pct: Annotated[Amount, Field(le=100)] | None


class Capacity(Observed, Resources):
    pass


class Schedule(DistrictDay):
    simulation_run_id: RunId
    data_mode: Mode
    report_id: Identifier
    facility_id: FacilityId
    due_at: Timestamp
    eligible: StrictBool


class Revision(Contract):
    simulation_run_id: RunId
    data_mode: Mode
    report_id: Identifier
    revision: Count
    submitted_at: Timestamp
    received_at: Timestamp
    accepted_at: Timestamp | None
    acceptance_status: Literal["accepted", "pending", "rejected"]
    is_nil: StrictBool
    field_completeness: Ratio | None = None
    field_presence: dict[Identifier, StrictBool] | None = None

    @property
    def coverage(self):
        if self.field_presence:
            return sum(self.field_presence.values()) / len(self.field_presence)
        return self.field_completeness

    @model_validator(mode="after")
    def lifecycle(self):
        if self.field_presence is not None:
            allowed = {"fever_visits", "suspected_dengue_visits", "admissions", "discharges",
                       "test_order_id", "confirmation_event_id", "valid_tests", "positive_tests",
                       "staffed_beds", "occupied_beds", "dengue_occupied_beds", "stock_units"}
            if not self.field_presence or set(self.field_presence) - allowed:
                raise ValueError("invalid field mask")
            if self.field_completeness is not None and abs(self.coverage - self.field_completeness) > 1e-6:
                raise ValueError("field mask and completeness conflict")
        if (self.acceptance_status == "accepted") != (self.accepted_at is not None):
            raise ValueError("inconsistent acceptance")
        if self.received_at < self.submitted_at or (
            self.accepted_at is not None and self.accepted_at < self.received_at
        ):
            raise ValueError("report timestamps out of order")
        return self


TABLES = {
    "districts": District, "facilities": Facility, "adjacency": Adjacency,
    "surveillance": Surveillance, "lab": Lab, "weather": Weather,
    "resources": Capacity, "schedule": Schedule, "revisions": Revision,
}


class Adapter(Contract):
    file: str
    columns: dict[str, str] = Field(default_factory=dict)
    delimiter: str = Field(default=",", min_length=1, max_length=1)


class Manifest(Contract):
    source_version: Version
    graph_version: Version
    data_mode: Mode
    simulation_run_id: RunId
    tables: dict[str, Adapter]

    @model_validator(mode="after")
    def complete(self):
        if set(self.tables) != set(TABLES):
            raise ValueError("expected only the operational source tables")
        return self


def _rows(path: Path, spec: Adapter):
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.reader(stream, delimiter=spec.delimiter, strict=True)
            yield next(reader, [])
            for row in reader:
                if row:  # Ignore blank lines, but validate rows containing empty fields.
                    yield row
    elif path.suffix.lower() == ".parquet":
        try:
            from pyarrow.parquet import ParquetFile
        except ImportError as exc:
            raise Unavailable("Parquet requires pyarrow") from exc
        with ParquetFile(path) as source:
            names = source.schema_arrow.names
            yield names
            for batch in source.iter_batches(batch_size=4096):
                for row in batch.to_pylist():
                    yield [row[n] for n in names]
    else:
        raise DataError("expected CSV or Parquet")


def _decode(field, value):
    if not isinstance(value, str):
        return value
    if value in ("", "null"):
        return None
    if field.endswith(("_id", "_at")) or field in (
        "name", "date", "data_mode", "acceptance_status", "operational_from", "operational_to"
    ):
        return value
    return json.loads(value)


def load_table(root: Path, name: str, spec: Adapter):
    """Yield validated rows. No arbitrary columns, path escapes or label tables."""
    schema = TABLES.get(name)
    path = (root / spec.file).resolve()
    if not schema or not path.is_relative_to(root.resolve()) or not path.is_file():
        raise DataError(f"{name}: unknown table or invalid local path")
    if any(marker in path.relative_to(root.resolve()).as_posix().lower()
           for marker in ("ground_truth", "evaluation_only", "shared_simulation_state", "labels")):
        raise DataError(f"{name}: restricted source")
    index = 1
    rows = _rows(path, spec)
    try:
        header = next(rows)
        fields = [spec.columns.get(key, key) for key in header]
        if (set(spec.columns) - set(header) or len(set(fields)) != len(fields)
                or any(part in col.lower() for col in header
                       for part in ("ground_truth", "outbreak", "label", "latent_state"))
                or set(fields) - set(schema.model_fields)
                or any(f.is_required() and k not in fields for k, f in schema.model_fields.items())):
            raise DataError(f"{name}: columns do not match adapter")
        for index, row in enumerate(rows, 2):
            yield schema.model_validate({k: _decode(k, v) for k, v in zip(fields, row, strict=True)})
    except (ValueError, OSError, csv.Error, TypeError) as exc:
        raise DataError(f"{name}: invalid source row {index}") from exc
    finally:
        rows.close()


def read_manifest(manifest_path: Path):
    try:
        manifest = Manifest.model_validate_json(manifest_path.read_bytes())
    except (OSError, ValidationError) as exc:
        raise DataError("invalid operational manifest") from exc
    return manifest


def load_sources(manifest_path: Path, snapshot):
    manifest = read_manifest(manifest_path)
    if (manifest.data_mode, manifest.simulation_run_id) != (snapshot.data_mode, snapshot.simulation_run_id):
        raise DataError("manifest belongs to another mode or run")
    return {name: tuple(load_table(manifest_path.parent, name, spec))
            for name, spec in manifest.tables.items()}
