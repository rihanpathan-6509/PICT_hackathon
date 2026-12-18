import {expect,it} from "vitest";
import {bedCoverage,candidateCount} from "../services/coverage";
import type {District,Snapshot} from "../model";
import {pct} from "../model";

it("counts available alerts even when another district has incomplete data",()=>{
  const rows=[{id:"A"},{id:"B"}] as District[];
  const s={rows,summary:{active_candidate_alerts:6},issues:["alerts · partial"],
    alertsAvailable:true,alerts:[{district_id:"A"}],engines:{pulse:"partial"}} as unknown as Snapshot;
  expect(candidateCount(s,rows)).toBe(6);
  expect(candidateCount(s,rows.slice(0,1))).toBe(1);
  expect(candidateCount({...s,alertsAvailable:false},rows.slice(0,1))).toBeNull();
});
it("uses only matched bed observations and preserves missing data",()=>{
  const rows=[{beds:32804,occupied:5999},{beds:null,occupied:10},{beds:300,occupied:null}] as District[];
  const {beds,occupied,count}=bedCoverage(rows);
  expect(count).toBe(1);
  expect(pct(occupied!/beds!)).toBe("18.3%");
  expect(bedCoverage(rows.slice(1)).beds).toBeNull();
});
