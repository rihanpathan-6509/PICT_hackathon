// Caller owns the transaction. Reuse the same initial snapshot in local and hosted demos.
export async function seedSimulation({db, run, password_hash, email, district_ids, versions,
  day, week, ref, names, input, as_of_timestamp, inference_run_id, result, publish}) {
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
}
