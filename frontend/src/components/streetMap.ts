import directory from "./referenceSites.json";
import type { Map as GLMap, GeoJSONSource, Marker, Popup, StyleSpecification } from "maplibre-gl";

export const streets: StyleSpecification = {
  version: 8,
  sources: {
    streets: {
      type: "raster", tileSize: 256, maxzoom: 19,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    },
  },
  layers: [{ id: "streets", source: "streets", type: "raster" }],
};

export type Site = [string,string,"hospital"|"lab",string,string,number,number,string,string|null];

export function visibleSites(rows: Site[], districts: Set<string>, date: string, hospitals: boolean, labs: boolean) {
  return rows.filter(([, , kind, district, , , , from, to]) =>
    districts.has(district) && from <= date && (!to || date <= to) &&
    (kind === "hospital" ? hospitals : labs));
}

export function siteData(rows: Site[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {type:"FeatureCollection",features:rows.map(([id,name,kind,,town,x,y])=>({
    type:"Feature", geometry:{type:"Point",coordinates:[x,y]}, properties:{id,name,kind,town}
  }))};
}

// Provider locations are independent of replay dates, case reports and synthetic IDs.
export const checkedOn = "18 Dec 2026";
export function referenceSites(hospitals: boolean, labs: boolean) {
  return directory.filter(r => r.kind === "hospital" ? hospitals : labs)
    .sort((a,b) => a.town.localeCompare(b.town) || a.name.localeCompare(b.name));
}

export function referenceData(rows: typeof directory): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return { type: "FeatureCollection", features: rows.map(r => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [r.longitude, r.latitude] },
    properties: { id: r.source, name: r.name, kind: r.kind, town: r.town, source: r.source,
      position: r.latitude + ", " + r.longitude },
  })) };
}

// HTML pins keep the counts and accessible names independent of a remote glyph server.
export function attachPins(map: GLMap, gl: typeof import("maplibre-gl")) {
  const pins = new Map<string, Marker>();
  let popup: Popup | undefined;
  let active = true;
  function draw() {
    const source = map.getSource<GeoJSONSource>("sites");
    if (!source || !active) return;
    const seen = new Set<string>();
    const bounds = map.getBounds();
    const close = map.getZoom() >= 9;
    map.getContainer().classList.toggle("street-detail",close);
    if (close) for (const f of map.querySourceFeatures("sites")) {
      if (f.geometry.type !== "Point") continue;
      const [x,y] = f.geometry.coordinates;
      const pos: [number,number] = [x,y];
      if (!bounds.contains(pos)) continue;
      const p = f.properties;
      const key = p.cluster ? [p.cluster_id,x,y,p.point_count].join("/") : p.id;
      seen.add(key);
      if (pins.has(key)) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "site-pin " + (p.cluster ? "group-pin" : p.kind);
      btn.textContent = p.cluster ? String(p.point_count) : p.kind === "lab" ? "L" : "H";
      const label = p.cluster ? p.point_count + " facilities. Zoom in" :
        p.source ? p.name + " · " + p.town + " · " + p.position :
        p.name + " · " + p.town + " · " + p.id + " · Simulated, approximate location";
      btn.title = label;
      btn.setAttribute("aria-label",label);
      btn.onclick = async (e) => {
        e.stopPropagation();
        popup?.remove();
        if (p.cluster) {
          const zoom = await source.getClusterExpansionZoom(p.cluster_id).catch(()=>map.getZoom()+1);
          if (active) map.easeTo({center:pos,zoom:Math.min(19,Math.max(zoom,map.getZoom()+1))});
        } else {
          popup = new gl.Popup({offset:17}).setLngLat(pos);
          if (p.source && directory.some(r => r.source === p.source)) {
            const content = document.createElement("div");
            const link = document.createElement("a");
            link.href = p.source;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = "Provider source · checked " + checkedOn;
            link.style.textDecoration = "underline";
            content.append(label, document.createElement("br"), link);
            popup.setDOMContent(content);
          } else popup.setText(label);
          popup.addTo(map);
        }
      };
      pins.set(key,new gl.Marker({element:btn}).setLngLat(pos).addTo(map));
    }
    for (const [id,pin] of pins) if (!seen.has(id)) { pin.remove(); pins.delete(id); }
    if (!close) popup?.remove();
  }
  map.on("idle",draw);
  map.on("moveend",draw);
  draw();
  return () => {
    active = false;
    map.off("idle",draw);
    map.off("moveend",draw);
    popup?.remove();
    pins.forEach(pin=>pin.remove());
  };
}
