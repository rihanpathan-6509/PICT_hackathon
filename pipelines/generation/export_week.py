"""Export a compact replay kit for another trusted checkout. Never include labels or credentials."""
from datetime import date, timedelta
from pathlib import Path
from shutil import copy2
from sys import argv

import pandas as pd
import pyarrow.parquet as pq

from .prepare import proc, refs


def export(target):
    target.mkdir(parents=True, exist_ok=False)
    start = date(2024, 10, 21) - timedelta(days=55)
    end = date(2024, 10, 28)
    for src in (refs / "registry.parquet", refs / "adjacency.parquet",
                proc / "capacity.json", proc / "graph.json"):
        (target / src).parent.mkdir(parents=True, exist_ok=True)
        copy2(src, target / src)
    for engine, version in (("pulse", "sim-ops-v3"), ("horizon", "sim-ops-v2")):
        folder = Path("ml/artifacts") / engine / version
        (target / folder).mkdir(parents=True)
        for name in ("metadata.json", "model.joblib"):
            copy2(folder / name, target / folder / name)
    for source in (proc / "features.parquet", proc / "district_daily"):
        first, last = (start, end) if source.suffix else (pd.Timestamp(start), pd.Timestamp(end))
        table = pq.read_table(source, filters=[("date", ">=", first), ("date", "<=", last)])
        assert len(table) == 63 * 36, source
        out = target / source
        if not source.suffix:
            out.mkdir()
            out /= "week.parquet"
        pq.write_table(table, out, compression="zstd")
    print("Replay kit prepared in", target)


if __name__ == "__main__":
    if len(argv) != 2:
        raise SystemExit("Provide a new output directory")
    export(Path(argv[1]))
