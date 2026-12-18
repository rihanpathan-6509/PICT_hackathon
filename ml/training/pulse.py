"""Offline-only fitting for an explicitly selected representative normal window."""
import argparse
from collections import defaultdict
from datetime import date
from pathlib import Path

from ml.common.artifacts import ArtifactStore
from ml.common.core import DataError, Settings, Version
from ml.common.inputs import Features
from ml.engines.pulse.model import BLOCKING_FLAGS, Policy, PulseModel, vector
from pipelines.feature_engineering.batch import validate_parquet
from pipelines.feature_engineering.district_day import FEATURE_VERSION


def train(path, normal_start, normal_end, version, training_manifest_ref, *,
          settings=None, policy=None):
    """The caller supplies an independently reviewed normal-only date interval."""
    import sklearn
    from pyarrow.parquet import ParquetFile
    from pydantic import TypeAdapter
    from sklearn.ensemble import IsolationForest
    from ml.common.inputs import FEATURE_ORDER

    settings = settings or Settings.load()
    policy = policy or Policy.load()
    TypeAdapter(Version).validate_python(version)
    if normal_start > normal_end or settings.feature_version != FEATURE_VERSION:
        raise DataError("invalid training window or feature version")
    if validate_parquet(path)["runs"] != 1:
        raise DataError("fit exactly one run per Pulse artifact")
    groups = defaultdict(list)
    seen, districts, contexts = set(), set(), set()
    with ParquetFile(path) as source:
        for batch in source.iter_batches(batch_size=4096):
            for row in batch.to_pylist():
                if not normal_start <= row["date"] <= normal_end:
                    continue
                contexts.add((row["simulation_run_id"], row["data_mode"], row["config_version"]))
                district = row["district_id"]
                districts.add(district)
                key = district, row["date"]
                if key in seen:
                    raise DataError("select one point-in-time cutoff per training day")
                seen.add(key)
                f = Features(**{k: row[k] for k in FEATURE_ORDER})
                values = vector(f)
                if (values is not None and f.reporting_completeness is not None
                        and f.reporting_completeness >= policy.min_completeness
                        and not BLOCKING_FLAGS.intersection(row["quality_flags"])):
                    groups[district].append((row["date"], values))
    if len(contexts) != 1:
        raise DataError("empty or mixed training context")
    run, mode, config = contexts.pop()
    if config != settings.config_version or mode not in ("mock", "simulation"):
        raise DataError("incompatible training context")
    if any(len(groups[d]) < policy.min_normal_days for d in districts):
        raise DataError("insufficient eligible normal days for at least one district")
    forests = {}
    for district in sorted(districts):
        matrix = [values for _, values in sorted(groups[district])]
        forests[district] = IsolationForest(
            n_estimators=policy.trees, max_samples=min(len(matrix), policy.max_samples),
            contamination="auto", n_jobs=1, random_state=settings.seed,
        ).fit(matrix)
    model = PulseModel(run, mode, version, FEATURE_VERSION, config, policy, settings.seed,
                       sklearn.__version__, normal_start, normal_end,
                       {d: len(groups[d]) for d in sorted(districts)}, forests)
    return ArtifactStore(settings.artifact_root).save(
        model, engine="pulse", model_version=version, feature_version=FEATURE_VERSION,
        training_manifest_ref=training_manifest_ref,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--features", type=Path, required=True)
    parser.add_argument("--normal-start", type=date.fromisoformat, required=True)
    parser.add_argument("--normal-end", type=date.fromisoformat, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--training-manifest-ref", required=True)
    parser.add_argument("--config", type=Path)
    args = parser.parse_args()
    artifact = train(args.features, args.normal_start, args.normal_end, args.version,
                     args.training_manifest_ref, policy=Policy.load(args.config) if args.config else None)
    print(artifact.model_dump_json(indent=2))


if __name__ == "__main__":
    main()
