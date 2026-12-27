"""Private v1 service. Express owns authentication of end users and all publication."""
import logging
import ctypes
import gc
import os
import secrets
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.concurrency import run_in_threadpool

from ml.inference.shield import Pins, project_wire
from ml.common.core import Unavailable, Contract, Engine, Settings, Version, logger
from ml.common.inputs import AllocateRequest, InferenceRequest, SimulateRequest
from ml.common.outputs import EngineStatus, InferenceResult
from ml.inference.registry import Registry
from ml.inference.pulse import pulse_registry


class Health(Contract):
    ready: bool
    engine_statuses: dict[Engine, EngineStatus]
    model_versions: dict[Engine, Version | None]


def error(request, status, code, message, details=()):
    return JSONResponse(status_code=status, content={
        "error": {"code": code, "message": message, "details": details},
        "meta": {"request_id": request.state.request_id},
    })


def create_app(settings: Settings | None = None, registry: Registry | None = None):
    settings = settings or Settings.load()
    registry = registry if registry is not None else pulse_registry(settings)
    logging.getLogger("epiwatch").setLevel(settings.log_level)
    pins = Pins()
    log = logger("service")
    app = FastAPI(title="EpiWatch internal", version="1.0", docs_url=None,
                  redoc_url=None, openapi_url=None)

    # Only enable the optional allocator trim on the memory-constrained hosted service.
    trim = None
    if os.environ.get("EPIWATCH_TRIM_MEMORY") == "1":
        try:
            trim = ctypes.CDLL(None).malloc_trim
            trim.argtypes = [ctypes.c_size_t]
            trim.restype = ctypes.c_int
        except (AttributeError, OSError):
            pass

    def release_unused_memory():
        gc.collect()
        if trim is not None:
            trim(0)

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        request.state.request_id = f"req_{uuid4().hex}"
        if not settings.token or not settings.token.get_secret_value():
            return error(request, 503, "SERVICE_UNAVAILABLE", "Service not configured")
        supplied = request.headers.getlist("x-internal-token")
        if len(supplied) != 1 or not secrets.compare_digest(
            supplied[0].encode(), settings.token.get_secret_value().encode()
        ):
            return error(request, 401, "UNAUTHORIZED", "Internal token required")
        try:
            return await call_next(request)
        except Exception:
            log.error("internal failure request_id=%s", request.state.request_id)
            return error(request, 500, "INTERNAL_ERROR", "Internal failure")
        finally:
            if trim is not None and request.url.path in ("/internal/v1/infer", "/internal/v1/allocate", "/internal/v1/simulate"):
                await run_in_threadpool(release_unused_memory)

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        malformed = any(e["type"] == "json_invalid" for e in exc.errors())
        return error(request, 400 if malformed else 422, "VALIDATION_ERROR", "Invalid request")

    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        return error(request, exc.status_code, "HTTP_ERROR", "Request rejected")

    @app.get("/internal/v1/health")
    def health() -> Health:
        statuses = registry.health()
        versions = {k: registry.entries[k].version if k in registry.entries else None for k in statuses}
        return Health(ready=all(s.status == "ok" for s in statuses.values()),
                      engine_statuses=statuses, model_versions=versions)

    @app.post("/internal/v1/infer", response_model=InferenceResult)
    def infer(request: Request, body: InferenceRequest):
        if body.data_mode == "mock" and not settings.allow_mock:
            return error(request, 403, "MOCK_DISABLED", "Mock runs are disabled")
        if (body.feature_version, body.config_version) != (settings.feature_version, settings.config_version):
            return error(request, 409, "VERSION_MISMATCH", "Incompatible feature or config version")
        result, outcomes = registry.infer_with_context(body)
        try:
            pins.publish(body, outcomes["shield"])
        except ValueError:
            return error(request, 409, "PIN_CONFLICT", "Snapshot changed")
        if all(status.status == "unavailable" for status in result.engine_statuses.values()):
            # Preserve the complete internal result (including all six reasons) for Express.
            return error(request, 503, "MODELS_UNAVAILABLE", "No usable engine",
                         [result.model_dump(mode="json")])
        return project_wire(result)

    def planning(request, body):
        try:
            return pins.run(body)
        except Unavailable:
            return error(request, 503, "SHIELD_UNAVAILABLE", "Pinned planning inputs unavailable")
        except ValueError:
            return error(request, 422, "INVALID_PLAN", "Invalid assumption or inconsistent evidence")

    @app.post("/internal/v1/allocate")
    def allocate(request: Request, body: AllocateRequest):
        return planning(request, body)

    @app.post("/internal/v1/simulate")
    def simulate(request: Request, body: SimulateRequest):
        return planning(request, body)

    return app


app = create_app()
