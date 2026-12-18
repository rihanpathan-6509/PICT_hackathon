"""Select a demo-only aggregate reporting rule using 2023 labels alone."""
from pathlib import Path
import json
import pandas as pd
<<<<<<< HEAD
from .simulate import private,proc
=======
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
from ml.engines.echo.metrics import Policy

path=Path('configs/models/echo_sim_v3.toml')

def calibrate():
<<<<<<< HEAD
=======
    from .simulate import private, proc
>>>>>>> 3318824 (Complete statewide seven-day simulation updates)
    cols=['district_id','date','expected_reports','received_reports','on_time_reports']
    period=[('date','>=',pd.Timestamp('2023-01-01')),('date','<',pd.Timestamp('2024-01-01'))]
    df=pd.read_parquet(proc/'district_daily',filters=period,columns=cols)
    labels=pd.read_parquet(private/'disruption_labels',filters=period)
    df=df.merge(labels,on=['district_id','date'],validate='1:1').sort_values(['district_id','date'])
    assert len(df)==13140 and df.expected_reports.min()>0
    y=df.reporting_disruption
    c=df.received_reports/df.expected_reports
    t=df.on_time_reports/df.received_reports
    prior=c.groupby(df.district_id).transform(lambda s:s.shift().rolling(28,min_periods=7).mean())
    reliability=(.50*c+.15*t+.20*df.on_time_reports/df.expected_reports)/.85
    choices=[]
    for cutoff in [.25,.30,.35,.4,.45,.5]:
        for drop in [.2,.25,.30,.35,.40]:
            flags=(c<cutoff)|(t<.5)|(reliability<cutoff)|(prior-c>=drop-1e-10)
            f1=2*int((flags&y).sum())/int(flags.sum()+y.sum())
            choices.append(dict(coverage=cutoff,drop=drop,proxy_f1=f1))
    best=max(choices,key=lambda r:r['proxy_f1'])
    threshold=best['coverage']
    values=Policy.load().model_dump(mode='json')|dict(version='echo-sim-v3',
        minimum_completeness=threshold,minimum_timeliness=.5,minimum_reliability=threshold,
        drop=best['drop'],high_below=threshold*.8,critical_below=threshold*.5,late_spike_fraction=.5)
    Policy.model_validate(values)
    path.write_text('# Simulation only. Validation year 2023.\n'+''.join(f'{k} = {json.dumps(v)}\n' for k,v in values.items()))
    (proc/'echo_calibration.json').write_text(json.dumps(choices,indent=2))
    print(best)

if __name__=='__main__':calibrate()
