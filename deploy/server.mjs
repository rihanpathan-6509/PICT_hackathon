import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import db from '../backend/app/models/index.js';
import { connect, migrate, transaction } from '../backend/app/db/connect.js';
import { createApp } from '../backend/app/api/app.js';
import { createClient } from '../backend/app/clients/ml.js';
import { config } from '../backend/app/core/config.js';
import { aggregateReports } from '../backend/app/services/reportSnapshots.js';
import { publish, workOnce } from '../backend/app/workers/replay.js';
import { setupReporting } from '../scripts/run/simulation-reports.mjs';
import { whoURL } from '../frontend/src/services/who.ts';
import { indexURL, bulletins } from '../frontend/src/services/idsp.ts';

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const express = require('express'), bcrypt = require('bcrypt'), logger = require('pino')();
const settings = config();
settings.allowedOrigins = [settings.origin, 'https://epiwatch-pict-swanand.vercel.app'];
const client = createClient(settings);
const read = name => JSON.parse(readFileSync(resolve('data/processed/sim_001_v2',name),'utf8'));
let input=read('replay_request.json'), names=read('district_names.json');
const following=read('following_request.json');
const { simulation_run_id, data_mode, feature_version, config_version, snapshot_version, inference_run_id } = input;
const run={simulation_run_id,data_mode}, versions={feature_version,config_version,snapshot_version,graph_version:'mh-adm2-v1'};
const as_of_timestamp=new Date(input.as_of_timestamp), day='2024-10-21';
const district_ids=input.resources.map(r=>r.district_id);
if(data_mode!=='simulation' || new Set(district_ids).size!==36) throw Error('Invalid simulation bundle');
const ref={source_ref:'simulation-replay',source_version:snapshot_version};
await connect(process.env.MONGODB_URI,{maxPoolSize:10,minPoolSize:0,maxIdleTimeMS:60000}); await migrate();
const existing=await db.runs.findOne(run).lean();
const password=process.env.DEMO_PASSWORD;
if(!password || Buffer.byteLength(password)<12 || Buffer.byteLength(password)>72) throw Error('DEMO_PASSWORD required');
let prepare;
if(!existing){
  const result=await client.invoke('infer',input);
  if(Object.values(result.engine_statuses).some(s=>s.status==='unavailable')) throw Error('Inference incomplete');
  const password_hash=await bcrypt.hash(password,12);
  await transaction(async()=>{
    await db.users.create({role:'state_admin',user_id:'demo_state',email_normalized:'state_admin@demo.invalid',
      password_hash,active:true,district_ids,facility_ids:[]});
    const session=await db.runs.create({...run,...versions,start_date:day,end_date:'2024-10-22',district_ids,state_version:0,pending_job:'october',interactive:true});
    await db.districts.insertMany(district_ids.map(district_id=>({...ref,district_id,
      name:names[district_id],state_id:'MH',population:input.observations.find(o=>o.district_id===district_id && o.date===day).features.population,
      population_year:2024,geometry:null})));
    await db.surveillance.insertMany(input.observations.map(o=>({...ref,...run,...o,as_of_timestamp,
      reported_cases:o.features.cases_missing?null:o.features.case_count_input,
      fever_cases:o.features.fever_missing?null:o.features.fever_input,completeness:o.features.reporting_completeness})));
    await db.resources.insertMany(input.resources.map(r=>({...ref,...run,...r,as_of_timestamp,facility_id:'aggregate_'+r.district_id})));
    const job=await db.inferences.create({...run,...versions,inference_run_id,as_of_timestamp,job_id:'october',
      expected_state_version:0,idempotency_key:'october',lease_id:randomUUID(),status:'running'});
    await publish(session,job,result);
    prepare=await setupReporting({db,run,password_hash,ref,following,aggregateReports});
  });
} else {
  prepare=await setupReporting({db,run,ref,following,aggregateReports,initialize:false});
  if(existing.current_inference_run_id===inference_run_id) await client.invoke('infer',input);
  else {
    const job=await db.inferences.findOne({...run,inference_run_id:existing.current_inference_run_id}).lean();
    if(!job) throw Error('Missing current inference');
    await client.invoke('infer',(await prepare(existing,job)).input);
  }
}
input=null;
names=null;
global.gc?.();
const api=createApp(settings,client,logger);
api.set('trust proxy',1);
const app=express();
app.disable('x-powered-by');
app.set('trust proxy',1);
app.get('/who-reports',async(req,res)=>{
  try{const upstream=await fetch(whoURL,{signal:AbortSignal.timeout(12000)});
    if(!upstream.ok)throw Error();res.set('Cache-Control','public,max-age=900').json(await upstream.json());
  }catch{res.status(502).json({error:'WHO unavailable'})}
});
let latest=[],checked=0,failed=false,next=0,pending;
app.get('/idsp-weekly',async(req,res)=>{
  if(!pending && Date.now()>=next)pending=(async()=>{
    try{const r=await fetch(indexURL,{signal:AbortSignal.timeout(18000),redirect:'error'});
      if(!r.ok)throw Error();const data=bulletins(await r.text());if(!data.length)throw Error();
      latest=data.slice(0,5);checked=Date.now();failed=false;
    }catch{failed=true}
    next=Date.now()+(failed?600000:21600000);
  })().finally(()=>{pending=null});
  await pending;res.json({latest,checked,failed});
});
app.use((req,res,next)=>req.path==='/health'||req.path.startsWith('/api/')?api(req,res,next):next());
app.use(express.static(resolve('frontend/dist'),{index:false}));
app.get('/{*path}',(req,res)=>res.sendFile(resolve('frontend/dist/index.html')));
const server=app.listen(settings.port,'0.0.0.0',()=>logger.info('EpiWatch ready'));
let stopping=false,timer;
async function poll(){try{await workOnce(client,logger,prepare)}catch{logger.error('Worker unavailable')}
  if(!stopping)timer=setTimeout(poll,1000);
}
poll();
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{stopping=true;clearTimeout(timer);server.close(()=>db.runs.db.close())});
