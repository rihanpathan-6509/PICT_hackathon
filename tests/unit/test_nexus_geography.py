"""Exercise the real offline compiler, optionally in a dedicated geo environment."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from ml.common.core import ROOT
from ml.engines.nexus.graph import Borders

DEMO = ROOT / "tests/fixtures/nexus_demo.geojson"


def compile_demo(root, source=DEMO, *args):
    cmd = [os.getenv("EPIWATCH_GEO_PYTHON") or sys.executable, "-m",
           "pipelines.feature_engineering.geography", "--geojson", str(source), "--source",
           "Fictional test squares", "--version", "fictional-v1", "--output", str(root / "graph.json"),
           "--adjacency", str(root / "edges.csv"), *args]
    return subprocess.run(cmd, check=True, cwd=ROOT, capture_output=True, text=True)


class GeographyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = json.loads(DEMO.read_text())
        self.features = self.data["features"]
        self.path = self.root / "graph.json"

    def build(self, *args):
        path = self.root / "districts.geojson"
        path.write_text(json.dumps(self.data))
        compile_demo(self.root, path, *args)
        return Borders.load(self.path)

    def reject(self, error, *args):
        with self.assertRaises(subprocess.CalledProcessError) as failure:
            self.build(*args)
        self.assertIn(error, failure.exception.stderr)
        self.assertFalse(self.path.exists())

    def test_shared_edges_no_corner_no_distance(self):
        borders = self.build()
        g = borders.graph()
        self.assertEqual(len(g.edges), 4)
        self.assertEqual(g.degree("DEMO-D06"), 0)
        self.assertEqual(g.degree("DEMO-D07"), 0)
        self.assertTrue(110000 < g["DEMO-D01"]["DEMO-D02"]["meters"] < 112000)
        self.assertEqual((self.root / "edges.csv").read_text().splitlines()[1], "DEMO-D01,DEMO-D02")
        self.path.write_text(self.path.read_text().replace("temporary", "verified"))
        with self.assertRaisesRegex(ValueError, "checksum"):
            Borders.load(self.path)

    def test_minimum_length(self):
        self.assertEqual(self.build("--min-border-m", "150000").borders, ())

    def test_missing_and_multipolygon(self):
        self.features[0]["geometry"] = None
        geom = self.features[1]["geometry"]
        geom.update(type="MultiPolygon", coordinates=[geom["coordinates"]])
        borders = self.build()
        self.assertIsNone(borders.shapes["DEMO-D01"])
        self.assertEqual(len(borders.borders), 3)

    def test_invalid_topology(self):
        self.features[0]["geometry"]["coordinates"] = [[[1,1],[3,3],[1,3],[3,1],[1,1]]]
        self.reject("invalid polygon topology")

    def test_overlap(self):
        self.features[1]["geometry"] = self.features[0]["geometry"]
        self.reject("overlapping interiors")

    def test_duplicate_id(self):
        self.features.append(self.features[0])
        self.reject("duplicate district_id")

    def test_verified_requires_roster(self):
        self.reject("verified 36-district roster", "--verified")

    def test_36_district_capacity(self):
        features = []
        for i in range(36):
            x, y = 74 + i % 6, 16 + i // 6
            features.append(dict(type="Feature", properties={"district_id": f"F{i:02}"},
                                 geometry=dict(type="Polygon", coordinates=[
                                     [[x,y],[x+1,y],[x+1,y+1],[x,y+1],[x,y]]])))
        self.data["features"] = features
        graph = self.build().graph()
        self.assertEqual((len(graph), len(graph.edges)), (36, 60))
