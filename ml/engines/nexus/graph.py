"""Portable, versioned shared-border graph. Geometry compilation stays offline."""
import hashlib
import json
from pathlib import Path
from typing import Literal

import networkx as nx
from pydantic import Field, PositiveFloat, model_validator

from ml.common.core import Amount, Contract, DistrictId, Version


def digest(value):
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


class Borders(Contract):
    graph_version: Version
    source: str = Field(min_length=1)
    source_sha256: str = Field(pattern="^[a-f0-9]{64}$")
    provenance: Literal["temporary", "verified"]
    min_border_m: Amount
    shapes: dict[DistrictId, dict | None] = Field(min_length=1, max_length=36)
    borders: tuple[tuple[DistrictId, DistrictId, PositiveFloat], ...]

    @model_validator(mode="after")
    def consistent(self):
        if self.provenance == "verified" and len(self.shapes) != 36:
            raise ValueError("verified graph requires full district roster")
        seen = set()
        for a, b, meters in self.borders:
            if (a >= b or (a, b) in seen or meters < self.min_border_m
                    or not self.shapes.get(a) or not self.shapes.get(b)):
                raise ValueError("invalid border")
            seen.add((a, b))
        return self

    def graph(self):
        g = nx.Graph()
        g.add_nodes_from(sorted(self.shapes))
        g.add_weighted_edges_from(self.borders, weight="meters")
        return nx.freeze(g)

    def save(self, path):
        payload = self.model_dump(mode="json")
        Path(path).write_text(json.dumps({"sha256": digest(payload), "graph": payload}),
                              encoding="utf-8")

    @classmethod
    def load(cls, path):
        package = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(package, dict) or package.get("sha256") != digest(package.get("graph")):
            raise ValueError("graph checksum mismatch")
        return cls.model_validate(package["graph"])
