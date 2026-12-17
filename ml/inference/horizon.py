"""Load Horizon once and run a district or batch using a private v1 request."""
import argparse
import json
import math
from pathlib import Path

from ml.common.artifacts import ArtifactStore
from ml.common.core import DataError, Settings, Unavailable
from ml.common.inputs import InferenceRequest
from ml.engines.horizon.detector import Horizon
from ml.engines.horizon.model import columns, LEADS, Model
from ml.engines.horizon.resources import load_plans
from pipelines.feature_engineering.district_day import FEATURE_VERSION


def load_model(settings):
    import xgboost as xgb
    version = settings.horizon_version
    if not version:
        raise Unavailable("Horizon version required")
    model, _ = ArtifactStore(settings.artifact_root).load("horizon", version, settings.feature_version)
    if (not isinstance(model, Model) or model.version != version or model.columns != columns(model.policy)
            or model.config_version != settings.config_version or model.feature_version != FEATURE_VERSION
            or model.feature_version != settings.feature_version or model.library != xgb.__version__
            or model.mode not in ("mock", "simulation") or not model.districts
            or model.train_end >= model.validation_end
            or any(set(items) != set(LEADS) for items in (model.regressors, model.radii, model.counts))):
        raise Unavailable("incompatible Horizon artifact")
    for h, reg in model.regressors.items():
        radius = model.radii[h]
        if (not isinstance(reg, xgb.XGBRegressor) or reg.n_features_in_ != len(model.columns)
                or (radius is not None and (radius < 0 or not math.isfinite(radius)))):
            raise Unavailable("invalid Horizon regressor or calibration")
    return model


def register_horizon(registry, settings):
    try:
        model = load_model(settings)
        try:
            engine = Horizon(model, load_plans(settings.horizon_capacity))
        except (OSError, ValueError, DataError):
            engine = Horizon(model, capacity_error=True)
        registry.register("horizon", model.version, engine, mode=model.mode,
                          feature_version=model.feature_version, allow_partial=True)
    except (Unavailable, ImportError, AttributeError, ValueError, OSError, TypeError):
        registry.failures["horizon"] = "ARTIFACT_UNAVAILABLE"


def main():
    from ml.inference.pulse import pulse_registry
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--request", type=Path, required=True)
    p.add_argument("--district", help="Select one output after computing full spatial context")
    p.add_argument("--evidence", type=Path)
    args = p.parse_args()
    settings = Settings.load()
    req = InferenceRequest.model_validate_json(args.request.read_bytes())
    if req.data_mode == "mock" and not settings.allow_mock:
        p.error("mock runs disabled")
    result, outcomes = pulse_registry(settings).infer_with_context(req)
    outcome = outcomes["horizon"]
    if outcome.status.status == "unavailable":
        p.error(outcome.status.reason)
    evidence = outcome.context[0]
    payload = result.model_dump(mode="json")
    if args.district:
        for k, rows in payload["horizon"].items():
            payload["horizon"][k] = [r for r in rows if r["district_id"] == args.district]
        if not payload["horizon"]["case_forecasts"]:
            p.error("district unavailable")
        evidence["districts"] = [d for d in evidence["districts"] if d["district_id"] == args.district]
        evidence["withheld"] = {}
    if args.evidence:
        with args.evidence.open("x", encoding="utf-8") as out:
            json.dump(dict(simulation_run_id=req.simulation_run_id, inference_run_id=req.inference_run_id,
                           model_version=result.model_versions["horizon"], **evidence),
                      out, allow_nan=False, indent=2)
    print(json.dumps(payload, allow_nan=False, indent=2))


if __name__ == "__main__":
    main()
