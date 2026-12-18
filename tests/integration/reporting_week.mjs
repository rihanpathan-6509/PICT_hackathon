// Exercise the reporting adapter without loading trained models or a replay kit.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { features } from '../../backend/app/core/utils.js';
const ids=Array.from({length:36},(_,i)=>'MH-D'+String(i+1).padStart(2,'0'));
const names=Object.fromEntries(ids.map(id=>[id,'Test '+id]));
const week={}, observations=[],reporting=[];
for(let i=22;i<=28;i++){
  const date='2024-10-'+i;
  const resources=[];
  for(const district_id of ids){
    const key={district_id,date};
    observations.push({...key,quality_flags:[],features:Object.fromEntries(features.map(f=>[f,f==='population'?100000:0]))});
    reporting.push({...key,expected_reports:2,received_reports:2,on_time_reports:2,backlog:0,affected_facility_ids:[]});
    resources.push({...key,staffed_beds:20,occupied_beds:7,dengue_occupied_beds:0,available_staff:3,stock_units:2});
  }
  week[date]={simulation_run_id:'sim_001',inference_run_id:'snap_'+i,data_mode:'simulation',feature_version:'v1',config_version:'v1',snapshot_version:'daily-v2',horizon_days:14,as_of_timestamp:date+'T18:29:59Z',observations:[...observations],reporting:[...reporting],resources,adjacency:[]};
}
const result=spawnSync(process.execPath,['scripts/run/check-statewide.mjs','backend'],{
  input:JSON.stringify({week,names}),encoding:'utf8',maxBuffer:8*1024*1024
});
if(result.error) throw result.error;
assert.equal(result.status,0,result.stderr);
assert.equal(JSON.parse(result.stdout).length,7);
console.log('PASS simulated reporting for 36 districts, seven days and 504 schedules');
