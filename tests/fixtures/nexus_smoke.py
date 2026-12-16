"""Extend only a disposable copy of the Stage 3 fixture."""
import csv
import sys
from pathlib import Path

from tests.fixtures.pulse_smoke import fixture


def build(path):
    manifest = fixture(path, counts=(8, 9, 8, 42, 44, None, None, None, 8))
    for table in ("surveillance", "lab"):
        source = manifest.parent / f"{table}.csv"
        with source.open(newline="") as stream:
            rows = list(csv.reader(stream))
        for row in rows[1:]:
            if row[2] == "DEMO-D02" and row[3] in ("2023-02-16", "2023-02-17"):
                row[5:] = ["70", "145"] if table == "surveillance" else ["100", "70"]
        with source.open("w", newline="") as stream:
            csv.writer(stream).writerows(rows)
    return manifest


if __name__ == "__main__":
    print(build(Path(sys.argv[1])))
