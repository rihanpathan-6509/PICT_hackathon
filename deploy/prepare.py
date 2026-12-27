"""Generate both dated requests without fitting or running the ML models."""
from datetime import date
import json
import pandas as pd
from pipelines.generation.check_engines import snapshots
from pipelines.generation.prepare import refs, proc

for day, filename in [(date(2024,10,21),"replay_request.json"), (date(2024,10,22),"following_request.json")]:
    _, req, _, _ = next(snapshots(day, requests_only=True))
    (proc / filename).write_text(req.model_dump_json(),encoding="utf-8")
names = pd.read_parquet(refs / "registry.parquet").set_index("district_id").district_name.to_dict()
(proc / "district_names.json").write_text(json.dumps(names),encoding="utf-8")

# The hosted simulation has only these two origins. Keep every matching revision
# and all its forward flows, while leaving the verified source file untouched.
days = {"2024-10-21", "2024-10-22"}
plans = json.loads((proc / "capacity.json").read_text(encoding="utf-8"))
hosted = [plan for plan in plans if plan["date"] in days]
if not hosted:
    raise RuntimeError("No capacity records for hosted simulation")
(proc / "capacity_hosted.json").write_text(json.dumps(hosted, separators=(",", ":")), encoding="utf-8")
print(f"Hosted capacity records: {len(hosted)} of {len(plans)}", flush=True)
