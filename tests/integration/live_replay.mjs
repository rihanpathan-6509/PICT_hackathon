import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, registerHooks } from 'node:module';
import { pulsePriority, comparePriority } from '../../frontend/src/services/pulsePriority.ts';

const [root,port,file] = process.argv.slice(2);
assert.match(port,/^\d+$/);
const url = pathToFileURL(resolve(root,'backend/app/clients/ml.js'));
const deps = new Map();
for(const name of ['axios','zod']){
  try { createRequire(url).resolve(name); }
  catch {
    const path = createRequire(resolve(root,'frontend/package.json')).resolve(name);
    deps.set(name,pathToFileURL(path).href);
    console.log('Using frontend dependency',name);
  }
}
registerHooks({resolve(name,ctx,next){
  return deps.has(name) ? {url:deps.get(name),shortCircuit:true} : next(name,ctx);
}});
const {createClient} = await import(url);
const mlUrl = 'http://127.0.0.1:'+port;
const api = createClient({mlUrl,token:readFileSync(0,'utf8').trim()});
const input = JSON.parse(readFileSync(file,'utf8'));
assert.equal(input.data_mode,'simulation');
assert.equal(await createClient({mlUrl,token:'wrong'}).health(),'unavailable');
assert.equal(await api.health(),'ok');
const result = await api.invoke('infer',input);
const queue = result.pulse.filter(a=>a.candidate).sort(comparePriority);
assert.deepEqual(queue.map(pulsePriority),['high','high','watch','watch','watch','watch']);
assert.equal(queue[0].district_id,'MH-D16');
assert.equal(new Set(result.pulse.map(a=>a.alert_id)).size,36);
assert.equal(result.horizon.case_forecasts.length,36);
assert.ok(result.horizon.case_forecasts.every(f=>f.points.length===14));
assert.ok(result.nexus.some(g=>g.district_ids.includes('MH-D16') && g.district_ids.length>=3));
console.log('Authenticated inference passed',queue.length,'alerts',result.nexus.length,'groups');
const pin = {data_mode:input.data_mode,simulation_run_id:input.simulation_run_id,inference_run_id:input.inference_run_id};
const trial = await api.invoke('simulate',{...pin,district_id:queue[0].district_id,horizon_days:14,
  assumptions:{additional_staff:2,additional_supplies:5,mobile_icu_beds:1,additional_tests_per_day:10}});
for(const [kind,units] of Object.entries({staff:2,stock:5,icu:1,tests:10})){
  assert.equal(trial.result[kind+'_capacity'],trial.baseline[kind+'_capacity']+units);
}
console.log('Scenario passed',trial.baseline.staff_capacity,trial.result.staff_capacity);
const plan = await api.invoke('allocate',{...pin,resource_type:'staff',available_units:20,minimum_reserve:4});
const used = plan.allocations.reduce((total,r)=>total+r.allocated_units,0);
assert.ok(used<=16);
assert.equal(plan.status,'proposed');
assert.deepEqual(plan.constraints,{available_units:20,minimum_reserve:4});
assert.ok(plan.allocations.every(r=>r.requested_units===r.allocated_units+r.unmet_units));
console.log('Staff planning passed',used,'assigned,',plan.unmet_demand,'unmet');
const {writeFileSync}=await import('node:fs');
const {dirname}=await import('node:path');
writeFileSync(resolve(dirname(file),'live_alerts.json'),JSON.stringify({
  asOf:result.as_of_timestamp,alerts:queue,rows:queue.map(a=>({
    id:a.district_id,cases:a.evidence.find(e=>e.metric==='reported_cases')?.value,
    reliability:result.prism.find(r=>r.district_id===a.district_id)?.reliability
  }))
}));
