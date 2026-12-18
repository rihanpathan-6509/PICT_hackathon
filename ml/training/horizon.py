"""Offline fit and calibration from point-in-time Stage 2 Parquet snapshots."""
import argparse
from collections import Counter
from datetime import date
from pathlib import Path

import numpy as np

from ml.common.artifacts import ArtifactStore
from ml.common.core import DataError, Settings, IST
from ml.common.inputs import Features, FEATURE_ORDER, Snapshot
from ml.engines.horizon.model import columns, DAY, LEADS, Model, Policy, vector, radius
from pipelines.feature_engineering.batch import validate_parquet
from pipelines.feature_engineering.district_day import FEATURE_VERSION


def load_rows(path, settings):
    from pyarrow.parquet import ParquetFile
    validate_parquet(path)
    rows, contexts = {}, set()
    with ParquetFile(path) as table:
        for batch in table.iter_batches(batch_size=4096):
            for r in batch.to_pylist():
                snap = Snapshot.model_validate({k: r[k] for k in Snapshot.model_fields})
                contexts.add((snap.simulation_run_id, snap.data_mode, r["source_version"], r["graph_version"]))
                if (len(contexts) != 1 or snap.feature_version != settings.feature_version
                        or snap.feature_version != FEATURE_VERSION or r["config_version"] != settings.config_version):
                    raise DataError("mixed or incompatible feature context")
                key = (r["date"], r["district_id"])
                if key in rows or snap.as_of_timestamp.astimezone(IST).time().isoformat()[:8] != "23:59:59":
                    raise DataError("expected unique district-day close snapshots")
                rows[key] = Features(**{k: r[k] for k in FEATURE_ORDER})
    if not rows or len({d for _, d in rows}) > 36:
        raise DataError("empty or oversized run")
    return contexts.pop()[:2], rows


def examples(rows, start, end, policy, horizon=14):
    """Purge the entire origin if any target date would leave the partition."""
    for (day, district), f in sorted(rows.items()):
        if not start <= day <= end - horizon*DAY:
            continue
        x = vector(f, policy)
        if x is None:
            continue
        for lead in range(1, horizon+1):
            target = rows.get((day + lead*DAY, district))
            if (target and not target.cases_missing and target.reporting_completeness
                    and target.case_count_input is not None):
                yield day, district, lead, x, target.case_count_input


def train(features, start, train_end, validation_end, version, manifest_ref, *,
          settings=None, policy=None):
    import xgboost as xgb
    settings = settings or Settings.load()
    policy = policy or Policy.load()
    if not start < train_end < validation_end:
        raise DataError("invalid partition order")
    (run, mode), rows = load_rows(features, settings)
    if validation_end > max(day for day, _ in rows):
        raise DataError("validation period not available")
    fit = {h: [] for h in LEADS}
    validation = {h: [] for h in LEADS}
    for lo, hi, groups in ((start, train_end, fit), (train_end+DAY, validation_end, validation)):
        for day, d, lead, x, y in examples(rows, lo, hi, policy):
            groups[lead].append((d, x, y))
    districts = set.intersection(*[
        {d for d, n in Counter(d for d, _, _ in sample).items() if n >= policy.min_fit}
        for sample in fit.values()])
    if not districts:
        raise DataError("insufficient complete training windows")
    model = Model(run, mode, version, settings.feature_version, settings.config_version,
                  xgb.__version__, columns(policy), train_end, validation_end, policy, settings.seed,
                  frozenset(districts), {}, {}, {})
    for lead in LEADS:
        training = [(x,y) for d,x,y in fit[lead] if d in districts]
        calibration = [(x,y) for d,x,y in validation[lead] if d in districts]
        if not calibration:
            raise DataError("empty calibration partition")
        reg = xgb.XGBRegressor(objective="reg:squarederror", tree_method="hist", n_jobs=1,
                               random_state=settings.seed, n_estimators=policy.n_estimators,
                               max_depth=policy.max_depth, learning_rate=policy.learning_rate,
                               min_child_weight=policy.min_child_weight)
        x, y = zip(*training)
        reg.fit(np.asarray(x, dtype=np.float32), np.asarray(y, dtype=np.float32))
        model.regressors[lead] = reg
        x, y = zip(*calibration)
        predictions = model.predict(x, lead)
        model.radii[lead] = radius(np.asarray(y) - predictions, policy)
        model.counts[lead] = (len(training), len(calibration))
    return ArtifactStore(settings.artifact_root).save(
        model, engine="horizon", model_version=version, feature_version=settings.feature_version,
        training_manifest_ref=manifest_ref)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--features", type=Path, required=True)
    for option in ("start", "train-end", "validation-end"):
        p.add_argument("--"+option, type=date.fromisoformat, required=True)
    p.add_argument("--version", required=True)
    p.add_argument("--manifest-ref", required=True)
    p.add_argument("--policy", type=Path)
    a = p.parse_args()
    print(train(a.features, a.start, a.train_end, a.validation_end, a.version,
                a.manifest_ref, policy=Policy.load(a.policy)).model_dump_json())


if __name__ == "__main__":
    main()
