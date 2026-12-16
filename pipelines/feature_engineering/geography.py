"""Compile a canonical GeoJSON FeatureCollection to Nexus and Stage 2 inputs."""
import argparse
import csv
import hashlib
import json
from itertools import combinations
from math import isfinite
from pathlib import Path

import geopandas as gpd
from pyproj import Geod
from shapely.geometry import mapping, shape

from ml.engines.nexus.graph import Borders

EARTH = Geod(ellps="WGS84")


def polygon(raw):
    if raw is None:
        return None
    if not isinstance(raw, dict) or raw.get("type") not in ("Polygon", "MultiPolygon"):
        raise ValueError("expected district polygon or null")
    parts = raw.get("coordinates")
    if raw["type"] == "Polygon":
        parts = [parts]
    if not isinstance(parts, list) or not parts:
        raise ValueError("empty geometry")
    for part in parts:
        if not isinstance(part, list) or not part:
            raise ValueError("missing exterior")
        for ring in part:
            if not isinstance(ring, list) or len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError("unclosed or short ring")
            for xy in ring:
                if (not isinstance(xy, list) or len(xy) != 2
                        or not all(type(x) in (int, float) and isfinite(x) for x in xy)
                        or abs(xy[0]) > 180 or abs(xy[1]) > 90):
                    raise ValueError("expected finite longitude, latitude")
    result = shape(raw)
    if result.is_empty or not result.is_valid or result.area <= 0:
        raise ValueError("invalid polygon topology")
    return result


def compile_graph(path, *, version, source, min_border_m=0., roster=None, verified=False):
    raw = Path(path).read_bytes()
    data = json.loads(raw)
    if (not isinstance(data, dict) or data.get("type") != "FeatureCollection"
            or "crs" in data or not isinstance(data.get("features"), list)):
        raise ValueError("expected RFC 7946 FeatureCollection")
    polygons = {}
    for feature in data["features"]:
        if (not isinstance(feature, dict) or feature.get("type") != "Feature"
                or "geometry" not in feature or not isinstance(feature.get("properties"), dict)):
            raise ValueError("malformed feature")
        district = feature["properties"].get("district_id")
        if not isinstance(district, str) or district in polygons:
            raise ValueError("missing or duplicate district_id")
        polygons[district] = polygon(feature["geometry"])
    if verified and roster is None:
        raise ValueError("provide independently verified 36-district roster")
    if roster is not None:
        with Path(roster).open(encoding="utf-8-sig", newline="") as stream:
            ids = [r["district_id"] for r in csv.DictReader(stream)]
        if len(set(ids)) != len(ids) or set(polygons) - set(ids):
            raise ValueError("duplicate roster or unknown district")
        polygons = {d: polygons.get(d) for d in ids}
    if not 1 <= len(polygons) <= 36:
        raise ValueError("expected 1 to 36 districts")
    geo = gpd.GeoSeries(polygons, crs="EPSG:4326").sort_index()
    edges = []
    for a, b in combinations(geo.dropna().index, 2):
        left, right = geo[a], geo[b]
        if left.disjoint(right):
            continue
        if not left.touches(right):
            raise ValueError(f"overlapping interiors {a} and {b}")
        contact = left.boundary.intersection(right.boundary)
        length = EARTH.geometry_length(contact)
        if length > 0 and length >= min_border_m:
            edges.append((a, b, length))
    return Borders(graph_version=version, source=source, source_sha256=hashlib.sha256(raw).hexdigest(),
                   provenance="verified" if verified else "temporary", min_border_m=min_border_m,
                   shapes={k: mapping(v) if v is not None else None for k, v in geo.items()},
                   borders=tuple(edges))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("geojson", "output", "adjacency"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--min-border-m", type=float, default=0.)
    parser.add_argument("--roster", type=Path)
    parser.add_argument("--verified", action="store_true", help="External verification attested by operator")
    args = parser.parse_args()
    borders = compile_graph(args.geojson, version=args.version, source=args.source,
                            min_border_m=args.min_border_m, roster=args.roster, verified=args.verified)
    if args.output.exists() or args.adjacency.exists() or args.output.resolve() == args.adjacency.resolve():
        parser.error("use two distinct new output files")
    borders.save(args.output)
    with args.adjacency.open("x", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["district_id", "neighbor_district_id"])
        writer.writerows(sorted(borders.graph().edges()))


if __name__ == "__main__":
    main()
