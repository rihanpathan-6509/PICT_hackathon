"""Point-in-time training rows and bounded, typed Parquet output."""
import csv
import hashlib
from datetime import datetime, time, timezone
from pathlib import Path

from ml.common.core import IST, DataError
from ml.common.inputs import FEATURE_ORDER
from .district_day import DAY, FeaturePipeline


def daily_cutoffs(start, end):
    """Inclusive IST calendar range, cut at the final microsecond of each day."""
    if start > end or start.year < 2016 or end.year > 2025:
        raise DataError("invalid local date range")
    for offset in range((end - start).days + 1):
        yield datetime.combine(start + offset * DAY, time.max, IST).astimezone(timezone.utc)


def batch_rows(manifests, cutoffs):
    """Iterate runs independently. Never emit older rows from a later snapshot."""
    times = tuple(cutoffs)
    if not times:
        raise DataError("empty cutoff list")
    runs = set()
    for path in manifests:
        pipeline = FeaturePipeline(Path(path))
        manifest = pipeline.manifest
        run = manifest.simulation_run_id
        if run in runs:
            raise DataError("duplicate run manifest")
        runs.add(run)
        for cutoff in times:
            instant = pipeline.snapshot(cutoff, "check").as_of_timestamp
            if pipeline.cutoff is not None and instant <= pipeline.cutoff:
                raise DataError("batch cutoffs must strictly increase")
            identity = (run, manifest.data_mode, manifest.source_version, manifest.graph_version,
                        pipeline.settings.config_version, pipeline.settings.feature_version, instant.isoformat())
            ref = hashlib.sha256("|".join(identity).encode()).hexdigest()[:24]
            snapshot = pipeline.snapshot(instant, f"batch_{ref}")
            for row in pipeline.origin_rows(snapshot):
                yield {
                    **snapshot.model_dump(), "source_version": manifest.source_version,
                    "graph_version": manifest.graph_version, "config_version": pipeline.settings.config_version,
                    "district_id": row.district_id, "date": row.date,
                    "quality_flags": list(row.quality_flags), **row.features.model_dump(),
                }
        del pipeline


def feature_schema():
    import pyarrow as pa

    integers = {"case_count_input", "fever_input", "cases_lag_1", "cases_lag_7", "population"}
    flags = {"cases_missing", "fever_missing", "lab_missing"}
    metadata = [
        ("simulation_run_id", pa.string()), ("inference_run_id", pa.string()),
        ("as_of_timestamp", pa.timestamp("us", tz="UTC")), ("data_mode", pa.string()),
        ("feature_version", pa.string()), ("source_version", pa.string()),
        ("graph_version", pa.string()), ("config_version", pa.string()), ("district_id", pa.string()),
        ("date", pa.date32()), ("quality_flags", pa.list_(pa.string())),
    ]
    fields = [pa.field(key, dtype, nullable=False) for key, dtype in metadata]
    for name in FEATURE_ORDER:
        dtype = pa.int8() if name in flags else pa.int64() if name in integers else pa.float64()
        fields.append(pa.field(name, dtype, nullable=name not in flags))
    return pa.schema(fields)


def write_parquet(rows, output: Path, batch_size=4096):
    """Exclusive creation. On failure remove only the unfinished file created here."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    schema = feature_schema()
    output.parent.mkdir(parents=True, exist_ok=True)
    buffer = []
    count = 0
    with output.open("xb") as stream:
        try:
            with pq.ParquetWriter(stream, schema, compression="zstd") as writer:
                for row in rows:
                    if set(row) != set(schema.names):
                        raise DataError("unexpected export columns")
                    buffer.append(row)
                    count += 1
                    if len(buffer) == batch_size:
                        writer.write_table(pa.Table.from_pylist(buffer, schema=schema))
                        buffer.clear()
                if buffer:
                    writer.write_table(pa.Table.from_pylist(buffer, schema=schema))
                if not count:
                    raise DataError("empty feature table")
        except Exception:
            stream.close()
            output.unlink()
            raise
    return count


def validate_parquet(path: Path, csv_path: Path | None = None):
    """Scan exported rows in bounded batches and optionally emit a readable CSV."""
    from collections import Counter
    from contextlib import ExitStack
    from pyarrow.parquet import ParquetFile
    from ml.common.inputs import Features
    from .district_day import FEATURE_VERSION

    nulls = Counter()
    complete = count = 0
    runs = set()
    current = last = None
    with ExitStack() as stack:
        source = stack.enter_context(ParquetFile(path))
        if not source.schema_arrow.equals(feature_schema()):
            raise DataError("feature table schema mismatch")
        if csv_path:
            writer = csv.DictWriter(stack.enter_context(csv_path.open("x", newline="", encoding="utf8")),
                                    fieldnames=source.schema_arrow.names)
            writer.writeheader()
        for batch in source.iter_batches(batch_size=4096):
            for row in batch.to_pylist():
                run = row["simulation_run_id"]
                if run != current:
                    if run in runs:
                        raise DataError("noncontiguous run")
                    runs.add(run)
                    current, last = run, None
                key = row["as_of_timestamp"], row["district_id"]
                if last is not None and key <= last:
                    raise DataError("duplicate or unsorted snapshot key")
                last = key
                if row["date"] != key[0].astimezone(IST).date() or row["feature_version"] != FEATURE_VERSION:
                    raise DataError("invalid origin or feature version")
                features = {name: row[name] for name in FEATURE_ORDER}
                Features.model_validate(features)
                nulls.update(k for k, v in features.items() if v is None)
                count += 1
                complete += int(None not in features.values())
                if csv_path:
                    writer.writerow(row | {"quality_flags": "|".join(row["quality_flags"]),
                                            "as_of_timestamp": key[0].isoformat()})
    if not count:
        raise DataError("no exported rows")
    return dict(rows=count, runs=len(runs), complete_rows=complete, feature_count=len(FEATURE_ORDER),
                nulls={name: nulls[name] for name in FEATURE_ORDER})


def audit_columnar(path: Path):
    """Optional independent DuckDB key check and Polars lazy null profile."""
    import duckdb
    import polars as pl

    with duckdb.connect(":memory:") as con:
        duplicate = con.execute("""
            SELECT 1 FROM read_parquet(?)
            GROUP BY simulation_run_id, district_id, date, as_of_timestamp
            HAVING count(*) > 1 LIMIT 1
        """, [str(path)]).fetchone()
    if duplicate:
        raise DataError("duplicate feature key")
    return pl.scan_parquet(str(path)).select(pl.col(list(FEATURE_ORDER)).null_count()).collect().row(0, named=True)
