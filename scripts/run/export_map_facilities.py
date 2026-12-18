"""Export only simulated hospitals and diagnostic labs for the local map."""
from pathlib import Path
import json
import pandas as pd

def export(dest):
    path = Path("data/raw/synthetic/01_healthcare_facilities/sim_001_v2/facilities.parquet")
    table = pd.read_parquet(path)
    subset = table[table.facility_type.str.contains("hospital|diagnostic_laboratory")]
    rows = []
    for f in subset.itertuples():
        assert f.identity_source == "synthetic_identity"
        assert 72 < f.longitude < 82 and 15 < f.latitude < 23
        rows.append([f.facility_id, f.facility_name.split(" [SYNTHETIC")[0],
                     "lab" if f.facility_type == "diagnostic_laboratory" else "hospital",
                     f.district_id, f.city_or_village, round(f.longitude,5), round(f.latitude,5),
                     str(f.operational_from), None if pd.isna(f.operational_to) else str(f.operational_to)])
    assert len(set(r[0] for r in rows)) == len(rows)
    dest.write_text(json.dumps(rows, separators=(",",":"), allow_nan=False), encoding="utf8")
    print(len(rows),dest)

if __name__ == "__main__":
    import sys
    export(Path(sys.argv[1] if len(sys.argv)>1 else "frontend/public/geography/demo-facilities.json"))
