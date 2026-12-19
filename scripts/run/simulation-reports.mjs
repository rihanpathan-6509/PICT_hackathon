import {pulsePriority} from '../../frontend/src/services/pulsePriority.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const district_id='MH-D16', date='2024-10-22';
const facilities={hospital:'DEMO-F01',lab:'DEMO-L01'};
const reportId=channel=>[facilities[channel],channel,date].join('_');

// Each portal represents a synthetic district aggregate. Keep Solapur's existing
// IDs for saved examples. Untouched districts keep their dated replay inputs.
export async function setupReporting({db,run,password_hash,ref,week,aggregateReports,names,hashForAccount}){
  const days=Object.keys(week).sort();
  assert.equal(days.length,7);
  const following=week[days[0]];
  days.forEach((day,i)=>{
    assert.equal(day,new Date(Date.parse(date)+i*86400000).toISOString().slice(0,10));
    assert.equal(week[day].simulation_run_id,run.simulation_run_id);
    assert.equal(week[day].data_mode,'simulation');
  });
  assert.equal(following.simulation_run_id,run.simulation_run_id);
  assert.equal(following.data_mode,'simulation');
  const ids=following.resources.map(r=>r.district_id);
  assert.equal(new Set(ids).size,36);
  assert.equal(ids.length,36);
  const sites=[],schedules=[],users=[];
  function account(role,district_ids,facility_ids=[],suffix=''){
    users.push({user_id:'demo_'+role+suffix.replace('.','_'),role,
      email_normalized:role+suffix+'@demo.invalid',password_hash,active:true,district_ids,facility_ids});
  }
  for(const id of ids){
    assert.ok(names[id]);
    for(const channel of ['hospital','lab']){
      const type=channel==='lab'?'laboratory':'hospital';
      const facility_id=id===district_id ? facilities[channel] : id+'-'+channel;
      sites.push({...ref,district_id:id,facility_id,name:names[id]+' demo '+type,
        facility_type:type,location:null,operational_from:'2024-10-21',capabilities:[channel],synthetic:true});
      for(const date of days) schedules.push({...run,report_id:[facility_id,channel,date].join('_'),district_id:id,facility_id,
        channel,period_start:date,period_end:date,eligible:true,due_at:new Date(date+'T17:00:00Z')});
    }
    account('district_officer',[id],[],'.'+id.toLowerCase());
  }
  account('district_officer',[district_id]);
  account('analyst',ids);
  for(const channel of ['hospital','lab']){
    account(channel==='lab'?'laboratory_reporter':'hospital_reporter',ids,
      sites.filter(f=>f.capabilities.includes(channel)).map(f=>f.facility_id));
  }
  await db.facilities.insertMany(sites);
  await db.schedules.insertMany(schedules);
  if (hashForAccount) {
    for (const user of users) user.password_hash = await hashForAccount(user.email_normalized);
  }
  await db.users.insertMany(users);
  return prepareReportingWeek({db,run,ref,week,aggregateReports});
}

export function prepareReportingWeek({db,run,ref,week,aggregateReports}){
  const days=Object.keys(week).sort();
  const ids=week[days[0]].resources.map(row=>row.district_id);
  return async (session,job)=>{
    const {as_of_timestamp,inference_run_id}=job;
    assert.equal(job.simulation_run_id,run.simulation_run_id);
    const target=as_of_timestamp.toISOString().slice(0,10);
    const following=week[target];
    assert.ok(following,'Reporting week has ended');
    assert.equal(+as_of_timestamp,Date.parse(following.as_of_timestamp));
    const rows=await aggregateReports(session,as_of_timestamp,date);
    const input=structuredClone(following);
    input.inference_run_id=inference_run_id;
    const applied=new Map();
    // Reapply accepted revisions through this cutoff so the rolling model history
    // retains previous portal days without changing previously published snapshots.
    for(const day of days.filter(d=>d<=target)) for(const id of ids){
      const matches=r=>r.district_id===id && r.date===day;
      const coverage=rows.reporting.find(matches);
      assert.equal(coverage?.expected_reports,2);
      if(!coverage.received_reports) continue;
      const report=rows.surveillance.find(matches);
      const obs=input.observations.find(matches);
      for(const field of ['fever_input','fever_missing','positivity_input','lab_missing','reporting_completeness'])
        obs.features[field]=report.features[field];
      Object.assign(input.reporting.find(matches),coverage);
      const flags=obs.quality_flags.filter(f=>!['INCOMPLETE_REPORTING','LAB_MISSING','FEVER_MISSING'].includes(f));
      if(coverage.received_reports<coverage.expected_reports) flags.push('INCOMPLETE_REPORTING');
      if(obs.features.lab_missing) flags.push('LAB_MISSING');
      if(obs.features.fever_missing) flags.push('FEVER_MISSING');
      obs.quality_flags=[...new Set([...flags,'SIMULATED_CASES','PORTAL_INPUTS'])];
      applied.set(id+"/"+day,report);
    }
    return {input,async persist(){
      await db.surveillance.insertMany(input.observations.map(o=>{
        const report=applied.get(o.district_id+"/"+o.date);
        return {...ref,...run,...o,as_of_timestamp,
          reported_cases:o.features.cases_missing?null:o.features.case_count_input,
          fever_cases:o.features.fever_missing?null:o.features.fever_input,completeness:o.features.reporting_completeness,
          ...(report?{source_ref:'simulation-and-report-ledger',valid_tests:report.valid_tests,
            positive_tests:report.positive_tests,suspected_dengue_visits:report.suspected_dengue_visits,
            dengue_admissions:report.dengue_admissions}:{})};
      }));
      await db.resources.insertMany(input.resources.map(r=>({...ref,...run,...r,as_of_timestamp,facility_id:'aggregate_'+r.district_id})));
    }};
  };
}

export async function verifyReporting({app,require,origin,password,run,db,client,workOnce,prepare}){
  const {simulation_run_id}=run;
  async function login(role){
    const agent=require('supertest').agent(app);
    const auth=await agent.post('/api/auth/login').send({email:role+'@demo.invalid',password}).expect(200);
    return {agent,async post(path,body){
      const res=await agent.post('/api/'+path).set({Origin:origin,'X-CSRF-Token':auth.body.data.csrf_token,
        'Idempotency-Key':randomUUID()}).send({simulation_run_id,...body});
      assert.ok(res.ok,path+' '+JSON.stringify(res.body.error));
      return res.body.data;
    }};
  }
  const session=await db.runs.findOne(run).lean();
  const job={simulation_run_id,as_of_timestamp:new Date(date+'T18:29:59Z'),inference_run_id:'control_20241022'};
  const control=(await prepare(session,job)).input;
  const sol=r=>r.district_id===district_id && r.date===date;
  assert.equal(control.observations.filter(r=>r.date===date).length,36);
  assert.ok(!control.observations.find(sol).quality_flags.includes('PORTAL_INPUTS'));
  assert.equal(await db.schedules.countDocuments(run),504);
  for(const [channel,payload] of Object.entries({
    hospital:{fever_visits:145,suspected_dengue_visits:46,admissions:15,discharges:9,dengue_admissions:8,
      outpatient_visits:330,emergency_visits:22,referrals:2},
    lab:{test_type:'mixed',test_order_id:'ORD-01',confirmation_event_id:'EVT-01',valid_tests:30,
      positive_tests:9,negative_tests:21,invalid_tests:1,inconclusive_tests:1,tests_ordered:36,tests_completed:32,pending_tests:4}
  })){
    const user=await login(channel==='lab'?'laboratory_reporter':'hospital_reporter');
    const visible=await user.agent.get('/api/facilities').query({simulation_run_id,district_id,
      inference_run_id:session.current_inference_run_id,page:1,limit:50}).expect(200);
    assert.deepEqual(visible.body.data.map(f=>f.facility_id),[facilities[channel]]);
    const schedules=await user.agent.get('/api/reports/schedules').query({simulation_run_id,facility_id:facilities[channel]}).expect(200);
    const schedule=schedules.body.data.find(s=>s.report_id===reportId(channel));
    assert.ok(schedule?.clock && schedule.can_submit && schedule.status==='due',JSON.stringify(schedule));
    console.log('PASS assigned facility and due schedule',channel);
    await user.post('reports/'+channel,{facility_id:facilities[channel],report_id:reportId(channel),channel,
      period_start:date,period_end:date,submitted_at:schedule.clock,revision:1,is_nil:false,payload});
  }
  const admin=await login('state_admin');
  const {inference_run_id}=await admin.post('replay/day',{target_date:date,expected_state_version:1});
  await workOnce(client,console,prepare);
  const published=await db.inferences.findOne({inference_run_id}).lean();
  assert.ok(['partial','succeeded'].includes(published.status),published.error_summary);
  const row=await db.surveillance.findOne({...run,district_id,date}).lean();
  assert.equal(row.features.fever_input,145);
  assert.equal(row.features.positivity_input,0.3);
  assert.equal(row.reported_cases,control.observations.find(sol).features.case_count_input);
  const officer=await login('district_officer');
  const read=async(path,params={})=>(await officer.agent.get('/api/'+path).query({simulation_run_id,inference_run_id,...params}).expect(200)).body.data;
  const forecast=await read('forecast/'+district_id,{horizon_days:14});
  assert.equal(forecast.points.length,14);
  const alert=(await read('alerts',{from:date,to:date})).find(r=>r.district_id===district_id);
  assert.ok(row.quality_flags.includes('PORTAL_INPUTS'));
  console.log('Solapur published tier',pulsePriority(alert),alert.alert_id);
  assert.ok(alert.alert_id && alert.candidate);
  assert.equal(pulsePriority(alert),'high');

  const plan=await officer.post('investigation/plan',{inference_run_id,district_id,alert_id:alert.alert_id,
    assigned_user_id:'demo_district_officer',notes:'Verify simulated signal against source reports.'});
  assert.equal(plan.alert_id,alert.alert_id);
  assert.equal(plan.status,'open');
  const saved=(await read('investigations',{page:1,limit:50})).find(r=>r.investigation_id===plan.investigation_id);
  assert.equal(saved?.alert_id,alert.alert_id);
  assert.equal(saved?.status,'open');
  assert.equal((await db.runs.findOne(run).lean()).state_version,2);
  assert.equal((await db.surveillance.findOne({...run,district_id,date:'2024-10-21',
    as_of_timestamp:session.current_as_of_timestamp}).lean()).source_ref,'simulation-replay');
  console.log('PASS Solapur reports, FastAPI inference, 14-day forecast, candidate alert and officer investigation',plan.investigation_id);
}

export async function checkBrowser(page,origin,password,submit){
  page.setDefaultTimeout(20000);
async function login(role, customPassword = password) {
  await page.getByLabel("Officer email").fill(role.includes("@") ? role : role+"@demo.invalid");
  await page.getByLabel("Password", {exact:true}).fill(customPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function logout() {
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact:true }).waitFor();
  await page.goto(origin);
}

  await logout();
  await login("hospital_reporter");
  await page.getByRole("heading", { name: "Hospital Reporting Portal" }).waitFor();
  await page.locator("tr", { hasText: "DEMO-F01_hospital_2024-10-22" }).getByRole("button", { name: "Submit" }).click();
  for (const [label,value] of [
    [/^Fever visits/i,"145"],[/^Suspected dengue visits/i,"46"],[/^All admissions/i,"15"],[/^Discharges/i,"9"],[/^Outpatient visits/i,"330"],[/^Emergency visits/i,"22"],[/^Dengue admissions/i,"8"],[/^Referrals/i,"2"]
  ]) await page.getByLabel(label).fill(value);
  await page.getByRole("button", { name: "Submit report" }).click();
  await page.getByText(/Accepted · DEMO-F01_hospital_2024-10-22/).waitFor();

  await logout();
  await login("laboratory_reporter");
  await page.getByRole("heading", { name: "Laboratory Reporting Portal" }).waitFor();
  await page.locator("tr", {hasText:"DEMO-L01_lab_2024-10-22"}).getByRole("button",{name:"Submit"}).click();
  await page.getByLabel(/^Test order reference/i).fill("ORD-01");
  await page.getByLabel(/^Confirmation event reference/i).fill("EVT-01");
  await page.getByLabel(/^Test type/i).selectOption("mixed");
  for(const [label,value] of [[/^Tests ordered/i,"36"],[/^Tests completed/i,"32"],[/^Pending tests/i,"4"],[/^Valid tests/i,"30"],[/^Positive tests/i,"9"],[/^Negative tests/i,"21"],[/^Invalid tests/i,"1"],[/^Inconclusive tests/i,"1"]]) await page.getByLabel(label).fill(value);
  await page.getByText(/30% \(9 positive \/ 30 valid\)/).waitFor();
  await page.getByRole("button",{name:"Submit report"}).click();
  await page.getByText(/30% \(positive tests \/ valid tests/).waitFor();

  await logout();
  await login("state_admin");
  await page.getByRole("button",{name:"Next day"}).click();
  await page.waitForFunction(()=>document.querySelector("input[type=date]")?.value==="2024-10-22",null,{timeout:65000});
  await logout();
  await login("district_officer");
  await page.getByRole("heading",{name:"District intelligence"}).waitFor();
  await page.locator('a[href="/bridge"]').first().click();
  const select=page.getByLabel('Linked alert',{exact:true});
  await select.locator('option').nth(1).waitFor({state:'attached'});
  await select.selectOption({index:1});
  const alert=await select.inputValue();
  assert.ok(alert);
  const form=page.locator('form').filter({has:select});
  await form.locator('[name="notes"]').fill('Verify Solapur simulated alert using the reporting ledger.');
  const plan=await submit('investigation/plan',form.locator('button.primary'));
  assert.equal(plan.alert_id,alert);
  assert.equal(plan.district_id,district_id);
  await page.reload();
  await page.getByText(plan.investigation_id,{exact:true}).first().waitFor();
  console.log('PASS Chrome submissions, advance day, Solapur officer alert and investigation after refresh');
}
