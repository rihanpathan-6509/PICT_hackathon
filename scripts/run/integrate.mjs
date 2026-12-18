import {json} from 'node:stream/consumers';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {pulsePriority} from '../../frontend/src/services/pulsePriority.ts';

const [backend,mode,port,path]=process.argv.slice(2);
import {setupReporting, verifyReporting, checkBrowser} from './simulation-reports.mjs';
const {key,names,week}=await json(process.stdin);
const input=JSON.parse(readFileSync(path,'utf8'));
const load=p=>import(pathToFileURL(resolve(backend,p)));
const require=createRequire(resolve(backend,'package.json'));
const {default:db}=await load('app/models/index.js');
const {connect,transaction,migrate}=await load('app/db/connect.js');
const {createApp}=await load('app/api/app.js');
const {createClient}=await load('app/clients/ml.js');
const {aggregateReports}=await load('app/services/reportSnapshots.js');
const {publish,workOnce}=await load('app/workers/replay.js');
const {simulation_run_id,data_mode,feature_version,config_version,snapshot_version,inference_run_id}=input;
assert.equal(data_mode,'simulation');
assert.equal(inference_run_id,'snapshot_20241021');
const run={simulation_run_id,data_mode};
const versions={feature_version,config_version,snapshot_version,graph_version:'mh-adm2-v1'};
const as_of_timestamp=new Date(input.as_of_timestamp);
const day='2024-10-21';
const district_ids=input.resources.map(r=>r.district_id);
assert.equal(new Set(district_ids).size,36);
const uri=process.env.TEST_MONGODB_URI;
assert.match(uri,/^mongodb:\/\/127\.0\.0\.1:\d+\/epiwatch_test\?/);
const client=createClient({mlUrl:'http://127.0.0.1:'+port,token:key,timeout:60000});
const result=await client.invoke('infer',input);
const uiPort=mode==='browser'?5189:Number(process.env.EPIWATCH_DEMO_PORT || 5188);
assert.ok(Number.isInteger(uiPort) && uiPort>=1024 && uiPort<=65535);
const origin='http://127.0.0.1:'+uiPort;
const password=randomUUID();
const email='state_admin@demo.invalid';
const ref={source_ref:'simulation-replay',source_version:snapshot_version};
let server,vite,worker,timer;
await connect(uri);
try {
  await migrate();
  const password_hash=await require('bcrypt').hash(password,12);
  await transaction(async()=>{
    await db.users.create({role:'state_admin',user_id:'demo_state',email_normalized:email,
      password_hash,active:true,district_ids,facility_ids:[]});
    const session=await db.runs.create({...run,...versions,start_date:day,end_date:Object.keys(week).sort().at(-1),
      district_ids,state_version:0,pending_job:'october',interactive:true});
    await db.districts.insertMany(district_ids.map(district_id=>({...ref,district_id,
      name:names[district_id],state_id:'MH',population:input.observations.find(o=>o.district_id===district_id && o.date===day).features.population,
      population_year:2024,geometry:null})));
    await db.surveillance.insertMany(input.observations.map(o=>({...ref,...run,...o,as_of_timestamp,
      reported_cases:o.features.cases_missing?null:o.features.case_count_input,
      fever_cases:o.features.fever_missing?null:o.features.fever_input,completeness:o.features.reporting_completeness})));
    await db.resources.insertMany(input.resources.map(r=>({...ref,...run,...r,as_of_timestamp,facility_id:'aggregate_'+r.district_id})));
    const job=await db.inferences.create({...run,...versions,inference_run_id,as_of_timestamp,
      job_id:'october',expected_state_version:0,idempotency_key:'october',lease_id:'october',status:'running'});
    await publish(session,job,result);
  });
  const prepare=await setupReporting({db,run,password_hash,ref,week,aggregateReports,names});
  const app=createApp({origin,secret:randomUUID(),secure:false},client,require('pino')({level:'warn'}));
  const agent=require('supertest').agent(app);
  const auth=await agent.post('/api/auth/login').send({email,password}).expect(200);
  const read=async(route,params={})=>(await agent.get('/api/'+route).query({simulation_run_id,inference_run_id,...params}).expect(200)).body.data;
  const overview=await read('overview');
  assert.equal(overview.districts.length,36);
  assert.equal(overview.summary.active_candidate_alerts,6);
  const alerts=await read('alerts',{from:day,to:day});
  assert.equal(alerts.filter(a=>pulsePriority(a)==='high').length,2);
  assert.equal(alerts.filter(a=>pulsePriority(a)==='watch').length,4);
  assert.equal((await read('forecast/MH-D16',{horizon_days:14})).points.length,14);
  assert.equal((await read('clusters')).length,5);
  assert.equal((await read('risk/MH-D16')).risk_index,result.prism.find(x=>x.district_id==='MH-D16').risk_index);
  console.log('Express + MongoDB + FastAPI verified',overview.summary);
  const scenario=await agent.post('/api/simulate')
    .set({Origin:origin,'X-CSRF-Token':auth.body.data.csrf_token,'Idempotency-Key':randomUUID()})
    .send({simulation_run_id,inference_run_id,district_id:'MH-D16',horizon_days:14,assumptions:{additional_staff:2}});
  assert.ok(scenario.ok,JSON.stringify(scenario.body.error));
  const {baseline,result:trial}=scenario.body.data;
  assert.equal(trial.staff_capacity,baseline.staff_capacity+2);
  console.log('Solapur What-if passed',baseline.staff_capacity,trial.staff_capacity);
  const plan=await agent.post('/api/allocate')
    .set({Origin:origin,'X-CSRF-Token':auth.body.data.csrf_token,'Idempotency-Key':randomUUID()})
    .send({simulation_run_id,inference_run_id,resource_type:'staff',available_units:20,minimum_reserve:4});
  assert.ok(plan.ok,JSON.stringify(plan.body.error));
  assert.ok(plan.body.data.allocations.reduce((n,r)=>n+r.allocated_units,0)<=16);
  console.log('Staff allocation reserve check passed');
  if(mode==='test') await verifyReporting({app,require,origin,password,run,db,client,workOnce,prepare});
  if(mode==='serve'||mode==='browser'){
    timer=setInterval(()=>{
      if(!worker) worker=workOnce(client,console,prepare).catch(console.error).finally(()=>{worker=null});
    },750);
    server=app.listen(0,'127.0.0.1');
    await new Promise((ok,fail)=>server.once('listening',ok).once('error',fail));
    const frontend=resolve(backend,'../frontend');
    const {createServer}=await load('../frontend/node_modules/vite/dist/node/index.js');
    process.env.VITE_DATA_MODE='backend';
    const target='http://127.0.0.1:'+server.address().port;
    vite=await createServer({root:frontend,server:{host:'127.0.0.1',port:uiPort,strictPort:true,proxy:{'/api':{target,changeOrigin:false}}}});
    await vite.listen();
    if(mode==='browser'){
      const {chromium}=await load('../frontend/node_modules/playwright/index.mjs');
      const browser=await chromium.launch({executablePath:process.env.EPIWATCH_CHROMIUM_PATH || undefined,headless:true});
      const page=await browser.newPage({viewport:{width:1440,height:950}});
      const failures=[];
      page.on('pageerror',e=>failures.push(e.message));
      page.on('response',r=>{
        if(r.url().startsWith(origin+'/api/') && r.status()>=400 && r.status()!==401)
          failures.push([r.status(),new URL(r.url()).pathname]);
      });
      try{
        await page.goto(origin,{waitUntil:'domcontentloaded'});
        await page.locator('input[type=email]').fill(email,{timeout:20000});
        await page.locator('input[type=password]').fill(password);
        await page.locator('input[type=password]').press('Enter');
        await page.getByText('Priority alerts',{exact:true}).first().waitFor({timeout:20000});
        for(const width of [1842,1440]){
          await page.setViewportSize({width,height:950});
          await page.evaluate(()=>document.fonts.ready);
          const sidebar=await page.locator('[data-slot="sidebar-container"]').first().boundingBox();
          const main=await page.locator('main').first().boundingBox();
          const metric=await page.getByText('High-risk districts',{exact:true}).first().boundingBox();
          assert.ok(sidebar && main && metric && sidebar.width>40 && sidebar.width<width*.35 &&
            main.x>=sidebar.x+sidebar.width-2 && main.width>width*.6 && main.y<50 &&
            metric.y>=0 && metric.y+metric.height<950,JSON.stringify({sidebar,main,metric}));
          console.log('Desktop layout verified',width,sidebar.width,main.width);
        }
        await page.locator('a[href="/pulse"]').first().click({timeout:6000});
        await page.getByText('Candidate ranking',{exact:true}).waitFor({timeout:15000});
        await page.getByText('Solapur',{exact:true}).first().waitFor({state:'attached',timeout:7000});
        const body=await page.locator('body').innerText();
        assert.ok(body.includes('High priority') && body.includes('Watchlist'));
        await page.locator('a[href="/data-trust"]').first().click();
        await page.getByText('Engine availability',{exact:true}).waitFor();
        await page.getByText('Anomaly scores for 30/36 (83%)',{exact:true}).waitFor({timeout:6000});
        const trust=await page.locator('body').innerText();
        console.log(trust.split('Engine availability').pop().split('Versions in view')[0]);
        assert.ok(trust.includes('Risk scores for 30/36 (83%)') && trust.includes('Bhandara') && trust.includes('Washim'));
        page.on('dialog',dialog=>dialog.accept());
        page.setDefaultTimeout(7000);
        const visit=async(route,title)=>{
          await page.locator('a[href="/'+route+'"]').first().click();
          await page.getByText(title,{exact:true}).first().waitFor();
          console.log('Opened',route);
        };
        const submit=async(path,button)=>{
          const [response]=await Promise.all([
            page.waitForResponse(r=>r.url()===origin+'/api/'+path && r.request().method()==='POST'),
            button.click()
          ]);
          assert.ok(response.ok(),path+' '+response.status());
          return (await response.json()).data;
        };
        await visit('echo','Reporting completeness');
        await visit('nexus','Cluster evolution');
        await visit('horizon','Daily trajectory');
        await visit('prism','Investigation ranking');
        await visit('shield','What if staffing increases?');
        const comparison=await submit('simulate',page.getByRole('button',{name:'Compare scenario'}));
        assert.equal(comparison.result.staff_capacity,comparison.baseline.staff_capacity+comparison.assumptions.additional_staff);
        await visit('bridge','New investigation');
        const form=page.locator('form').filter({has:page.locator('[name="assigned_user_id"]')});
        await form.locator('[name="assigned_user_id"]').fill('demo_state');
        await form.locator('[name="notes"]').fill('Review simulated district signal and verify source reports.');
        const investigation=await submit('investigation/plan',form.locator('button.primary'));
        assert.equal(investigation.assigned_user_id,'demo_state');
        await visit('monitoring','Reporting Monitor');
        await visit('accounts','Reporter Accounts & Assignments');
        await visit('settings','Officer settings');
        await visit('help','Using EpiWatch');
        await visit('bridge','Review history & case actions');
        await page.getByText(investigation.investigation_id,{exact:true}).first().waitFor();
        await checkBrowser(page,origin,password,submit);
        assert.deepEqual(failures,[]);
        console.log('React login, dashboard and Pulse tiers passed');
      }catch(error){
        console.log(failures,(await page.locator('body').innerText()).slice(0,550));
        throw error;
      }finally{await browser.close()}
    }else{
      console.log('Also available: hospital_reporter, laboratory_reporter, district_officer, analyst @demo.invalid. Select any of 36 districts and submit both channels before each advance, 22-28 Oct. District officers: district_officer.mh-d01 through district_officer.mh-d36 @demo.invalid.');
      console.log('Local demo',origin,email,'temporary password:',password);
      await new Promise(ok=>process.once('SIGINT',ok));
    }
  }
} finally {
  clearInterval(timer);
  await worker;
  await vite?.close();
  server?.close();
  await db.runs.db.close();
}
