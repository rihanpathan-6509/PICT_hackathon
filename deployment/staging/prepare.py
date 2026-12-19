"""Write the versioned initial snapshot and week read by the hosted demo."""
from datetime import date
import json
from pathlib import Path
import pandas as pd
from pipelines.generation.check_engines import refs, reporting_week, snapshot_inputs

def main():
    _, request = next(snapshot_inputs(date(2024, 10, 21)))
    names = pd.read_parquet(refs / 'registry.parquet').set_index('district_id').district_name.to_dict()
    days = reporting_week()
    if len(names) != 36 or len(days) != 7:
        raise ValueError("Expected 36 districts and seven replay days")
    target = Path('/replay/week.json')
    tmp = target.with_suffix('.tmp')
    tmp.write_text(json.dumps(dict(input=request.model_dump(mode='json'), names=names, week=days), allow_nan=False))
    tmp.replace(target)
    print("Prepared 36 districts and seven days")

if __name__ == '__main__':
    main()
