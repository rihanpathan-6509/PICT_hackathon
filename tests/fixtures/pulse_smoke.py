"""Temporary extension of the two-district mock, with no evaluation labels."""
import csv
import json
import shutil
import sys
from datetime import date, timedelta
from pathlib import Path

START = date(2023, 1, 1)
END = date(2023, 2, 11)
DAY = timedelta(days=1)
NORMAL_DAYS = (END - START).days + 1


def fixture(root, counts=(8, 9, 8, 42, 44, 8, 7)):
    root = Path(root)
    shutil.copytree(Path(__file__).parent / "foundation", root)
    manifest = root / "manifest.json"
    metadata = json.loads(manifest.read_text())
    metadata["source_version"] = "pulse-smoke-v1"
    manifest.write_text(json.dumps(metadata, indent=2))
    tables = {k: [] for k in ("surveillance", "lab", "weather", "resources", "schedule", "revisions")}
    for i in range(NORMAL_DAYS + len(counts)):
        day = START + DAY * i
        for n in (1, 2):
            prefix = ["run_demo", "mock", f"DEMO-D0{n}", day]
            time = f"{day}T12:00:00Z"
            report_id = f"R{n}_{i}"
            count = (8 if n == 1 else 16) + (0, 1, -1, 0, 1, 0, -1)[i % 7]
            if n == 1 and i >= NORMAL_DAYS:
                count = counts[i - NORMAL_DAYS]
            tables["schedule"].append(prefix + [report_id, f"F0{n}", f"{day}T14:00:00Z", "true"])
            if count is None:
                continue
            tables["surveillance"].append(prefix + [time, count, count * 2 + 5])
            tables["lab"].append(prefix + [time, 100, count])
            tables["revisions"].append(["run_demo", "mock", report_id, 1, time, time, time,
                                        "accepted", "false"])
    for name, rows in tables.items():
        path = root / (name + ".csv")
        header = path.read_text().splitlines()[0]
        with path.open("w", newline="") as stream:
            stream.write(header + "\n")
            csv.writer(stream).writerows(rows)
    return manifest


if __name__ == "__main__":
    print(fixture(sys.argv[1]))
