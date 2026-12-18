import { expect,it } from "vitest";
import { readFileSync } from "node:fs";
import { referenceData, referenceSites, siteData, streets, visibleSites, type Site } from "../components/streetMap";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";

const sites:Site[]=JSON.parse(readFileSync("public/geography/demo-facilities.json","utf8"));
it("uses a valid street layer with building-scale tiles",()=>{
  expect(validateStyleMin(streets)).toEqual([]);
  expect(streets.sources.streets).toMatchObject({maxzoom:19});
});
it("maps only simulated hospitals and labs in the active district and period",()=>{
  expect(sites).toHaveLength(3694);
  expect(new Set(sites.map(s=>s[3])).size).toBe(36);
  const scope=new Set(["MH-D16"]);
  const day="2024-10-22";
  const both=visibleSites(sites,scope,day,true,true);
  const hospitals=visibleSites(sites,scope,day,true,false);
  const labs=visibleSites(sites,scope,day,false,true);
  expect(hospitals.length).toBeGreaterThan(0);
  expect(labs.length).toBeGreaterThan(0);
  expect(both.length).toEqual(labs.length+hospitals.length);
  expect(both.every(s=>s[3]==="MH-D16" && s[7]<=day && (!s[8]||s[8]>=day))).toBe(true);
  expect(visibleSites(sites,scope,day,false,false)).toEqual([]);
  expect(siteData(sites).features.every(f=>{
    const [x,y]=f.geometry.coordinates;
    return x>72 && x<82 && y>15 && y<23;
  })).toBe(true);
});

it("keeps provider sites separate from simulated IDs and filters by type", () => {
  const all = referenceSites(true, true);
  const hospitals = referenceSites(true, false);
  const labs = referenceSites(false, true);
  expect(hospitals.length).toBeGreaterThan(0);
  expect(labs.length).toBeGreaterThan(0);
  expect(referenceSites(false, false)).toEqual([]);
  expect(hospitals.every(r=>r.kind==="hospital")).toBe(true);
  expect(labs.every(r=>r.kind==="lab")).toBe(true);
  expect(new Set(all.map(r=>r.source)).size).toBe(all.length);
  const features = referenceData(all).features;
  for (const [i, r] of all.entries()) {
    expect(new URL(r.source).protocol).toBe("https:");
    expect(features[i].geometry.coordinates).toEqual([r.longitude, r.latitude]);
    expect(features[i].properties?.source).toBe(r.source);
    expect(sites.some(s=>s[0]===features[i].properties?.id)).toBe(false);
  }
});

it("matches every reference point to the named Maharashtra district, including holes", () => {
  const geo: GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon> =
    JSON.parse(readFileSync("public/geography/maharashtra.json","utf8"));
  for (const {longitude:x, latitude:y, district} of referenceSites(true,true)) {
    const contains = (ring: GeoJSON.Position[]) => {
      let inside = false;
      for (let i=1; i<ring.length; i++) {
        const [a,b] = ring[i-1], [c,d] = ring[i];
        if ((b>y)!==(d>y) && x<a+(c-a)*(y-b)/(d-b)) inside = !inside;
      }
      return inside;
    };
    const matches = geo.features.filter(({geometry:g}) => {
      const polygons = g.type==="Polygon" ? [g.coordinates] : g.coordinates;
      return polygons.some(([outer,...holes])=>contains(outer) && !holes.some(contains));
    });
    expect(matches.map(f=>f.properties?.name)).toEqual([district]);
  }
});
