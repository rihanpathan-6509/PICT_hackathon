"""Fixed monthly snapshots for the six-engine simulation, independent of the web app."""
from collections import Counter
from datetime import date,timedelta,datetime,timezone
import json
import sys
import pandas as pd
import pyarrow.parquet as pq
import shapely
import zipfile
from .prepare import cache,proc,refs,read,run
<<<<<<< HEAD
from .simulate import private
=======
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
from .calibrate_echo import path as echo_policy
from ml.common.core import Unavailable
from ml.common.core import Settings
from ml.common.inputs import Features,Observation,Reporting,Resources,FEATURE_ORDER,InferenceRequest,Adjacency
from ml.inference.pulse import pulse_registry
from pipelines.feature_engineering.geography import compile_graph

def graph():
    reg=pd.read_parquet(refs/'registry.parquet')
    fac=pd.read_parquet('data/raw/synthetic/01_healthcare_facilities/sim_001_v2/facilities.parquet',columns=['district_id','district_name'])
    assert set(zip(fac.district_id,fac.district_name))==set(zip(reg.district_id,reg.district_name))
    geo=read(zipfile.ZipFile(cache/'ew_d7.zip'),'maharashtra_districts.parquet').set_index('shapeID')
    assert len(geo)==36 and set(geo.index)==set(reg.boundary_shape_id)
    features=[]
    for x in reg.itertuples():
        row=geo.loc[x.boundary_shape_id]
        assert row.shapeName==x.boundary_district_name
        geom=shapely.make_valid(shapely.from_wkb(row.geometry))
        features.append(dict(type='Feature',properties=dict(district_id=x.district_id),geometry=json.loads(shapely.to_geojson(geom))))
    path=proc/'districts.geojson'
    path.write_text(json.dumps(dict(type='FeatureCollection',features=features)))
    reg[['district_id']].to_csv(proc/'roster.csv',index=False)
    g=compile_graph(path,version='mh-adm2-v1',source='Maharashtra ADM2 with contract district IDs',roster=proc/'roster.csv',verified=True)
    adjacency=pd.read_parquet(refs/'adjacency.parquet')
    assert set((a,b) for a,b,_ in g.borders)=={tuple(sorted(pair)) for pair in adjacency.itertuples(index=False,name=None)}
    g.save(proc/'graph.json')
    return [Adjacency(**r) for r in adjacency.to_dict('records')]

<<<<<<< HEAD
def snapshots(replay_day=None):
=======
def snapshot_inputs(replay_day=None, days=1):
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
    if replay_day is None:
        adj=graph()
    else:
        adj=[Adjacency(**r) for r in pd.read_parquet(refs/'adjacency.parquet').to_dict('records')]
    settings=Settings.load().model_copy(update=dict(nexus_graph=proc/'graph.json',pulse_version='sim-ops-v3',horizon_version='sim-ops-v2',horizon_capacity=proc/'capacity.json',echo_manifest=None,echo_policy=echo_policy))
<<<<<<< HEAD
    registry=pulse_registry(settings)
    assert not registry.failures,registry.failures
    start=replay_day-timedelta(days=55) if replay_day else date(2023,11,1)
    end=replay_day or date(2025,12,31)
=======
    start=replay_day-timedelta(days=55) if replay_day else date(2023,11,1)
    end=replay_day+timedelta(days=days-1) if replay_day else date(2025,12,31)
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
    frame=pq.read_table(proc/'features.parquet',filters=[('date','>=',start),('date','<=',end)])
    features={}
    for batch in frame.to_batches(max_chunksize=2000):
        for row in batch.to_pylist():
            if row['date']<date(2023,11,1):continue
            features[row['district_id'],row['date']]=Observation(district_id=row['district_id'],date=row['date'],quality_flags=tuple(row['quality_flags']),features=Features(**{k:row[k] for k in FEATURE_ORDER}))
    fields=['expected_reports','received_reports','on_time_reports','backlog','affected_facility_ids']
    capacity=['staffed_beds','occupied_beds','dengue_occupied_beds','available_staff','stock_units']
    data=pq.read_table(proc/'district_daily',columns=['district_id','date']+fields+capacity,filters=[('date','>=',pd.Timestamp(start)),('date','<=',pd.Timestamp(end))])
    reports={};resources={}
    for batch in data.to_batches(max_chunksize=2000):
        for row in batch.to_pylist():
            d,day=row['district_id'],row['date'].date()
            reports[d,day]=Reporting(district_id=d,date=day,**{k:row[k] for k in fields})
            resources[d,day]=Resources(district_id=d,date=day,**{k:row[k] for k in capacity})
    ids=sorted({d for d,_ in features})
<<<<<<< HEAD
    for stamp in ([pd.Timestamp(replay_day)] if replay_day else pd.date_range('2024-01-31','2025-12-31',freq='ME')):
=======
    for stamp in (pd.date_range(replay_day,periods=days) if replay_day else pd.date_range('2024-01-31','2025-12-31',freq='ME')):
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
        day=stamp.date()
        keys=[(d,day-timedelta(days=i)) for i in reversed(range(56)) for d in ids]
        request=InferenceRequest(simulation_run_id=run,inference_run_id='snapshot_'+day.strftime('%Y%m%d'),
            as_of_timestamp=datetime(day.year,day.month,day.day,18,29,59,tzinfo=timezone.utc),data_mode='simulation',
            config_version=settings.config_version,feature_version=settings.feature_version,snapshot_version='daily-v2',
            observations=tuple(features[k] for k in keys),reporting=tuple(reports[k] for k in keys),
            resources=tuple(resources[d,day] for d in ids),adjacency=tuple(adj),horizon_days=14)
<<<<<<< HEAD
=======
        yield day,request

def reporting_week():
    return {day.isoformat():req.model_dump(mode='json')
            for day,req in snapshot_inputs(date(2024,10,22),days=7)}

def snapshots(replay_day=None):
    settings=Settings.load().model_copy(update=dict(nexus_graph=proc/'graph.json',pulse_version='sim-ops-v3',horizon_version='sim-ops-v2',horizon_capacity=proc/'capacity.json',echo_manifest=None,echo_policy=echo_policy))
    registry=pulse_registry(settings)
    assert not registry.failures,registry.failures
    for day,request in snapshot_inputs(replay_day):
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
        output,context=registry.infer_with_context(request)
        yield day,request,output,context

def main():
<<<<<<< HEAD
=======
    from .simulate import private
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
    status=Counter();risk=[];echo=[];clusters=[];checks=0
    for day,request,out,context in snapshots():
        if not checks:print(day,out.engine_statuses,flush=True)
        assert all(v.status!='unavailable' for v in out.engine_statuses.values()),out.engine_statuses
        for engine,v in out.engine_statuses.items():status[engine+'/'+v.status]+=1
        assert len(out.echo)==len(out.prism)==len(out.pulse)==36
        for rank,x in enumerate(out.prism,1):risk.append((x.district_id,day,rank,x.risk_index))
        for x in out.echo:echo.append((x.district_id,day,x.blind_spot))
        for x in out.nexus:clusters.append((day,list(x.district_ids)))
        snap=context['shield'].context[0]
        for series in out.horizon.resource_forecasts:
            try:
                trial=snap.simulate(series.district_id,7,{'additional_staff':2})
            except (ValueError,Unavailable):continue
            assert trial['baseline']['staff_capacity']+2==trial['result']['staff_capacity']
            checks+=1
            break
        if '--one' in sys.argv or day==date(2025,12,31):
            (proc/'example_request.json').write_text(request.model_dump_json())
            (proc/'example_response.json').write_text(out.model_dump_json())
        if '--one' in sys.argv:return
    keys=['district_id','date']
    def truth(name,field):
        df=pd.read_parquet(private/name,columns=keys+[field])
        df.date=df.date.dt.date
        return df
    cases=truth('outbreak_labels.parquet','outbreak_flag')
    r=pd.DataFrame(risk,columns=keys+['rank','score']).merge(cases,on=keys,validate='1:1')
    e=pd.DataFrame(echo,columns=keys+['blind']).merge(truth('disruption_labels','reporting_disruption'),on=keys,validate='1:1')
    active={(row.district_id,row.date) for row in cases.itertuples() if row.outbreak_flag}
    multi=[(day,group) for day,group in clusters if len(group)>1]
    result=dict(status=dict(status),scenario_checks=checks,district_days=len(r),
        prism=dict(top_five_outbreak_days=int(r[r['rank']<=5].outbreak_flag.sum()),top_five_slots=int((r['rank']<=5).sum()),outbreak_days=int(r.outbreak_flag.sum()),scored=int(r.score.notna().sum())),
        echo=dict(disruption_days=int(e.reporting_disruption.sum()),flagged_disruptions=int((e.reporting_disruption&e.blind).sum()),blind_days=int(e.blind.sum())),
        nexus=dict(groups=len(clusters),multi_district_groups=len(multi),groups_with_two_active_members=sum(sum((d,day) in active for d in group)>=2 for day,group in multi)))
    (proc/'integration_metrics.json').write_text(json.dumps(result,indent=2))
    print(result)
if __name__=='__main__':main()

