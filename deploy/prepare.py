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
