"""Immutable local registry. Only trusted offline jobs may write these files."""
import hashlib
import io
import tempfile
from pathlib import Path
from typing import Literal

import joblib
from pydantic import Field, TypeAdapter

from .core import Contract, Engine, Unavailable, Version
from .inputs import FEATURE_ORDER


class Artifact(Contract):
    engine: Engine
    model_version: Version
    feature_version: Version
    feature_order: tuple[str, ...]
    training_manifest_ref: str = Field(min_length=1)
    status: Literal["ok"]
    checksum: str
    artifact_ref: str


class ArtifactStore:
    def __init__(self, root: Path):
        self.root = root.resolve()

    def _folder(self, engine, version):
        engine = TypeAdapter(Engine).validate_python(engine)
        version = TypeAdapter(Version).validate_python(version)
        path = (self.root / engine / version).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("invalid artifact path")
        return path

    def save(self, model, *, engine, model_version, feature_version, training_manifest_ref):
        """Offline only. Publish a complete version atomically on the same filesystem."""
        folder = self._folder(engine, model_version)
        folder.parent.mkdir(parents=True, exist_ok=True)
        if folder.exists():
            raise FileExistsError("model version already exists")
        with tempfile.TemporaryDirectory(dir=folder.parent) as temp:
            staging = Path(temp) / "artifact"
            staging.mkdir()
            target = staging / "model.joblib"
            joblib.dump(model, target, compress=3)
            metadata = Artifact(
                engine=engine, model_version=model_version, feature_version=feature_version,
                feature_order=FEATURE_ORDER, training_manifest_ref=training_manifest_ref,
                status="ok", checksum=hashlib.sha256(target.read_bytes()).hexdigest(),
                artifact_ref=f"{engine}/{model_version}/model.joblib",
            )
            (staging / "metadata.json").write_text(metadata.model_dump_json(indent=2), encoding="utf-8")
            staging.rename(folder)
        return metadata

    def load(self, engine, model_version, feature_version):
        """Never load user uploads. Checksums detect damage, not malicious publishers."""
        folder = self._folder(engine, model_version)
        try:
            metadata = Artifact.model_validate_json((folder / "metadata.json").read_bytes())
            data = (folder / "model.joblib").read_bytes()
            if (metadata.engine, metadata.model_version, metadata.feature_version,
                metadata.feature_order, metadata.artifact_ref, metadata.checksum) != (
                engine, model_version, feature_version, FEATURE_ORDER,
                f"{engine}/{model_version}/model.joblib", hashlib.sha256(data).hexdigest()
            ):
                raise ValueError("artifact integrity mismatch")
            return joblib.load(io.BytesIO(data)), metadata
        except Exception as exc:
            raise Unavailable("missing, corrupt or incompatible artifact") from exc
