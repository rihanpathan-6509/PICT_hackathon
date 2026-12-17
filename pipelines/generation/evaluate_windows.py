"""Validation-selected multi-day detector. The v2 benchmark remains frozen."""
from .evaluate_run import (fit,inputs,score,base_version,settings,store,proc,
                           replace,Policy,pd,json)
version='sim-ops-v3'

def main():
    if not (settings.artifact_root/'pulse'/base_version).exists():fit()
    model,_=store.load('pulse',base_version,settings.feature_version)
    src=inputs()
    choices=[]
    for window,watch,min_z,immediate_z,persistence in [(0,.25,1.3,3.,2),(3,.35,1.5,3.,2),(5,.40,1.5,3.,2),(5,.50,2.,3.,2),(7,.40,1.5,3.,2),(7,.50,2.,3.,2)]:
        policy=Policy.model_validate(model.policy.model_dump()|dict(count_window=window,watch=watch,min_z=min_z,immediate_z=immediate_z,persistence_days=persistence))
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
    daily.to_parquet(proc/'pulse_backtest_v3.parquet',index=False)
    (proc/'pulse_metrics_v3.json').write_text(json.dumps(dict(version=version,normal_rows=model.samples,validation=choices,chosen=best['policy'],test=test),indent=2,allow_nan=False))
    print(test)

if __name__=='__main__':main()


