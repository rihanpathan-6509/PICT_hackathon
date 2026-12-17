import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Panel} from "./Common";
import archive from "../services/idspArchive.json";
import {indexURL,type Bulletin} from "../services/idsp";

const districts=[...new Set(archive.map(r=>r.district))].sort();
export function Idsp(){
  const [district,setDistrict]=useState("");
  const [year,setYear]=useState("");
  const rows=archive.filter(r=>(!district || r.district===district)&&(!year || r.year===Number(year)));
  const {data}=useQuery<{latest:Bulletin[];checked:number;failed:boolean}>({
    queryKey:["idsp-weekly"],staleTime:600000,retry:false,refetchInterval:21600000,
    queryFn:async({signal})=>{
      const r=await fetch("/idsp-weekly",{signal,credentials:"omit"});
      if(!r.ok)throw Error();
      return r.json();
    }
  });
  return <Panel title="IDSP · Maharashtra dengue archive" action={<a href={indexURL} target="_blank" rel="noreferrer">Weekly reports ↗</a>}>
    <small>2016–2025 · Provisional extraction from government outbreak reports. Cases may include unconfirmed diagnoses. Gaps in coverage do not imply zero cases.</small>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",margin:"14px 0"}}>
      <select aria-label="Archive district" value={district} onChange={e=>setDistrict(e.target.value)}>
        <option value="">All districts in archive</option>{districts.map(d=><option key={d}>{d}</option>)}
      </select>
      <select aria-label="Archive year" value={year} onChange={e=>setYear(e.target.value)}>
        <option value="">All years</option>{[...new Set(archive.map(r=>r.year))].map(y=><option key={y}>{y}</option>)}
      </select>
    </div>
    <details><summary>{rows.length} outbreak records · {rows.reduce((n,r)=>n+r.cases,0).toLocaleString("en-IN")} reported cases</summary>
      <div style={{maxHeight:300,overflow:"auto"}}><table style={{width:"100%",textAlign:"left"}}>
        <thead><tr><th>Year</th><th>Week</th><th>District</th><th>Cases</th><th>PDF page</th></tr></thead>
        <tbody>{rows.map(r=><tr key={r.id}><td>{r.year}</td><td>{r.week}</td><td>{r.district}</td><td>{r.cases}</td><td>{r.page}</td></tr>)}</tbody>
      </table></div>
    </details>
    {data?.latest?.length ? <div style={{marginTop:14}}>
      <small>{data.failed?"Cached":"Recent"} national bulletins · Separate from archive counts</small>
      <div style={{display:"flex",gap:14,flexWrap:"wrap"}}>{data.latest.map(r=><a key={r.url} href={r.url} target="_blank" rel="noreferrer">{r.year} week {r.week} ↗</a>)}</div>
    </div>:<small>Open Weekly reports for the official national bulletins.</small>}
  </Panel>;
}
