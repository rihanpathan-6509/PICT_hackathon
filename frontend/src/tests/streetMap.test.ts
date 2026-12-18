import { expect,it } from "vitest";
import { readFileSync } from "node:fs";
import { siteData, streets, visibleSites, type Site } from "../components/streetMap";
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
