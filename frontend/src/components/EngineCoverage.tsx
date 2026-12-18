import type { District, Snapshot } from "../model";
import { Badge, Panel } from "./Common";

const explanations: Record<string,string> = {
  UNSCORED_DISTRICT: "Some districts lack a reliable anomaly score.",
  INCOMPLETE_SPATIAL_CONTEXT: "Missing or unreliable district evidence limits cluster assessment.",
  INCOMPLETE_CAPACITY: "Some capacity figures are missing. Case forecasts can still be available.",
  INCOMPLETE_EVIDENCE: "Some risk assessments have incomplete supporting data.",
  DEPENDENCY_DEGRADED: "Planning depends on incomplete upstream results. Check local capacity before comparing scenarios.",
  LATE_REPORTS: "Reports arrived late",
  MISSING_FOREST_INPUT: "A model input is missing",
  INCOMPLETE_REPORTING: "Some reports are missing",
  INSUFFICIENT_HISTORY: "Too few earlier observations",
  MISSING_INPUTS: "Some inputs are missing",
  LOW_COVERAGE: "Too few reports received",
  BACKLOG: "Reporting backlog",
};
export function explain(code:string){
  return explanations[code] ?? code.toLowerCase().replaceAll("_"," ");
}
export function coverage(count:number,total:number){
  return total ? count+"/"+total+" ("+Math.round(count/total*100)+"%)" : "Unavailable";
}

export function EngineCoverage({s,rows}:{s:Snapshot;rows:District[]}){
  const byDistrict=new Map(s.pulseRows?.filter(a=>a.date===s.date).map(a=>[a.district_id,a]));
  const complete=rows.length>0 && rows.every(r=>byDistrict.has(r.id));
  const scored=rows.filter(r=>byDistrict.get(r.id)?.anomaly_score!=null);
  const missing=new Map<string,string[]>();
  if(complete) for(const r of rows){
    const a=byDistrict.get(r.id)!;
    if(a.anomaly_score!=null) continue;
    const reason=a.evidence.find(e=>e.metric==="quality")?.value;
    const label=reason==="MISSING_FOREST_INPUT" && a.evidence.some(e=>e.metric==="positivity"&&e.value==null)
      ? "Lab positivity unavailable" : typeof reason==="string"?explain(reason):"No score available";
    missing.set(label,[...(missing.get(label)??[]),r.name]);
  }
  const detail=rows.length>0 && rows.every(r=>r.detailLoaded===true);
  const noCapacity=detail?rows.filter(r=>r.beds==null):[];
  const linked = new Set(s.clusters.flatMap(c => [...c.district_ids, ...c.watch_district_ids]));
  const staffing = rows.filter(r => r.demands.some(d =>
    d.resource_type === "staff" && d.gap != null && d.available_capacity != null && d.projected_demand != null
  ));
  const lines:Record<string,string>={
    nexus: s.issues.some(issue => issue.startsWith("clusters"))
      ? "Cluster membership data incomplete"
      : "Districts in a cluster or on watch " + coverage(rows.filter(r => linked.has(r.id)).length, rows.length),
    shield: detail
      ? "Districts with staff gap estimates " + coverage(staffing.length, rows.length)
      : "Staff gap coverage unavailable until district details load",
    pulse:complete?"Anomaly scores for "+coverage(scored.length,rows.length):"",
    prism:"Risk scores for "+coverage(rows.filter(r=>r.risk!=null).length,rows.length),
    horizon:detail?"Districts with case forecasts "+coverage(rows.filter(r=>r.points.some(p=>p.predicted_cases!=null)).length,rows.length):"",
    echo:detail?"Reporting completeness measured for "+coverage(rows.filter(r=>r.expected!=null && r.expected>0 && r.received!=null).length,rows.length):"",
  };
  return <Panel title="Engine availability">
    <small>Coverage uses visible districts. Partial results can still be used where data is available.</small>
    {Object.entries(s.engines).map(([name,status])=>{
      const reason=s.engineReasons?.[name];
      return <div className="row" key={name} style={{gap:12,paddingBlock:10,alignItems:"flex-start"}}>
        <div style={{minWidth:0}}>
          <b>{name.charAt(0).toUpperCase()+name.slice(1)}</b>
          {status!=="unavailable" && lines[name] && <div>{lines[name]}</div>}
          {reason && <small title={reason}>{explain(reason)}</small>}
          {name==="pulse" && [...missing].map(([label,names])=>
            <div key={label}><small>{label} · {names.join(", ")}</small></div>)}
          {name==="horizon" && noCapacity.length>0 && noCapacity.length<rows.length &&
            <div><small>Bed count unavailable · {noCapacity.map(r=>r.name).join(", ")}</small></div>}
        </div>
        <Badge value={status}/>
      </div>;
    })}
    {!Object.keys(s.engines).length && <p>Engine status unavailable</p>}
    <small>Versions in view · {[...new Set([...rows.flatMap(d=>[d.model,d.version]),...s.alerts.map(a=>a.model_version)].filter(Boolean))].join(" · ")||"Unavailable"}</small>
  </Panel>;
}
