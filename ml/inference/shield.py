"""Bounded, process-local pins. No command can substitute new evidence."""
import argparse
import csv
import json
from hashlib import sha256
from pathlib import Path
from pydantic import TypeAdapter

from ml.common.core import DistrictId, HorizonDays, Identifier, Settings, Timestamp
from ml.common.inputs import InferenceRequest
from ml.engines.shield.engine import ADDITIONS
from ml.engines.shield.planning import Limit, investigations
from ml.evaluation.shield import compare
from ml.inference.pulse import pulse_registry
from collections import OrderedDict
from threading import Lock

from ml.common.core import Unavailable
from ml.common.inputs import AllocateRequest, DemandEvidence, ScenarioEvidence


def wire(point):
    """Public Express v1 uses identifiers for resource types and units."""
    kind = {"medical_staff":"staff", "supply_stock":"stock_units"}.get(point.resource_type,point.resource_type)
    return point.model_copy(update=dict(resource_type=kind, unit=point.unit.replace(" ","_").replace("/","_per_")))


def project_wire(result):
    if result.data_mode != "simulation":
        return result
    rows = tuple(r.model_copy(update={"forecasts":tuple(map(wire,r.forecasts))})
                 for r in result.horizon.resource_forecasts)
    return result.model_copy(update={"horizon":result.horizon.model_copy(update={"resource_forecasts":rows})})


class Pins:
    def __init__(self):
        self.lock = Lock()
        self.entries = OrderedDict()

    def publish(self, request, outcome):
        if outcome.status.status == "unavailable" or not outcome.context:
            return
        key = request.simulation_run_id, request.inference_run_id
        snapshot, = outcome.context
        digest = sha256(request.model_dump_json(exclude={"horizon_days"}).encode()).digest()
        item = (request.data_mode, snapshot, digest, request.horizon_days)
        with self.lock:
            previous = self.entries.get(key)
            if previous and previous != item:
                _, old, fingerprint, days = previous
                if fingerprint != digest or days == request.horizon_days or old.policy != snapshot.policy:
                    raise ValueError("conflicting pin")
                def prefix(snap):
                    return tuple(tuple(p for p in getattr(row, attr)
                                       if (p.target_date - snap.origin).days <= 7)
                                 for rows, attr in ((snap.forecasts.case_forecasts, "points"),
                                                    (snap.forecasts.resource_forecasts, "forecasts"))
                                 for row in rows)
                if prefix(old) != prefix(snapshot):
                    raise ValueError("conflicting forecasts")
                if days > request.horizon_days:
                    item = previous
            self.entries[key] = item
            self.entries.move_to_end(key)
            while len(self.entries) > snapshot.policy.cache_size:
                self.entries.popitem(last=False)

    def run(self, body):
        with self.lock:
            item = self.entries.get((body.simulation_run_id,body.inference_run_id))
        if not item:
            raise Unavailable("unknown snapshot")
        mode, snapshot, _, _ = item
        if body.data_mode is not None and body.data_mode != mode:
            raise Unavailable("mode mismatch")
        convert = wire if mode == "simulation" else lambda p:p
        if isinstance(body, AllocateRequest):
            if body.evidence:
                expected = snapshot.demands(body.resource_type)
                actual = {r.district_id:r for r in body.evidence if isinstance(r,DemandEvidence)}
                if len(actual)!=len(body.evidence) or actual.keys()!=expected.keys() or any(
                    (actual[d].gap, actual[d].unit, actual[d].target_date) !=
                    (p.gap, convert(p).unit, p.target_date) for d,p in expected.items()):
                    raise ValueError("allocation evidence mismatch")
            return snapshot.plan(body.resource_type, body.available_units, body.minimum_reserve)
        if body.evidence:
            if not isinstance(body.evidence, ScenarioEvidence):
                raise ValueError("expected pinned forecasts")
            _, rows = snapshot.window(body.district_id,body.horizon_days)
            def ordered(points):
                return [p.model_dump() for p in sorted(points,key=lambda p:(p.target_date,p.resource_type))]
            if ordered(body.evidence.forecasts) != ordered(map(convert,rows)):
                raise ValueError("scenario evidence mismatch")
        return snapshot.simulate(body.district_id,body.horizon_days,body.assumptions)


class Plan(AllocateRequest):
    district_id: DistrictId
    horizon_days: HorizonDays
    assumptions: dict[Identifier, float]
    limits: dict[DistrictId, Limit]
    teams: dict[Identifier, tuple[DistrictId, ...]]


def interventions(path, req, district):
    latest = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.DictReader(stream)
        if rows.fieldnames != ["simulation_run_id","data_mode","district_id","available_at","parameter","value"]:
            raise ValueError("invalid intervention columns")
        for row in rows:
            if (row["simulation_run_id"], row["data_mode"], row["district_id"]) != (
                    req.simulation_run_id, req.data_mode, district):
                continue
            stamp = TypeAdapter(Timestamp).validate_python(row["available_at"])
            if stamp > req.as_of_timestamp:
                continue
            key = row["parameter"]
            if key not in ADDITIONS and key != "case_multiplier":
                raise ValueError("unknown intervention")
            value = float(row["value"])
            if key in latest and stamp == latest[key][0] and value != latest[key][1]:
                raise ValueError("conflicting interventions")
            if key not in latest or stamp > latest[key][0]:
                latest[key] = stamp, value
    return {k:v for k, (_,v) in latest.items()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--interventions", type=Path)
    args = parser.parse_args()
    settings = Settings.load()
    req = InferenceRequest.model_validate_json(args.request.read_bytes())
    plan = Plan.model_validate_json(args.plan.read_bytes())
    if (plan.evidence or any(getattr(plan,k) != getattr(req,k) for k in
            ("simulation_run_id","inference_run_id","data_mode")) or
            (req.data_mode == "mock" and not settings.allow_mock) or
            (req.feature_version,req.config_version) != (settings.feature_version,settings.config_version)):
        parser.error("invalid scope, version or mode")
    result, outcomes = pulse_registry(settings).infer_with_context(req)
    if not outcomes["shield"].context:
        parser.error("planning inputs unavailable")
    snap, = outcomes["shield"].context
    params = interventions(args.interventions,req,plan.district_id) if args.interventions else {}
    inputs = plan.resource_type, plan.available_units, plan.minimum_reserve, plan.limits
    base, proposal = snap.plan(*inputs, baseline=True), snap.plan(*inputs)
    output = dict(plan=plan.model_dump(mode="json"), versions=result.model_versions,
                  as_of=req.as_of_timestamp.isoformat(), proportional=base.model_dump(),
                  proposal=proposal.model_dump(), comparison=compare(base,proposal,snap.risks,snap.policy),
                  investigations=investigations(snap.risks,plan.teams),
                  scenario=snap.simulate(plan.district_id,plan.horizon_days,params | plan.assumptions))
    print(json.dumps(output, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
