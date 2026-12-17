"""Dependency-ordered execution. No training or synthetic prediction fallbacks."""
from dataclasses import dataclass
from types import MappingProxyType
from typing import Callable, Mapping, Protocol

from pydantic import TypeAdapter

from ml.common.artifacts import ArtifactStore
from ml.common.core import Engine, Mode, Unavailable, Version, logger
from ml.common.inputs import InferenceRequest, Snapshot
from ml.common.outputs import EngineStatus, Forecasts, InferenceResult

DEPENDENCIES = {
    "echo": (),
    "pulse": ("echo",),
    "nexus": ("pulse", "echo"),
    "horizon": ("echo", "nexus"),
    "prism": ("echo", "pulse", "nexus", "horizon"),
    "shield": ("prism", "horizon"),
}
VALIDATORS = {k: TypeAdapter(InferenceResult.model_fields[k].annotation) for k in DEPENDENCIES}
LOG = logger("registry")


@dataclass(frozen=True)
class Outcome:
    data: object
    status: EngineStatus
    context: tuple = ()  # Internal per-day diagnostics, never serialized in v1.


class Predictor(Protocol):
    def __call__(self, request: InferenceRequest, upstream: Mapping[Engine, Outcome]) -> Outcome: ...


@dataclass(frozen=True)
class Entry:
    version: str
    predict: Predictor
    mode: Mode | None
    allow_partial: bool
    feature_version: str | None


def unavailable(name, reason):
    data = Forecasts(case_forecasts=(), resource_forecasts=()) if name == "horizon" else ()
    return Outcome(data, EngineStatus(status="unavailable", reason=reason))


class Registry:
    """Register one implementation per engine at startup. Missing entries fail closed."""
    def __init__(self):
        self.entries = {}
        self.failures = {}

    def register(self, name: Engine, version: Version, predict: Predictor, *,
                 mode: Mode | None = "simulation", allow_partial=False, feature_version=None):
        TypeAdapter(Engine).validate_python(name)
        TypeAdapter(Version).validate_python(version)
        if name not in ("echo", "prism", "shield") or mode is not None:
            TypeAdapter(Mode).validate_python(mode)
        if name in self.entries or not callable(predict):
            raise ValueError("duplicate engine or invalid predictor")
        self.entries[name] = Entry(version, predict, mode, allow_partial, feature_version)
        self.failures.pop(name, None)

    def register_artifact(self, name, version, store: ArtifactStore, feature_version,
                          factory: Callable[[object], Predictor], **options):
        try:
            model, _ = store.load(name, version, feature_version)
        except Unavailable:
            self.failures[name] = "ARTIFACT_UNAVAILABLE"
            return False
        self.register(name, version, factory(model), feature_version=feature_version, **options)
        return True

    def health(self):
        return {name: EngineStatus(status="ok") if name in self.entries else
                unavailable(name, self.failures.get(name, "NOT_REGISTERED")).status
                for name in DEPENDENCIES}

    def _execute(self, name, request, upstream):
        entry = self.entries.get(name)
        if entry is None:
            return unavailable(name, self.failures.get(name, "NOT_REGISTERED"))
        if entry.mode is not None and entry.mode != request.data_mode:
            return unavailable(name, "MODE_MISMATCH")
        if entry.feature_version is not None and entry.feature_version != request.feature_version:
            return unavailable(name, "FEATURE_VERSION_MISMATCH")
        degraded = any(r.status.status != "ok" for r in upstream.values())
        if degraded and not entry.allow_partial:
            return unavailable(name, "DEPENDENCY_UNAVAILABLE")
        try:
            result = entry.predict(request, MappingProxyType(upstream))
            status = EngineStatus.model_validate(result.status)
            if status.status == "unavailable":
                return unavailable(name, status.reason)
            if degraded and status.status == "ok":
                status = EngineStatus(status="partial", reason="DEPENDENCY_DEGRADED")
            data = VALIDATORS[name].validate_python(result.data)
            _validate_context(name, data, request, entry.version)
            return Outcome(data, status, result.context)
        except Unavailable:
            return unavailable(name, "DEPENDENCY_UNAVAILABLE")
        except Exception:
            LOG.error("engine rejected or failed: %s", name)
            return unavailable(name, "ENGINE_ERROR")

    def infer(self, request: InferenceRequest):
        return self.infer_with_context(request)[0]

    def infer_with_context(self, request: InferenceRequest):
        """Trusted offline callers can also inspect same-snapshot engine diagnostics."""
        results = {}
        versions = {}
        for name, deps in DEPENDENCIES.items():
            results[name] = self._execute(name, request, {d: results[d] for d in deps})
            versions[name] = (self.entries[name].version
                              if results[name].status.status != "unavailable" else None)
        response = InferenceResult(
            **request.model_dump(include=set(Snapshot.model_fields)), model_versions=versions,
            engine_statuses={k: v.status for k, v in results.items()}, quality_flags=request.flags(),
            **{k: v.data for k, v in results.items()},
        )
        response.validate_horizon(request.horizon_days)
        return response, MappingProxyType(results)


def _validate_context(name, data, request, version):
    """Reject out-of-scope engine results before they can reach dependent engines."""
    districts = {row.district_id for row in request.observations}
    if name == "horizon":
        data.validate_horizon(request.origin, request.horizon_days)
        rows = data.case_forecasts + data.resource_forecasts
    elif name == "shield":
        rows = [allocation for plan in data for allocation in plan.allocations]
    else:
        rows = data
    for row in rows:
        if name == "nexus":
            if set(row.district_ids + row.watch_district_ids) - districts or row.end_date > request.origin:
                raise ValueError("cluster outside snapshot")
        elif row.district_id not in districts:
            raise ValueError("unknown district")
        if getattr(row, "model_version", version) != version:
            raise ValueError("incorrect model version")
        if getattr(row, "date", request.origin) > request.origin:
            raise ValueError("future date")
        if any(e.observed_at > request.as_of_timestamp for e in getattr(row, "evidence", ())):
            raise ValueError("future evidence")
