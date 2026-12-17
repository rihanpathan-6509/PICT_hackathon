"""Build immutable point-in-time features, evaluation labels and chronological splits."""
from .prepare import *
from .simulate import folders,private
from ml.common.core import Settings
from ml.common.inputs import Reporting,Resources,FEATURE_ORDER
from pipelines.feature_engineering.batch import write_parquet,validate_parquet
from pipelines.feature_engineering.district_day import _features,FEATURE_VERSION
from types import SimpleNamespace
from collections import defaultdict
import pyarrow.parquet as pq

def null(x):
    if pd.isna(x):return None
    return x.item() if isinstance(x,np.generic) else x

def flag(v):
    return [name for name,missing in [
        ('MISSING_INPUTS',v.cases_missing or v.fever_missing or v.lab_missing),
        ('INCOMPLETE_REPORTING',v.reporting_completeness is None or v.reporting_completeness<1),
        ('INSUFFICIENT_HISTORY',v.cases_mean_28 is None),
        ('INCOMPLETE_RAIN_HISTORY',v.rainfall_prior_14_mean is None)] if missing]

def rows(d):
    pops=pd.read_parquet(refs/'registry.parquet').set_index('district_id').population.to_dict()
    adj=defaultdict(set)
    for a,b in pd.read_parquet(refs/'adjacency.parquet').itertuples(index=False,name=None):adj[a].add(b)
    version=Settings.load().config_version
    rain,cases,burden={},{},{}
    for x in d.itertuples():
        k=x.district_id,x.date.date()
        cases[k]=null(x.reported_cases);rain[k]=x.rainfall_mm
        if cases[k] is not None:burden[k]=cases[k]*100000/pops[k[0]]
    for x in d.itertuples():
        district,day=x.district_id,x.date.date()
        report=Reporting(district_id=district,date=day,expected_reports=x.expected_reports,received_reports=x.received_reports,on_time_reports=x.on_time_reports,backlog=x.backlog,affected_facility_ids=tuple(x.affected_facility_ids))
        Resources(district_id=district,date=day,**{k:null(getattr(x,k)) for k in ['staffed_beds','occupied_beds','dengue_occupied_beds','available_staff','stock_units']})
        lab=SimpleNamespace(valid_tests=null(x.valid_tests),positive_tests=null(x.positive_tests))
        v=_features((district,day),pops[district],adj[district],cases,rain,burden,null(x.fever_cases),lab,x,report)
        yield dict(simulation_run_id=run,inference_run_id=f'snapshot_{day:%Y%m%d}',date=day,district_id=district,
            as_of_timestamp=x.as_of_timestamp.to_pydatetime(),data_mode='simulation',feature_version=FEATURE_VERSION,
            source_version='epiwatch-datasets-v1',graph_version='mh-adm2-v1',config_version=version,quality_flags=flag(v),**v.model_dump())

def finish():
    d=pd.read_parquet(proc/'district_daily')
    d=d.merge(pd.read_parquet(refs/'weather_daily.parquet'),on=['district_id','date'],validate='one_to_one').sort_values(['date','district_id']).reset_index(drop=True)
    assert len(d)==131508 and d.district_id.nunique()==36 and d.date.nunique()==3653
    d['as_of_timestamp']=d.date.dt.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=23,minutes=59,seconds=59)
    assert (d.source_available_ts<=d.as_of_timestamp).all()
    assert (d.on_time_reports<=d.received_reports).all() and (d.backlog==d.expected_reports-d.received_reports).all()
    out=proc/'features.parquet'
    tmp=proc/'building.parquet'
    if tmp.exists():raise RuntimeError('incomplete export already exists')
    write_parquet(rows(d),tmp)
    result=validate_parquet(tmp)
    tmp.replace(out)
    print(result,flush=True)
    feats=pd.read_parquet(out)
    for col in ['case_count_input','fever_input','positivity_input','cases_missing','fever_missing','lab_missing','quality_flags','inference_run_id']:
        d[col]=feats[col]
    assert d.reported_cases.fillna(-1).eq(d.case_count_input.fillna(-1)).all()
    save(d,folders[6]/'district_day_asof.parquet')
    labels=pd.read_parquet(private/'district_daily_state')
    assert len(labels)==len(d) and not labels.duplicated(['district_id','date']).any()
    assert (labels.true_infections==labels.baseline_infections+labels.excess_infections).all()
    save(labels.sort_values(['district_id','date']),private/'outbreak_labels.parquet')
    actual=pd.read_parquet(folders[4]/'district_daily')
    state=actual.groupby('date').sum(numeric_only=True).reset_index()
    state['simulation_run_id']=run
    state['source_available_ts']=state.date.dt.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=21)
    save(state,folders[4]/'state_daily.parquet')
    assert (state.laboratory_confirmed.to_numpy()==pd.read_parquet(folders[3]/'confirmation_events',columns=['confirmation_date']).groupby('confirmation_date').size().reindex(state.date,fill_value=0).to_numpy()).all()
    split={}
    for label,start,end in [('train',2016,2022),('validation',2023,2023),('test',2024,2025)]:
        mask=d.date.dt.year.between(start,end)
        table=pq.read_table(out).filter(__import__('pyarrow').array(mask))
        target=proc/'splits'/(label+'.parquet')
        target.parent.mkdir(exist_ok=True)
        pq.write_table(table,target,compression='zstd')
        split[label]=validate_parquet(target)['rows']
    index=d[['district_id','date','simulation_run_id']].copy()
    index['split']=np.select([d.date.dt.year<=2022,d.date.dt.year==2023],['train','validation'],'test')
    for lead in [7,14]:
        target=d.date+pd.Timedelta(days=lead)
        index[f'eligible_{lead}d']=target.dt.year<=index.split.map({'train':2022,'validation':2023,'test':2025})
    save(index,proc/'split_index.parquet')
    annual=state.groupby(state.date.dt.year).laboratory_confirmed.sum().to_frame('simulated_confirmations')
    annual['visible_at_close']=d.groupby(d.date.dt.year).reported_cases.sum()
    annual['reference']=list(json.loads((refs/'calibration.json').read_text())['annual'].values())
    annual.to_csv(proc/'annual_comparison.csv')
    (proc/'feature_validation.json').write_text(json.dumps(dict(features=result,splits=split,columns=list(FEATURE_ORDER)),indent=2))
    print(split,annual,flush=True)

if __name__=='__main__':finish()
