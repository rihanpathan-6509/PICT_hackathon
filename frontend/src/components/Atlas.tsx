import { useEffect, useRef, useState, useMemo } from "react";
import type { Map as GLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Maximize, Minus, Plus, RotateCcw, Layers } from "lucide-react";
import { burden, peak, fmt, pct, riskLabel, type N } from "@/model";
import { useSpace, useView } from "@/store/view";
const layers = [
  "Outbreak risk",
  "Reporting reliability",
  "Spatial clusters",
  "Forecast burden",
  "Resource pressure",
];
const palette = ["#86cfb3", "#f4d075", "#ef9156", "#d64c4c", "#d2d8dc"];
const neutral = "#d2d8dc";
const bounds: [[number, number], [number, number]] = [
  [72.55, 15.58],
  [80.98, 22.08],
];
const aliases: Record<string, string> = {
  Aurangabad: "Chhatrapati Sambhajinagar",
  Ahmednagar: "Ahilyanagar",
  Ahmadnagar: "Ahilyanagar",
  Osmanabad: "Dharashiv",
  Raigarh: "Raigad",
  Bid: "Beed",
  Gondiya: "Gondia",
  Buldana: "Buldhana",
};
export default function Atlas({ spatial = false }: { spatial?: boolean }) {
  const { s, geo } = useSpace(),
    { district, set } = useView();
  const [layer, change] = useState(spatial ? 2 : 0),
    [broken, fail] = useState(false),
    [expanded, expand] = useState(false);
  const div = useRef<HTMLDivElement>(null),
    map = useRef<GLMap | null>(null);
  const [zoom, scale] = useState(1);
  const data = useMemo(() => {
    const lookup = new Map(s.rows.map((d) => [aliases[d.name] ?? d.name, d]));
    const features = geo.features.map((f) => {
      const d = lookup.get(f.properties.name);
      const cluster = s.clusters.find((c) =>
        c.district_ids.includes(d?.id ?? ""),
      );
      const watch = s.clusters.some((c) =>
        c.watch_district_ids.includes(d?.id ?? ""),
      );
      const signal = s.alerts.some((a) => a.district_id === d?.id);
      const gap = d ? peak(d)?.gap : null;
      const value: N =
        !d || (layer === 2 && s.issues.some((v) => v.startsWith("clusters")))
          ? null
          : ([
              d.risk,
              d.reliability,
              cluster ? 2 : watch ? 1 : 0,
              burden(d),
              gap,
            ][layer] ?? null);
      const color =
        value == null
          ? neutral
          : layer === 2
            ? ["#c5dfda", "#efbf60", "#d6584d"][value]
            : palette[
                layer === 0
                  ? value >= 80
                    ? 3
                    : value >= 65
                      ? 2
                      : value >= 40
                        ? 1
                        : 0
                  : layer === 1
                    ? value >= 0.95
                      ? 0
                      : value >= 0.8
                        ? 1
                        : value >= 0.6
                          ? 2
                          : 3
                    : layer === 3
                      ? value >= 450
                        ? 3
                        : value >= 300
                          ? 2
                          : value >= 150
                            ? 1
                            : 0
                      : value > 14
                        ? 3
                        : value > 5
                          ? 2
                          : value > 0
                            ? 1
                            : 0
              ];
      const label =
        value == null
          ? "Unavailable"
          : layer === 0
            ? riskLabel(value) + " · " + value + "/100"
            : layer === 1
              ? pct(value)
              : layer === 2
                ? (cluster?.cluster_id ?? (watch ? "Watch" : "Outside"))
                : fmt(value) + (layer === 3 ? " cases" : " bed gap");
      return {
        ...f,
        properties: {
          ...f.properties,
          key: d?.id ?? "",
          signal,
          cluster: cluster?.cluster_id ?? "",
          color,
          label,
          selected: d?.id === district,
        },
      };
    });
    return { type: "FeatureCollection" as const, features };
  }, [s, geo, layer, district]);
  const markers = useRef<{ remove: () => void }[]>([]);
  const [ready, start] = useState(false);
  function fit() {
    map.current?.fitBounds(bounds, { padding: 10, duration: 0 });
    scale(1);
  }
  useEffect(() => {
    let stopped = false;
    const observer = new ResizeObserver(() => {
      map.current?.resize();
      fit();
    });
    import("maplibre-gl")
      .then((gl) => {
        if (!div.current || stopped) return;
        const m = new gl.Map({
          container: div.current,
          style: { version: 8, sources: {}, layers: [] },
          bounds,
          fitBoundsOptions: { padding: 10 },
          attributionControl: false,
          renderWorldCopies: false,
          dragRotate: false,
          maxZoom: 10,
        });
        map.current = m;
        observer.observe(div.current);
        m.scrollZoom.disable();
        m.on("load", () => {
          if (stopped) return;
          m.addSource("districts", { type: "geojson", data });
          m.addLayer({
            id: "districts",
            source: "districts",
            type: "fill",
            paint: { "fill-color": ["get", "color"], "fill-opacity": 0.95 },
          });
          m.addLayer({
            id: "edges",
            source: "districts",
            type: "line",
            paint: {
              "line-color": ["case", ["get", "selected"], "#102e37", "#ffffff"],
              "line-width": ["case", ["get", "selected"], 3, 1.2],
            },
          });
          m.addLayer({
            id: "outline",
            source: "districts",
            type: "line",
            filter: ["!=", ["get", "cluster"], ""],
            paint: {
              "line-color": "#70382f",
              "line-width": 2.3,
              "line-opacity": 0,
            },
          });
          m.addSource("links", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          });
          m.addLayer({
            id: "links",
            source: "links",
            type: "line",
            paint: {
              "line-color": "#422815",
              "line-width": 1.6,
              "line-dasharray": [3, 2],
            },
          });
          const pop = new gl.Popup({
            closeButton: false,
            closeOnClick: false,
            offset: 12,
          });
          m.on("mousemove", "districts", (e) => {
            const p = e.features?.[0]?.properties;
            if (!p) return;
            m.getCanvas().style.cursor = "pointer";
            pop
              .setLngLat(e.lngLat)
              .setText(p.name + " · " + p.label)
              .addTo(m);
          });
          m.on("mouseleave", "districts", () => {
            pop.remove();
            m.getCanvas().style.cursor = "";
          });
          m.on("click", "districts", (e) => {
            const key = e.features?.[0]?.properties.key;
            if (key) {
              set({ district: key, detail: key });
              pop.remove();
            }
          });
          start(true);
        });
      })
      .catch(() => {
        if (!stopped) fail(true);
      });
    return () => {
      stopped = true;
      observer.disconnect();
      map.current?.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    let disposed = false;
    import("maplibre-gl").then((gl) => {
      if (disposed) return;
      m.getSource<import("maplibre-gl").GeoJSONSource>("districts")?.setData(
        data,
      );
      m.setPaintProperty("outline", "line-opacity", layer === 2 ? 0.85 : 0);
      const links: GeoJSON.Feature<GeoJSON.LineString>[] = [];
      for (const { properties: p } of data.features) {
        if (layer === 2 && p.cluster)
          for (const { properties: q } of data.features)
            if (
              q.cluster === p.cluster &&
              p.name < q.name &&
              p.adjacent.includes(q.name)
            )
              links.push({
                type: "Feature",
                geometry: { type: "LineString", coordinates: [p.xy, q.xy] },
                properties: {},
              });
        if (
          !p.signal &&
          !p.selected &&
          ![
            "Mumbai",
            "Kolhapur",
            "Nashik",
            "Nagpur",
            "Pune",
            "Nanded",
            "Amravati",
            "Solapur",
            "Jalgaon",
          ].includes(p.name)
        )
          continue;
        const el = document.createElement("span");
        el.className = "place" + (p.signal ? " hot" : "");
        el.textContent = p.name;
        markers.current.push(
          new gl.Marker({ element: el }).setLngLat(p.xy).addTo(m),
        );
      }
      m.getSource<import("maplibre-gl").GeoJSONSource>("links")?.setData({
        type: "FeatureCollection",
        features: links,
      });
    });
    return () => {
      disposed = true;
      markers.current.forEach((v) => v.remove());
      markers.current = [];
    };
  }, [data, ready]);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") expand(false);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  const labels = [
    ["Low", "Watch", "High", "Critical"],
    ["≥95%", "80–94%", "60–79%", "<60%"],
    ["Outside", "Watch", "Member"],
    ["<150", "150–299", "300–449", "450+"],
    ["No gap", "1–5", "6–14", "15+"],
  ][layer];
  return (
    <section className={"panel atlas " + (expanded ? "expanded" : "")}>
      <div className="row">
        <h2>{spatial ? "Cluster geography" : "District intelligence"}</h2>
        <label className="control">
          <Layers size={15} />
          <select
            aria-label="Map layer"
            value={layer}
            onChange={(e) => change(+e.target.value)}
          >
            {layers.map((v, i) => (
              <option key={v} value={i}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="canvas">
        <div ref={div} className="gl" />
        {broken && (
          <svg
            viewBox="0 0 900 740"
            className="fallback"
            style={{ transform: "scale(" + zoom + ")" }}
          >
            {data.features.map((f) => {
              const p = f.properties,
                rings =
                  f.geometry.type === "Polygon"
                    ? f.geometry.coordinates
                    : f.geometry.coordinates.flat();
              return (
                <path
                  key={p.name}
                  stroke={p.selected ? "#222" : "white"}
                  fill={p.color}
                  fillRule="evenodd"
                  d={rings
                    .map(
                      (r) =>
                        "M" +
                        r
                          .map(([x, y]) =>
                            [(x - 72.3) * 100, (22.3 - y) * 107].join(","),
                          )
                          .join("L") +
                        "Z",
                    )
                    .join(" ")}
                  onClick={() =>
                    p.key && set({ district: p.key, detail: p.key })
                  }
                >
                  <title>{p.name + " · " + p.label}</title>
                </path>
              );
            })}
          </svg>
        )}
        <div className="tools">
          {[Plus, Minus, RotateCcw, Maximize].map((Icon, i) => (
            <button
              className="icon"
              aria-label={
                ["Zoom in", "Zoom out", "Reset map", "Fullscreen map"][i]
              }
              key={i}
              onClick={() =>
                [
                  () => {
                    map.current?.zoomIn();
                    scale(Math.min(zoom * 1.25, 3));
                  },
                  () => {
                    map.current?.zoomOut();
                    scale(Math.max(zoom / 1.25, 1));
                  },
                  fit,
                  () => expand(!expanded),
                ][i]()
              }
            >
              <Icon />
            </button>
          ))}
        </div>
        <small className="credit">geoBoundaries · ADM2</small>
      </div>
      <div className="legend">
        {[...labels, "Unknown"].map((v, i) => (
          <span key={v}>
            <i
              style={{
                background:
                  i === labels.length
                    ? neutral
                    : layer === 2
                      ? ["#c5dfda", "#efbf60", "#d6584d"][i]
                      : palette[i],
              }}
            />
            {v}
          </span>
        ))}
      </div>
    </section>
  );
}
