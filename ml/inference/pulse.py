"""Load a trusted Pulse artifact once. No fitting in the online path."""
import argparse
from pathlib import Path

from ml.common.artifacts import ArtifactStore
from ml.common.core import Settings, Unavailable
from ml.common.inputs import InferenceRequest
from ml.engines.pulse.detector import Pulse
from ml.engines.pulse.model import COLUMNS, PulseModel
from ml.inference.registry import Registry
from pipelines.feature_engineering.district_day import FEATURE_VERSION


def pulse_registry(settings, *, include_echo=True, frozen_replay=False):
    registry = Registry()
    if include_echo:
        from ml.engines.echo.detector import Echo
        from pipelines.feature_engineering.district_day import FeaturePipeline
        ledger = FeaturePipeline(settings.echo_manifest, settings) if settings.echo_manifest else None
        from ml.engines.echo.metrics import Policy as EchoPolicy
        echo = Echo(policy=EchoPolicy.load(settings.echo_policy) if settings.echo_policy else None,
                    pipeline=ledger)
        registry.register("echo", echo.policy.version, echo, mode=None, feature_version=FEATURE_VERSION)
    if settings.nexus_graph:
        try:
            from ml.engines.nexus.detector import Nexus
            from ml.engines.nexus.graph import Borders
            borders = Borders.load(settings.nexus_graph)
            nexus = Nexus(borders)
            predictor = nexus.frozen_replay() if frozen_replay else nexus
            registry.register("nexus", nexus.policy.version, predictor, allow_partial=True,
                              mode="mock" if borders.provenance == "temporary" else "simulation",
                              feature_version=FEATURE_VERSION)
        except ImportError:
            registry.failures["nexus"] = "SPATIAL_DEPENDENCY_UNAVAILABLE"
        except (OSError, ValueError):
            registry.failures["nexus"] = "INVALID_SPATIAL_CONFIG"
    if settings.horizon_version:
        from ml.inference.horizon import register_horizon
        register_horizon(registry, settings)
    try:
        from ml.engines.prism.detector import Prism
        from ml.engines.prism.scoring import Policy
        prism = Prism(Policy.load(settings.prism_policy))
        registry.register("prism", prism.policy.version, prism, mode=None,
                          allow_partial=True, feature_version=FEATURE_VERSION)
    except (OSError, ValueError):
        registry.failures["prism"] = "INVALID_PRISM_CONFIG"
    try:
        from ml.engines.shield.engine import Shield
        from ml.engines.shield.planning import Policy as ShieldPolicy
        shield = Shield(ShieldPolicy.load())
        registry.register("shield", shield.policy.version, shield, mode=None,
                          allow_partial=True, feature_version=FEATURE_VERSION)
    except (OSError, ValueError, ImportError):
        registry.failures["shield"] = "INVALID_SHIELD_CONFIG"
    version = settings.pulse_version
    if not version:
        registry.failures["pulse"] = "ARTIFACT_NOT_CONFIGURED"
        return registry
    try:
        model, _ = ArtifactStore(settings.artifact_root).load("pulse", version, settings.feature_version)
        import sklearn
        from sklearn.ensemble import IsolationForest
        from sklearn.utils.validation import check_is_fitted
        if (not isinstance(model, PulseModel) or model.columns != COLUMNS or model.version != version
                or model.config_version != settings.config_version or model.feature_version != FEATURE_VERSION
                or settings.feature_version != FEATURE_VERSION or model.sklearn_version != sklearn.__version__
                or not model.forests or model.mode not in ("simulation", "mock")):
            raise Unavailable("incompatible Pulse artifact")
        for forest in model.forests.values():
            if not isinstance(forest, IsolationForest) or forest.n_features_in_ != len(COLUMNS):
                raise Unavailable("invalid forest")
            check_is_fitted(forest)
        registry.register("pulse", version, Pulse(model), mode=model.mode, allow_partial=True,
                          feature_version=model.feature_version)
    except (Unavailable, ImportError, AttributeError, ValueError):
        registry.failures["pulse"] = "ARTIFACT_UNAVAILABLE"
    return registry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--request", type=Path, required=True)
    args = parser.parse_args()
    settings = Settings.load()
    request = InferenceRequest.model_validate_json(args.request.read_bytes())
    if request.data_mode == "mock" and not settings.allow_mock:
        parser.error("mock runs disabled")
    result = pulse_registry(settings).infer(request)
    print(result.model_dump_json(indent=2))
    if result.engine_statuses["pulse"].status == "unavailable":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
