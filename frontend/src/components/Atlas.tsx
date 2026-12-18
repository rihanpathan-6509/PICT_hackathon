import { streets, attachPins, referenceSites, referenceData, checkedOn, visibleSites, siteData, type Site } from "./streetMap";
import { useEffect, useRef, useState, useMemo } from "react";
import type { Map as GLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Maximize, Minus, Plus, RotateCcw, Layers } from "lucide-react";
import { burden, peak, fmt, pct, riskLabel, type District, type N } from "@/model";
import { useSpace, useView } from "@/store/view";
import { Badge } from "./Common";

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
  "Mumbai City": "Mumbai",
  Aurangabad: "Chhatrapati Sambhajinagar",
  Ahmednagar: "Ahilyanagar",
  Ahmadnagar: "Ahilyanagar",
  Osmanabad: "Dharashiv",
  Raigarh: "Raigad",
  Bid: "Beed",
  Gondiya: "Gondia",
  Buldana: "Buldhana",
};

function districtLayerLabel(
  d: District | undefined,
  layer: number,
  clusterId: string | undefined,
  watch: boolean,
  clustersUnavailable: boolean,
): { value: N; color: string; label: string } {
  const gap = d ? peak(d)?.gap : null;
  const value: N =
    !d || (layer === 2 && clustersUnavailable)
      ? null
      : ([
          d.risk,
          d.reliability,
          clusterId ? 2 : watch ? 1 : 0,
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
            ? (clusterId ?? (watch ? "Watch" : "Outside"))
            : fmt(value) + (layer === 3 ? " cases" : " bed gap");

  return { value, color, label };
}

export default function Atlas({ spatial = false }: { spatial?: boolean }) {
  const { s, geo, requestDistrictDetail } = useSpace(),
    { district, set } = useView();
  const [layer, change] = useState(spatial ? 2 : 0),
    [broken, fail] = useState(false),
    [expanded, expand] = useState(false);
  const div = useRef<HTMLDivElement>(null),
    map = useRef<GLMap | null>(null);
  const [zoom, scale] = useState(1);

  const [sites, setSites] = useState<Site[]>([]);
  const [hospital, hospitals] = useState(true);
  const [lab, labs] = useState(true);
  const [offline, setOffline] = useState(false);
  const [siteError, setSiteError] = useState(false);
  const [street, setStreet] = useState(false);
  const simulation = s.run === "sim_001";
  const [demoPins, setDemoPins] = useState(simulation);
  const showDemo = simulation && demoPins;
  const [picked, pick] = useState("");
  const directory = useMemo(() => referenceSites(hospital, lab), [hospital, lab]);
  const selectedSite = directory.find(r => r.source === picked);
  useEffect(() => {
    if (!simulation) return;
    const abort = new AbortController();
    fetch("/geography/demo-facilities.json",{signal:abort.signal})
      .then(res=>{ if (!res.ok) throw Error(); return res.json(); })
      .then(rows=>{ if (!abort.signal.aborted) {setSites(rows); setSiteError(false);} })
      .catch(()=>{ if (!abort.signal.aborted) setSiteError(true); });
    return ()=>abort.abort();
  },[simulation]);
  const available = useMemo(()=>visibleSites(simulation ? sites : [],new Set(s.rows.map(r=>r.id)),s.date,true,true),[sites,s.rows,s.date,simulation]);
  const towns = useMemo(()=>{
    const groups = new Map<string,Site[]>();
    for (const row of available) {
      const key = row[4]+" · "+(s.rows.find(d=>d.id===row[3])?.name ?? row[3]);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key)!.push(row);
    }
    return [...groups].sort(([a],[b])=>a.localeCompare(b));
  },[available,s.rows]);

  const clustersUnavailable = s.issues.some((v) => v.startsWith("clusters"));

  const { data, unmatched } = useMemo(() => {
    // Prefer verified ID mapping first, then canonical/aliased ADM2 district name
    const byId = new Map(s.rows.map((d) => [d.id, d]));
    const byName = new Map(
      s.rows.map((d) => [aliases[d.name] ?? d.name, d]),
    );
    const matchedIds = new Set<string>();

    const features = geo.features.map((f) => {
      const d = byId.get(f.properties.id) ?? byName.get(f.properties.name);
      if (d) matchedIds.add(d.id);
      const cluster = s.clusters.find((c) =>
        c.district_ids.includes(d?.id ?? ""),
      );
      const watch = s.clusters.some((c) =>
        c.watch_district_ids.includes(d?.id ?? ""),
      );
      const signal = s.alerts.some((a) => a.district_id === d?.id);
      const { color, label } = districtLayerLabel(
        d,
        layer,
        cluster?.cluster_id,
        watch,
        clustersUnavailable,
      );
      return {
        ...f,
        properties: {
          ...f.properties,
          key: d?.id ?? "",
          signal,
          cluster: cluster?.cluster_id ?? "",
          color,
          label: d ? label : "Unmapped ADM2 geometry",
          selected: d?.id === district,
        },
      };
    });

    const unmatchedRows = s.rows.filter((r) => !matchedIds.has(r.id));
    return {
      data: { type: "FeatureCollection" as const, features },
      unmatched: unmatchedRows,
    };
  }, [s, geo, layer, district, clustersUnavailable]);

  const markers = useRef<{ remove: () => void }[]>([]);
  const [ready, start] = useState(false);

  function fit() {
    map.current?.fitBounds(bounds, { padding: 10, duration: 0 });
    scale(1);
  }

  function selectDistrict(key: string) {
    set({ district: key, detail: key });
    requestDistrictDetail?.(key);
  }

  useEffect(() => {
    let stopped = false;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            map.current?.resize();
            if (map.current && map.current.getZoom() < 7) fit();
          })
        : null;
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
          minZoom: 4, maxZoom: 19,
        });
        map.current = m;
        observer?.observe(div.current);
        m.on("zoom",()=>setStreet(m.getZoom()>=9));
        m.on("error",e=>{if (!stopped && ("sourceId" in e && e.sourceId==="streets" || e.error.message.includes("tile.openstreetmap.org"))) setOffline(true);});
        m.on("sourcedata",e=>{if (!stopped && e.sourceId==="streets" && e.tile?.state==="loaded") setOffline(false);});
        m.on("load", () => {
          if (stopped) return;
          m.addSource("streets",streets.sources.streets);
          m.addLayer(streets.layers[0]);
          m.addSource("sites",{type:"geojson",data:siteData([]),cluster:true,clusterRadius:46,clusterMaxZoom:17,maxzoom:19});
          m.addLayer({id:"site-index",source:"sites",type:"circle",minzoom:9,paint:{"circle-opacity":0}});
          m.addSource("districts", { type: "geojson", data });
          m.addLayer({
            id: "districts",
            source: "districts",
            type: "fill",
            paint: { "fill-color": ["get", "color"], "fill-opacity": ["interpolate",["linear"],["zoom"],6,0.68,9,0.34,12,0.09,15,0] },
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
          m.on("movestart",()=>{pop.remove(); m.getCanvas().style.cursor="";});
          m.on("mousemove", "districts", (e) => {
            const p = e.features?.[0]?.properties;
            if (!p || m.getZoom()>=9) return;
            m.getCanvas().style.cursor = p.key ? "pointer" : "";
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
            if (key && m.getZoom()<9) {
              selectDistrict(key);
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
      observer?.disconnect();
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

  useEffect(()=>{
    const m = map.current;
    if (!ready || !m) return;
    m.getSource<import("maplibre-gl").GeoJSONSource>("sites")?.setData(
      showDemo ? siteData(available.filter(r=>r[2]==="hospital"?hospital:lab)) : referenceData(directory));
    let dispose: (()=>void) | undefined;
    let stopped=false;
    import("maplibre-gl").then(gl=>{ if(!stopped) dispose=attachPins(m,gl); });
    return ()=>{stopped=true;dispose?.();};
  },[ready,available,hospital,lab,showDemo,directory]);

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
      <div className="map-filter">
        {simulation && <select className="control" aria-label="Facility layer"
          value={showDemo ? "demo" : "reference"}
          onChange={e=>{setDemoPins(e.target.value==="demo"); pick("");}}>
          <option value="demo">Simulated facilities</option>
          <option value="reference">Real locations</option>
        </select>}
        {showDemo ? (
        <select className="control" aria-label="Zoom to city or town" value="" disabled={!ready || !towns.length}
          onChange={e=>{
            const group=towns[Number(e.target.value)]?.[1];
            if (!group?.length || !e.target.value) return;
            const avg=(i:5|6)=>group.reduce((sum,r)=>sum+r[i],0)/group.length;
            map.current?.flyTo({center:[avg(5),avg(6)],zoom:12,duration:900});
          }}>
          <option value="" disabled>Zoom to city or town</option>
          {towns.map(([name],i)=><option key={name} value={i}>{name}</option>)}
        </select>
        ) : (
          <select className="control" aria-label="Real facility locations" value={selectedSite?.source ?? ""}
            onChange={e=>{
              const site = directory.find(r => r.source === e.target.value);
              pick(e.target.value);
              if (site) map.current?.flyTo({center:[site.longitude, site.latitude], zoom:16, duration:800});
            }}>
            <option value="">Real locations ({directory.length})</option>
            {directory.map(r=><option key={r.source} value={r.source}>{r.town} · {r.name}</option>)}
          </select>
        )}
        <label><input type="checkbox" checked={hospital} onChange={e=>hospitals(e.target.checked)}/> Hospitals</label>
        <label><input type="checkbox" checked={lab} onChange={e=>labs(e.target.checked)}/> {showDemo ? "Labs" : "Labs & diagnostic centres"}</label>
        {showDemo ? <small>{siteError ? "Facility data unavailable" : street ? "Simulated pins · approximate locations" : "Zoom in for simulated facilities"}</small> :
          <small>Select a site or zoom in. Locations are independent of replay data and district filters. On-site testing may vary.</small>}
        {!showDemo && selectedSite && <div className="reference-detail">
          <strong>{selectedSite.name}</strong>
          <span>{selectedSite.district} district · {selectedSite.latitude}, {selectedSite.longitude}</span>
          <a href={selectedSite.source} target="_blank" rel="noopener noreferrer">Provider source · checked {checkedOn} ↗</a>
        </div>}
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
                  onClick={() => p.key && selectDistrict(p.key)}
                >
                  <title>{p.name + " · " + p.label}</title>
                </path>
              );
            })}
            {!showDemo && directory.map(r => (
              <circle key={r.source} cx={(r.longitude-72.3)*100} cy={(22.3-r.latitude)*107}
                r={r===selectedSite ? 9 : 5} stroke="white" strokeWidth="2"
                fill={r.kind==="lab" ? "#5145a0" : "#087b74"} onClick={()=>pick(r.source)}>
                <title>{r.name} · {r.town}</title>
              </circle>
            ))}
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
        {(offline || broken) && <small className="map-warning">Street map unavailable</small>}
        <small className="credit">geoBoundaries &middot; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">&copy; OpenStreetMap contributors</a></small>
      </div>
      <div className="legend">
        {[...labels, "Unknown / Unmapped"].map((v, i) => (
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
      {unmatched.length > 0 && (
        <div className="stack" aria-label="Unmapped demo districts">
          <small>
            Unmapped demo districts (no authoritative Maharashtra ADM2 polygon; map stays neutral):
          </small>
          <div className="actions">
            {unmatched.map((r) => {
              const cluster = s.clusters.find((c) =>
                c.district_ids.includes(r.id),
              );
              const watch = s.clusters.some((c) =>
                c.watch_district_ids.includes(r.id),
              );
              const info = districtLayerLabel(
                r,
                layer,
                cluster?.cluster_id,
                watch,
                clustersUnavailable,
              );
              return (
                <button
                  key={r.id}
                  type="button"
                  className={r.id === district ? "primary" : "control"}
                  onClick={() => selectDistrict(r.id)}
                >
                  <span>{r.name}</span>
                  <Badge value={info.label} />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
