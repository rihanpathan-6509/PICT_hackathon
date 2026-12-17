"""Stage 4 mock ledger. Work only in a fresh temporary copy of the Pulse fixture."""
import csv
import json
import sys
from pathlib import Path

from tests.fixtures.pulse_smoke import fixture


def extend(root):
    root = Path(root)
    manifest = fixture(root)
    spec = json.loads(manifest.read_text())
    spec["source_version"] = "echo-smoke-v1"
    manifest.write_text(json.dumps(spec, indent=2))
    with (root / "facilities.csv").open("a") as f:
        f.write("F04,DEMO-D01\n")
    with (root / "schedule.csv").open("a") as f:
        f.write("run_demo,mock,DEMO-D01,2023-02-15,EXTRA,F04,2023-02-15T14:00:00Z,true\n")
    path = root / "revisions.csv"
    with path.open(newline="") as stream:
        reader = csv.DictReader(stream)
        fields = reader.fieldnames + ["field_presence"]
        records = list(reader)
    for r in records:
        partial = r["report_id"] == "R2_45"
        r["field_presence"] = json.dumps({"valid_tests": True, "positive_tests": not partial})
        if partial:
            r["accepted_at"] = "2023-02-15T16:00:00Z"
    with path.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(records)
    return manifest


if __name__ == "__main__":
    print(extend(sys.argv[1]))
