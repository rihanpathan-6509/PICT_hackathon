// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { cleanup,render,screen,fireEvent } from "@testing-library/react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {Weather,parseWeather,weatherURL} from "../components/Weather";
import {Space,type Context} from "../store/view";
import geo from "../../public/geography/maharashtra.json";
import type {Geo} from "../model";
const points=(geo as Geo).features.map(f=>f.properties);
const pune=points.find(p=>p.name==="Pune")!;
const fixture={latitude:18.523726,longitude:73.86876,utc_offset_seconds:19800,
  current:{time:"2026-12-18T00:30",interval:900,temperature_2m:20.4,relative_humidity_2m:51,precipitation:0},
  daily:{time:Array.from({length:14},(_,i)=>"2026-12-"+(18+i)),
    temperature_2m_max:[31.6,31.7,32.2,31.7,32.3,32,31.7,31.2,31.6,32.5,32.4,32.6,33,31.9],
    temperature_2m_min:[16.5,18,18.6,18.3,19.4,19.9,18.3,17.8,18.7,19.5,18.6,18.8,18.6,19.1],
    precipitation_sum:Array(14).fill(0)}};
const batch=points.map(p=>({...fixture,latitude:p.xy[1],longitude:p.xy[0]}));
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
it("accepts the Pune response and rejects missing days",()=>{
  expect(parseWeather(fixture,[pune])[0].current.temperature_2m).toBe(20.4);
  expect(()=>parseWeather({...fixture,daily:{...fixture.daily,time:[]}},[pune])).toThrow();
});
it("pairs coordinates and rejects incomplete batches",()=>{
  const url=new URL(weatherURL(points));
  expect(url.searchParams.get("latitude")?.split(",").length).toBe(36);
  expect(url.searchParams.get("longitude")).toBe(points.map(p=>p.xy[0]).join(","));
  expect(()=>parseWeather(batch.slice(1),points)).toThrow();
});
it("switches districts without a second request and preserves missing precipitation",async()=>{
  const data=structuredClone(batch);
  data[0].current.precipitation=null as unknown as number;
  const fetcher=vi.fn(async()=>({ok:true,json:async()=>data}));
  vi.stubGlobal("fetch",fetcher);
  const value={geo,d:pune,rows:points} as unknown as Context;
  render(<QueryClientProvider client={new QueryClient()}><Space.Provider value={value}><Weather/></Space.Provider></QueryClientProvider>);
  await screen.findByText("20.4 °C");
  expect(screen.getAllByRole("row",{hidden:true})).toHaveLength(15);
  fireEvent.change(screen.getByRole("combobox"),{target:{value:points[0].id}});
  expect(screen.getByText(/Precipitation — over 15 min/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
