"""Build the offline reference layer. Inputs are read only. Run from the project root."""
import hashlib,json,os,zipfile
from pathlib import Path
import pandas as pd
import numpy as np
import shapely as sh

cache=Path(os.environ.get('EPI_INPUTS','data/reference/epiwatch_v1'))
root=Path('data/raw/synthetic')
run='sim_001'
build='sim_001_v2'
refs=root/'shared_simulation_state'/build
d1=root/'01_healthcare_facilities'/build
proc=Path('data/processed')/build

def save(df,path):
    path.parent.mkdir(exist_ok=True,parents=True)
    temp=path.with_suffix('.tmp')
    df.to_parquet(temp,index=False,compression='zstd')
    temp.replace(path)

def read(z,s):
    n=next(x for x in z.namelist() if x.endswith(s))
    return (pd.read_parquet if s.endswith('parquet') else pd.read_csv)(z.open(n))

def prepare():
    a,b,c,w=[zipfile.ZipFile(cache/f'ew_{x}.zip') for x in ['d1','d7','contract','inputs']]
    reg=read(c,'district_registry.csv')
    f=read(a,'healthcare_facilities.parquet')
    cap=read(a,'facility_year_capacity.parquet')
    assert set(f.facility_id)=={f'EWF-{i:06}' for i in range(1,10001)} and len(f)==10000
    assert len(cap)==100000 and not cap.duplicated(['facility_id','year']).any()
    assert set(zip(f.district_id,f.district_name))==set(zip(reg.district_id,reg.district_name)) and len(reg)==36
    geo=read(b,'maharashtra_districts.parquet').set_index('shapeID').loc[reg.boundary_shape_id]
    shapes=sh.make_valid(sh.from_wkb(geo.geometry.to_numpy()))
    edges=[(i,j) for i,g in zip(reg.district_id,shapes) for j,h in zip(reg.district_id,shapes)
           if i!=j and g.intersects(h) and g.boundary.intersection(h.boundary).length>1e-6]
    print('edges',len(edges),set(reg.district_id)-{i for i,j in edges})
    assert len(set(i for i,j in edges))==36
    save(pd.DataFrame(edges,columns=['district_id','neighbor_district_id']),refs/'adjacency.parquet')
    tal=read(b,'maharashtra_talukas.parquet')
    assert len(tal)==tal.shapeID.nunique()==357
    tg=sh.make_valid(sh.from_wkb(tal.geometry.to_numpy()))
    # Map every shape, retaining point misses and cross-district ambiguity.
    zone=np.array([reg.district_id.iloc[np.argmax(sh.area(sh.intersection(g,shapes)))] for g in tg])
    tal['district_id']=zone
    save(tal.drop(columns='geometry'),refs/'taluka_index.parquet')
    ix,jx=sh.STRtree(tg).query(sh.points(f.longitude,f.latitude),predicate='within')
    same=zone[jx]==f.district_id.to_numpy()[ix]
    idx=pd.Series(tal.shapeID.to_numpy()[jx[same]],index=ix[same])
    f['taluka_shape_id']=idx[~idx.index.duplicated(False)].reindex(f.index)
    print('unresolved points',f.taluka_shape_id.isna().sum())
    for dst,src in dict(ownership='ownership_type',opening_date='operational_from',closure_date='operational_to',physical_beds='total_beds',doctors='baseline_doctor_count',nurses='baseline_nurse_count',lab_technicians='baseline_lab_technician_count').items():
        f[dst]=f[src]
    f['rt_pcr_available']=pd.Series(pd.NA,index=f.index,dtype='boolean')
    save(f,d1/'facilities.parquet')
    save(cap,d1/'facility_year_capacity.parquet')
    pop=read(b,'district_population.csv').set_index('boundary_shape_id').total_2011
    reg['population']=reg.boundary_shape_id.map(pop)
    print('population',reg.population.sum(),reg.population.isna().sum())
    assert (reg.population>0).all()
    save(reg,refs/'registry.parquet')
    pp=reg[['district_id','population']].merge(pd.DataFrame({'year':range(2016,2026)}),how='cross')
    pp['reference_year']=2011
    pp['method']='constant Census 2011 rounded reference, no projection'
    save(pp,refs/'district_year_population.parquet')
    weather=pd.concat([pd.read_csv(w.open(n)) for n in w.namelist() if n.endswith('.csv') and 'Weather/' in n and 'maharashtra_daily_weather' not in n],ignore_index=True)
    weather['district_id']=weather.district_name.map(reg.set_index('district_name').district_id)
    weather['date']=pd.to_datetime(weather.date)
    assert len(weather)==36*3653 and not weather.duplicated(['district_id','date']).any()
    assert weather[['district_id','temperature_c','rainfall_mm','humidity_pct']].notna().all().all()
    weather['source_available_ts']=weather.date.dt.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=23)
    save(weather.sort_values(['district_id','date']),refs/'weather_daily.parquet')
    annual=read(b,'filtered_data_South_Asia_1797359180791.csv')
    annual=annual[annual.adm_1_name=='MAHARASHTRA'].set_index('Year').dengue_total
    official=read(b,'ncvbdc_maharashtra_annual_cases.csv').set_index('year').reported_cases
    cal=official.combine_first(annual).sort_index()
    assert len(cal)==10
    monthly=read(b,'opendengue_gap_filled_monthly_india.csv')
    monthly=monthly[monthly.Year<=2022].groupby('month').dengue_total_scaled.mean()
    cfg=dict(seed=20261217,annual=cal.to_dict(),month=(monthly/monthly.mean()).tolist(),run=run,version='epiwatch-datasets-v1',
             source_sha256={Path(z.filename).name:hashlib.sha256(Path(z.filename).read_bytes()).hexdigest() for z in (a,b,c,w)})
    (refs/'calibration.json').write_text(json.dumps(cfg,indent=2))
    print('ready',len(weather),len(f))

if __name__=='__main__':prepare()


