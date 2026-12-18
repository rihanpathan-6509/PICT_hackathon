"""Offline feature CLI. This creates no public endpoints."""
import argparse
import json
from datetime import date
from pathlib import Path

from .batch import audit_columnar, batch_rows, daily_cutoffs, validate_parquet, write_parquet
from .district_day import FeaturePipeline


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    batch = commands.add_parser("batch")
    batch.add_argument("--manifest", type=Path, action="append", required=True)
    batch.add_argument("--start", type=date.fromisoformat, required=True)
    batch.add_argument("--end", type=date.fromisoformat, required=True)
    batch.add_argument("--output", type=Path, required=True)
    batch.add_argument("--csv", type=Path)
    batch.add_argument("--audit", action="store_true")
    infer = commands.add_parser("snapshot")
    infer.add_argument("--manifest", type=Path, required=True)
    infer.add_argument("--cutoff", required=True)
    infer.add_argument("--inference-run-id", required=True)
    infer.add_argument("--snapshot-version", required=True)
    infer.add_argument("--horizon-days", type=int, choices=[7, 14], default=7)
    args = parser.parse_args()
    if args.command == "batch":
        rows = batch_rows(args.manifest, daily_cutoffs(args.start, args.end))
        write_parquet(rows, args.output)
        report = validate_parquet(args.output, args.csv)
        if args.audit:
            if audit_columnar(args.output) != report["nulls"]:
                raise ValueError("columnar profiles disagree")
            report["columnar_audit"] = "passed"
        print(json.dumps(report, indent=2))
    else:
        pipeline = FeaturePipeline(args.manifest)
        snapshot = pipeline.snapshot(args.cutoff, args.inference_run_id)
        print(pipeline.request(snapshot, args.snapshot_version, args.horizon_days).model_dump_json())


if __name__ == "__main__":
    main()
