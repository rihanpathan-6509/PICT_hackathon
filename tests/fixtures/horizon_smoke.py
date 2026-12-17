"""Build two fictional districts, 130 daily closes, and a dated capacity scenario."""
import csv
import json
from pathlib import Path

from tests.fixtures.pulse_smoke import DAY, START, NORMAL_DAYS, fixture

TRAIN_END = START + 64*DAY
VALID_END = START + 94*DAY
ORIGIN = START + 107*DAY
END = START + 129*DAY
A, B = "DEMO-D01", "DEMO-D02"


def count(i):
    if i == 96:
        return None
    if i == 101:
        return 0
    if i in (106, 107):
        return 55
    if 48 <= i <= 64:
        return 8 + min(i-48, 64-i)*3
    if 70 <= i < 82:
        return 12
    if i >= 108:
        return max(5, 48 - 4*(i-108))
    return 8 + (0, 1, 3, 5, 3, 1, 0)[i % 7]


def build(folder):
    manifest = fixture(folder, [count(i) for i in range(NORMAL_DAYS, 130)])
    root = manifest.parent
    for name in ("surveillance", "lab", "revisions", "resources", "weather"):
        path = root / (name+".csv")
        with path.open(newline="") as stream:
            rows = list(csv.reader(stream))
        if name in ("surveillance", "lab", "revisions"):
            for r in rows[1:]:
                if name == "revisions":
                    if r[2] == "R1_98":
                        r[4:7] = [f"{START+99*DAY}T12:00:00Z"]*3
                    if r[2] == "R1_101":
                        r[-1] = "true"
                elif r[2] == A and r[3] == str(START+98*DAY):
                    r[4] = f"{START+99*DAY}T12:00:00Z"
        else:
            for i in range(130):
                day = START + i*DAY
                for district in (A, B):
                    prefix = ["run_demo", "mock", district, str(day), f"{day}T12:00:00Z"]
                    if name == "weather":
                        rows.append(prefix + [i % 11, 25 + i % 4, 75])
                    else:
                        rows.append(prefix + ([20, 19, 4, 4, 24] if district == A else [80, 40, 6, 22, 150]))
        with path.open("w", newline="") as stream:
            csv.writer(stream).writerows(rows)
    plans = []
    for district in (A, B):
        plans.append(dict(simulation_run_id="run_demo", data_mode="mock", date=str(ORIGIN),
                          district_id=district, available_at=f"{ORIGIN}T13:00:00Z",
                          physical_beds=100, operational_beds=85, staffed_icu=4,
                          occupied_icu=3, dengue_icu=1, tests_per_day=24,
                          flows=[dict(date=str(ORIGIN + DAY), other_admissions=4,
                                      other_discharges=2, other_transfer_in=1, other_transfer_out=1),
                                 dict(date=str(ORIGIN + 2*DAY), ward="icu", dengue_transfer_in=1)]))
    with (root.parent / "capacity.json").open("x", encoding="utf-8") as out:
        json.dump(plans, out, indent=2)
    return manifest


if __name__ == "__main__":
    import sys
    print(build(Path(sys.argv[1])))
