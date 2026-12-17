"""Fit on normal training rows, choose a detection rule on 2023, then score once on 2024-25."""
from datetime import date, timedelta, datetime, timezone
from dataclasses import replace
from types import SimpleNamespace
import json
import pyarrow as pa
import pyarrow.parquet as pq
import pandas as pd
from .simulate import private,proc,run
from ml.common.core import Settings
from ml.common.artifacts import ArtifactStore
from ml.common.inputs import Features,FEATURE_ORDER
from ml.engines.pulse.model import Policy
from ml.engines.pulse.detector import _district,quality
from ml.training.pulse import train
from ml.evaluation.pulse import evaluate,first_hits
from ml.baselines.pulse import fixed,rolling

settings=Settings.load()
store=ArtifactStore(settings.artifact_root)
DAY=timedelta(days=1)
base_version='sim-ops-v2-fit'
version='sim-ops-v2'

def fit():
    path=proc/'pulse_normal.parquet'
    table=pq.read_table(proc/'splits/train.parquet')
    normal=table.select(['date','district_id']).to_pandas()
    normal['date']=pd.to_datetime(normal.date)
    keys=['district_id','date']
    keep=normal.merge(pd.read_parquet(private/'outbreak_labels.parquet')[keys+['outbreak_flag']],on=keys,validate='1:1').merge(pd.read_parquet(private/'disruption_labels')[keys+['reporting_disruption']],on=keys,validate='1:1')
    mask=(keep.outbreak_flag|keep.reporting_disruption).groupby(keep.district_id).transform(lambda x:x.rolling(29,min_periods=1).max()).eq(0)
    pd.testing.assert_frame_equal(normal[keys],keep[keys],check_exact=True)
    assert len(FEATURE_ORDER)==24
    pq.write_table(table.filter(pa.array(mask)),path,compression='zstd')
    policy=Policy.load().model_copy(update=dict(min_completeness=.55,max_backlog_fraction=.45))
    train(path,date(2016,1,1),date(2022,12,31),base_version,'sim_001_v2/pulse_normal.parquet',policy=policy)

def inputs():
    df=pd.read_parquet(proc/'district_daily',columns=['date','district_id','expected_reports','received_reports','on_time_reports','backlog'])
    reports={(r.district_id,r.date.date()):r for r in df.itertuples() if r.date.year>=2022}
    data={}
    for batch in pq.ParquetFile(proc/'features.parquet').iter_batches():
        for r in batch.to_pylist():
            if r['date']<date(2022,12,1):continue
            data.setdefault(r['district_id'],{})[r['date']]=SimpleNamespace(features=Features(**{k:r[k] for k in FEATURE_ORDER}),quality_flags=r['quality_flags'])
    return data,reports

def score(model,src,first,last,signals_out=None):
    data,reports=src
    pred={'pulse':{},'rolling':{},'fixed':{}}
    for district,rows in data.items():
        for y in range(first,last+1):
            start=date(y,1,1); end=date(y,12,31)
            subset={day:row for day,row in rows.items() if start-28*DAY<=day<=end}
            ledger={day:reports[district,day] for day in subset}
            req=SimpleNamespace(origin=end,data_mode='simulation',simulation_run_id=run,inference_run_id='eval',as_of_timestamp=datetime(y,12,31,18,29,59,tzinfo=timezone.utc))
            alert,signals=_district(model,district,subset,ledger,{},req)
            counts={}
            for day,row in subset.items():
                if not quality(row,ledger[day],model.policy):counts[day]=row.features.case_count_input
            for a in [*signals,alert]:
                if a.date<start:continue
                k=run,district,a.date
                if signals_out is not None:
                    signals_out[k]=(a.anomaly_score,a.priority_tier)
                pred['pulse'][k]=bool(a.candidate) if a.anomaly_score is not None else None
                prior=[counts[a.date-i*DAY] for i in range(28,0,-1) if a.date-i*DAY in counts]
                pred['rolling'][k]=rolling(counts.get(a.date),prior,model.policy)
                pred['fixed'][k]=fixed(counts.get(a.date),model.policy)
    truth={(run,r.district_id,r.date.date()):None if pd.isna(r.outbreak_id) else r.outbreak_id for r in pd.read_parquet(private/'outbreak_labels.parquet').itertuples() if first<=r.date.year<=last}
    assert pred['pulse'].keys()==truth.keys()
    summary={}
    for name,flags in pred.items():
        report=evaluate(truth,flags)
        report.pop('false_alert_days')
        hits=first_hits(truth,flags)
        onset={}
        for (_,d,day),event in truth.items():
            if event:onset.setdefault((run,d,event),day)
        lag=sorted((v-onset[k]).days for k,v in hits.items())
        report['median_days_after_onset']=float(pd.Series(lag).median()) if lag else None
        report['all_outbreak_days']=sum(v is not None for v in truth.values())
        summary[name]=report
    return summary,pred

def main():
    if not (settings.artifact_root/'pulse'/base_version).exists():fit()
    model,_=store.load('pulse',base_version,settings.feature_version)
    src=inputs()
    choices=[]
    for watch,min_z,immediate_z,persistence in [(.40,1.5,5.,2),(.40,1.5,3.,2),(.40,1.5,3.,1),(.25,1.3,3.,2),(.30,1.5,3.,1),(.2,1.,3.,2)]:
        policy=Policy.model_validate(model.policy.model_dump()|dict(watch=watch,min_z=min_z,immediate_z=immediate_z,persistence_days=persistence))
        result,_=score(replace(model,policy=policy),src,2023,2023)
        m=result['pulse']
        # Event-level recall balanced against district-day precision.
        p,r=m['precision'] or 0,m['outbreak_detection_rate'] or 0
        choices.append(dict(objective=2*p*r/(p+r) if p+r else 0,policy=policy.model_dump(),metrics=result))
    best=max(choices,key=lambda x:x['objective'])
    selected=replace(model,policy=Policy.model_validate(best['policy']),version=version)
    if not (settings.artifact_root/'pulse'/version).exists():
        store.save(selected,engine='pulse',model_version=version,feature_version=settings.feature_version,training_manifest_ref='sim_001_v2/pulse_normal.parquet')
    frozen,_=store.load('pulse',version,settings.feature_version)
    assert frozen.policy==selected.policy
    test,preds=score(frozen,src,2024,2025)
    daily=pd.DataFrame(preds).rename_axis(['simulation_run_id','district_id','date']).reset_index()
    daily.to_parquet(proc/'pulse_backtest.parquet',index=False)
    (proc/'pulse_metrics.json').write_text(json.dumps(dict(version=version,normal_rows=model.samples,validation=choices,chosen=best['policy'],test=test),indent=2,allow_nan=False))
    print(test)

if __name__=='__main__':main()


