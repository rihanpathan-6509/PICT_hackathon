import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSpace } from "@/store/view";
import { Panel } from "./Common";
import type { Geo } from "@/model";

type Reading = {
  current: {time: string; temperature_2m: number | null; relative_humidity_2m: number | null; precipitation: number | null; interval: number};
  daily: {time: string[]; temperature_2m_max: (number|null)[]; temperature_2m_min: (number|null)[]; precipitation_sum: (number|null)[]};
};
type Point = Geo["features"][number]["properties"];
const hour = 3600000;
const valid = (n: unknown) => n === null || Number.isFinite(n);
export function parseWeather(raw: unknown, points: Point[]): Reading[] {
  const rows = Array.isArray(raw) ? raw : [raw];
  if (!points.length || rows.length !== points.length) throw Error("Incomplete weather");
  return rows.map((r,i) => {
    const c = r?.current, d = r?.daily, [lon,lat] = points[i].xy;
    if (!Number.isFinite(r?.latitude) || !Number.isFinite(r.longitude) ||
        Math.abs(r.latitude-lat) > .5 || Math.abs(r.longitude-lon) > .5 ||
        r.utc_offset_seconds !== 19800 || !Number.isFinite(Date.parse(c?.time+"+05:30")) ||
        !(c.interval > 0) || ![c.temperature_2m,c.relative_humidity_2m,c.precipitation].every(valid) ||
        !Array.isArray(d?.time) || d.time.length !== 14 ||
        !d.time.every((t:string,j:number) => /^\d{4}-\d{2}-\d{2}$/.test(t) &&
          Date.parse(t) === Date.parse(d.time[0])+j*86400000) ||
        ![d.temperature_2m_max,d.temperature_2m_min,d.precipitation_sum].every(
          a=>Array.isArray(a) && a.length===14 && a.every(valid))) throw Error("Invalid weather");
    return {current:c,daily:d};
  });
}
export function weatherURL(points: Point[]) {
  const params=new URLSearchParams({
    latitude:points.map(p=>p.xy[1]).join(","),longitude:points.map(p=>p.xy[0]).join(","),
    current:"temperature_2m,relative_humidity_2m,precipitation",
    daily:"temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone:"Asia/Kolkata",forecast_days:"14"
  });
  return "https://api.open-meteo.com/v1/forecast?"+params;
}
const display = (n:number|null,unit:string) => n==null ? "—" : n+unit;
function mapName(name:string){ return name==="Mumbai City" ? "Mumbai" : name; }
export function Weather() {
  const {geo,d,rows}=useSpace();
  const points=geo.features.map(f=>f.properties);
  const options=points.filter(p=>rows.some(r=>r.id===p.id || mapName(r.name)===p.name))
    .sort((a,b)=>a.name.localeCompare(b.name));
  const [chosen,setChosen]=useState("");
  const point=options.find(p=>p.id===chosen) ?? options.find(p=>p.id===d.id || p.name===mapName(d.name)) ?? options[0];
  const url=weatherURL(points);
  const q=useQuery({queryKey:["open-meteo",url],enabled:!!point,staleTime:hour,gcTime:2*hour,
    refetchInterval:hour,retry:1,queryFn:async ({signal})=>{
      const res=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),credentials:"omit",referrerPolicy:"no-referrer"});
      if(!res.ok) throw Error("Weather unavailable");
      return parseWeather(await res.json(),points);
    }});
  if(!point) return null;
  const data=q.data?.[points.indexOf(point)];
  const c=data?.current, daily=data?.daily;
  return <Panel title="District weather" action={<select aria-label="Weather district" value={point.id}
    onChange={e=>setChosen(e.target.value)}>{options.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}>
    <small>Current weather at one map point · Separate from replay data · <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Weather by Open-Meteo</a></small>
    {q.isError && <p role="status">{data?"Refresh failed. Showing cached weather.":"Weather unavailable."} <button onClick={()=>q.refetch()}>Retry</button></p>}
    {q.isPending && <p role="status">Loading weather…</p>}
    {c && daily && <>
      <p><strong>{display(c.temperature_2m," °C")}</strong> · Humidity {display(c.relative_humidity_2m,"%")} · Precipitation {display(c.precipitation," mm")} over {c.interval/60} min</p>
      <small>{c.time.replace("T"," ")} IST · Refreshes hourly while open</small>
      <details><summary>14-day forecast</summary><div style={{overflowX:"auto"}}>
        <table style={{width:"100%",textAlign:"left"}}><thead><tr><th>Date</th><th>Low</th><th>High</th><th>Precipitation</th></tr></thead>
        <tbody>{daily.time.map((t,i)=><tr key={t}><td>{t}</td><td>{display(daily.temperature_2m_min[i]," °C")}</td><td>{display(daily.temperature_2m_max[i]," °C")}</td><td>{display(daily.precipitation_sum[i]," mm")}</td></tr>)}</tbody></table>
      </div></details>
    </>}
  </Panel>;
}
