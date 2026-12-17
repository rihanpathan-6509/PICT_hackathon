"""Build a portable replay from a single simulated inference result."""
from datetime import date
import json
from pathlib import Path
import pandas as pd
from .prepare import proc,refs

def build():
    req,out=[json.loads((proc/f'replay_{k}.json').read_text()) for k in ('request','response')]
    assert req['inference_run_id']==out['inference_run_id']=='snapshot_20241021'
    assert out['data_mode']=='simulation' and out['model_versions']['horizon']=='sim-ops-v2'
    names=pd.read_parquet(refs/'registry.parquet').set_index('district_id').district_name.to_dict()
    def index(rows):
        return {r['district_id']:r for r in rows}
    forecasts=index(out['horizon']['case_forecasts'])
    risk=index(out['prism'])
    reports=index(out['echo'])
    queue=[]
    for a in out['pulse']:
        if not a['candidate']:continue
        d=a['district_id']
        ev={e['metric']:e['value'] for e in a['evidence']}
        history=sorted((o['date'],None if o['features']['cases_missing'] else o['features']['case_count_input'])
                       for o in req['observations'] if o['district_id']==d)[-7:]
        group=next((g['district_ids'] for g in out['nexus'] if d in g['district_ids']),[])
        queue.append(dict(name=names[d],tier=a['priority_tier'],score=a['anomaly_score'],
            days=ev['positive_lab_days_7d'],risk=risk[d]['risk_index'],coverage=reports[d]['completeness'],
            group=[names[i] for i in group if i!=d],history=history,points=forecasts[d]['points']))
    queue.sort(key=lambda a:(a['tier']!='high',-a['score']))
    assert len(forecasts)==36 and len(queue)==6 and sum(a['tier']=='high' for a in queue)==2
    page=Path(__file__).with_name('replay.html').read_text(encoding='utf8')
    Path('demo/presentation/EpiWatch-Replay.html').write_text(page.replace('/*DATA*/',json.dumps(queue,allow_nan=False).replace('<',r'\u003c')),encoding='utf8')

if __name__=='__main__':
    import sys
    if '--refresh' in sys.argv:
        from .check_engines import snapshots
        _,req,out,_=next(snapshots(date(2024,10,21)))
        for k,obj in [('request',req),('response',out)]:
            (proc/f'replay_{k}.json').write_text(obj.model_dump_json(),encoding='utf8')
    build()
