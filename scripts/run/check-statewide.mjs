import {setupReporting} from './simulation-reports.mjs';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {week,names}=JSON.parse(readFileSync(0,'utf8'));
const following=week['2024-10-22'];
const load=p=>import(pathToFileURL(resolve(process.argv[2],'app',p)));
const {default:db}=await load('models/index.js');
const {aggregateReports}=await load('services/reportSnapshots.js');
const {inferenceRequest}=await load('validators/ml.js');
const saved={};
for(const key of ['facilities','schedules','users','surveillance','resources']){
  db[key].insertMany=async docs=>{
    for(const doc of docs) await new db[key](doc).validate();
    saved[key]=docs;
  };
}
const run={simulation_run_id:following.simulation_run_id,data_mode:'simulation'};
const ref={source_ref:'simulation-replay',source_version:following.snapshot_version};
const prepare=await setupReporting({db,run,password_hash:'fixture',ref,week,names,aggregateReports});
const ids=following.resources.map(r=>r.district_id);
assert.equal(saved.facilities.length,72);
assert.equal(new Set(saved.schedules.map(r=>r.report_id)).size,504);
for(const role of ['hospital_reporter','laboratory_reporter']){
  const account=saved.users.find(u=>u.role===role);
  assert.equal(account.facility_ids.length,36);
  assert.deepEqual(account.district_ids,ids);
}
assert.equal(new Set(saved.users.filter(u=>u.role==='district_officer').map(u=>u.district_ids[0])).size,36);
const job={...run,inference_run_id:'trial_36',as_of_timestamp:new Date(following.as_of_timestamp)};
const session={...run,district_ids:ids};
const day='2024-10-22';
const payloads=[];
db.payloads.find=()=>({lean:async()=>payloads});
db.schedules.aggregate=async pipeline=>saved.schedules.filter(s=>s.due_at<=pipeline[0].$match.due_at.$lte).map(s=>({...s,events:payloads.some(p=>p.payload_ref===s.report_id)
  ?[{accepted_at:s.due_at,revision:1,payload_ref:s.report_id,field_completeness:1,warnings:[]}]:[]}));
const baseline=await prepare(session,job);
assert.deepEqual(baseline.input.observations,following.observations);
for(const s of saved.schedules.filter(s=>s.period_end===day)){
  const i=ids.indexOf(s.district_id);
  payloads.push({channel:s.channel,payload_ref:s.report_id,payload:s.channel==='lab'?
    {valid_tests:50,positive_tests:i}:{fever_visits:100+i}});
}
const partial=payloads.pop();
const half=await prepare(session,job);
const obs=half.input.observations.find(o=>o.district_id===saved.schedules.at(-1).district_id && o.date===day);
assert.equal(obs.features.lab_missing,1);
assert.equal(obs.features.reporting_completeness,0.5);
assert.equal(half.input.observations.filter(o=>o.date===day && o.quality_flags.includes('INCOMPLETE_REPORTING')).length,1);
payloads.push(partial);
const result=await prepare(session,job);
inferenceRequest.parse(result.input);
await result.persist();
for(const [i,id] of ids.entries()){
  const match=r=>r.district_id===id && r.date===day;
  const row=saved.surveillance.find(match);
  assert.equal(row.fever_cases,100+i);
  assert.equal(row.features.positivity_input,i/50);
  assert.equal(row.features.case_count_input,following.observations.find(match).features.case_count_input);
  assert.equal(result.input.reporting.find(match).received_reports,2);
}
const requests=[result.input];
for(const [dayNumber,stamp] of Object.keys(week).sort().entries()){
  if(!dayNumber) continue;
  const next=await prepare(session,{...job,as_of_timestamp:new Date(week[stamp].as_of_timestamp),inference_run_id:'trial_day_'+dayNumber});
  inferenceRequest.parse(next.input);
  assert.deepEqual(next.input.resources,week[stamp].resources);
  assert.equal(next.input.observations.at(-1).date,stamp);
  assert.equal(next.input.observations.filter(o=>o.quality_flags.includes('PORTAL_INPUTS')).length,36);
  assert.equal(next.input.observations.find(o=>o.date===day && o.district_id===ids[0]).features.fever_input,100);
  assert.deepEqual(next.input.observations.filter(o=>o.date===stamp),week[stamp].observations.filter(o=>o.date===stamp));
  // Check that a submission on each later day edits only that day.
  const start=payloads.length;
  for(const slot of saved.schedules.filter(s=>s.period_end===stamp && s.district_id===ids[0])){
    payloads.push({channel:slot.channel,payload_ref:slot.report_id,payload:slot.channel==='lab'?
      {valid_tests:40,positive_tests:dayNumber}:{fever_visits:200+dayNumber}});
  }
  const changed=await prepare(session,{...job,as_of_timestamp:new Date(week[stamp].as_of_timestamp)});
  const obs=changed.input.observations.find(o=>o.district_id===ids[0] && o.date===stamp);
  assert.equal(obs.features.fever_input,200+dayNumber);
  assert.equal(obs.features.positivity_input,dayNumber/40);
  assert.equal(changed.input.observations.find(o=>o.district_id===ids[0] && o.date===day).features.fever_input,100);
  payloads.length=start;
  requests.push(next.input);
}
await assert.rejects(prepare(session,{...job,as_of_timestamp:new Date('2024-10-29T18:29:59Z')}),/week has ended/);
process.stdout.write(JSON.stringify(requests));
