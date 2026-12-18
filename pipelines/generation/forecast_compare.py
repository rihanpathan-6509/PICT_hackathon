"""Compare fixed Horizon versions on identical simulated district-day targets."""
from collections import defaultdict
from datetime import date
from hashlib import sha256
import json

from ml.common.core import Settings
from ml.evaluation.horizon import metrics
from ml.inference.horizon import load_model
from ml.training.horizon import examples, load_rows
from .prepare import proc


def summarize(model, rows):
    batches = defaultdict(list)
    targets = sha256()
    for day, district, lead, x, y in examples(rows, date(2024,1,1), date(2025,12,31), model.policy):
        if district in model.districts:
            targets.update(f'{day}|{district}|{lead}|{y}\n'.encode())
            batches[lead].append((district, x, y))
    if not batches:
        raise ValueError('No eligible forecasts')
    groups = defaultdict(list)
    for lead, batch in batches.items():
        ids, vectors, actual = zip(*batch)
        for district, y, prediction in zip(ids, actual, model.predict(vectors, lead), strict=True):
            item = (y, prediction, *model.interval(prediction, lead))
            groups['overall'].append(item)
            groups['week1' if lead <= 7 else 'week2'].append(item)
            groups['zero' if y == 0 else '1-4' if y < 5 else '5+'].append(item)
            groups['district/' + district].append(item)
    return targets.digest(), {name: metrics(items) for name, items in groups.items()}


def main():
    settings = Settings.load()
    context, rows = load_rows(proc / 'features.parquet', settings)
    report = {}
    for version in ('sim-ops-v2', 'sim-ops-v3'):
        model = load_model(settings.model_copy(update={'horizon_version': version}))
        assert (model.run, model.mode) == context
        assert model.validation_end == date(2023, 12, 31)
        if report:
            assert model.districts == districts
            assert model.policy.min_reporting == minimum
        districts, minimum = model.districts, model.policy.min_reporting
        digest, summary = summarize(model, rows)
        if report and digest != previous:
            raise ValueError('Forecast versions evaluated different targets')
        previous = digest
        report[version] = summary
        print(version, report[version]['overall'], report[version]['5+'], flush=True)
    (proc / 'forecast_comparison.json').write_text(json.dumps(report, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
