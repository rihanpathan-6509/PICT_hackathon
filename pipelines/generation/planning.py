"""Create time-bounded operating plans from accepted resource reports only."""
from .simulate import folders,proc,run
from ml.engines.horizon.resources import Capacity,load_plans
from ml.common.inputs import Resources,Features,FEATURE_ORDER
from ml.engines.shield.engine import Snapshot
from ml.engines.shield.planning import Policy
from ml.engines.horizon.model import vector,TARGET
from ml.engines.horizon.resources import project
from ml.inference.horizon import load_model
from ml.common.core import Settings
from ml.common.outputs import Forecasts,CaseForecast,ForecastPoint
from datetime import timedelta, timezone
import json,sys
import pyarrow.parquet as pq
import numpy as np

def prepare():
    fields=['physical_beds','operational_beds','staffed_icu','occupied_icu','dengue_icu','tests_per_day']
    dataset=folders[6]/'district_day_asof.parquet'
    plans=[]
    for batch in pq.ParquetFile(dataset).iter_batches(columns=fields+['district_id','date','as_of_timestamp','staffed_beds','occupied_beds']):
        for row in batch.to_pylist():
            if row['date'].year<2024 or any(row[k] is None for k in fields):continue
            if row['occupied_beds']>row['staffed_beds']:continue
            cap=Capacity(simulation_run_id=run,data_mode='simulation',district_id=row['district_id'],
                         date=row['date'].date(),available_at=row['as_of_timestamp'].astimezone(timezone.utc),**{k:row[k] for k in fields})
            plans.append(cap.model_dump(mode='json'))
    path=proc/'capacity.json'
    path.write_text(json.dumps(plans,separators=(',',':')))
    assert len(load_plans(path))==len(plans)
    print('Capacity plans',len(plans))

def check():
    settings=Settings.load().model_copy(update={'horizon_version':'sim-ops-v2'})
    model=load_model(settings)
    plans={(p.district_id,p.date):p for p in load_plans(proc/'capacity.json')}
    cols=['staffed_beds','occupied_beds','dengue_occupied_beds','available_staff','stock_units']
    table=pq.read_table(folders[6]/'district_day_asof.parquet',columns=cols+['district_id','date'],filters=[('date','>=',__import__('pandas').Timestamp('2024-01-01'))])
    observed={(r['district_id'],r['date'].date()):r for r in table.to_pylist()}
    selected={}
    for row in pq.read_table(proc/'splits/test.parquet').to_pylist():
        d,day=row['district_id'],row['date']
        if d in selected or (d,day) not in plans:continue
        plan=plans[d,day];base=observed[d,day]
        if plan.operational_beds<=base['staffed_beds'] or not plan.tests_per_day:continue
        x=vector(Features(**{k:row[k] for k in FEATURE_ORDER}),model.policy)
        if x is not None:selected[d]=(day,plan,base,x)
    assert len(selected)==36
    vecs=[value[3] for value in selected.values()]
    predictions={lead:model.predict(vecs,lead) for lead in range(1,15)}
    output=[]
    for i,(d,(day,plan,base,x)) in enumerate(selected.items()):
        source=Resources(district_id=d,date=day,**{k:base[k] for k in cols})
        series=CaseForecast(district_id=d,target_definition=TARGET,model_version=model.version,
            points=tuple(ForecastPoint(target_date=day+timedelta(days=h),predicted_cases=float(predictions[h][i]),lower=None,upper=None) for h in predictions))
        demand,detail=project(series,source,plan,model.policy.resources)
        state=Snapshot(day,(),Forecasts(case_forecasts=(series,),resource_forecasts=(demand,)),{d:source},{d:detail},Policy.load())
        for days in [7,14]:
            same=state.simulate(d,days,{})
            assert same['baseline']==same['result']
            compare=state.simulate(d,days,dict(additional_staff=3,additional_staffed_beds=1,additional_supplies=10,additional_tests_per_day=5))
            before,after=compare['baseline'],compare['result']
            for k,amount in [('staff',3),('stock',10),('general',1),('tests',5)]:
                assert after[k+'_capacity']==before[k+'_capacity']+amount
                assert after[k+'_gap']<=before[k+'_gap']
            assert after['icu_capacity']==plan.staffed_icu
            surge=state.simulate(d,days,{'case_multiplier':1.5})
            assert np.isclose(surge['result']['cases'],before['cases']*1.5)
            assert surge['result']['icu_demand']>=before['icu_demand']
            mobile=state.simulate(d,days,{'mobile_icu_beds':1})
            assert mobile['result']['icu_capacity']==before['icu_capacity']+1
            assert mobile['result']['general_capacity']==before['general_capacity']
            assert np.isclose(mobile['result']['icu_gap'],max(0,before['icu_gap']-1))
            assert state.simulate(d,days,{})==same
            try:state.simulate(d,days,{'additional_staffed_beds':plan.operational_beds+1})
            except ValueError:pass
            else:raise AssertionError('excess beds accepted')
            output.append(dict(district_id=d,origin=str(day),days=days,comparison=compare,surge=surge,mobile_icu=mobile))
    (proc/'scenario_checks.json').write_text(json.dumps(output,indent=2,allow_nan=False))
    print('Verified',len(output),'scenario windows in',len(selected),'districts')

if __name__=='__main__':
    check() if '--check' in sys.argv else prepare()


