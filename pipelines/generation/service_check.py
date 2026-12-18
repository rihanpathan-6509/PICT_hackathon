"""Check the six-engine private API on a temporary authenticated loopback socket."""
import json, secrets, socket, time, threading, subprocess, sys
from http.client import HTTPConnection
import uvicorn
from pydantic import SecretStr
from ml.common.core import Settings
from ml_service.app import create_app
from .prepare import proc
from .calibrate_echo import path

def main():
    key=secrets.token_urlsafe(32)
    settings=Settings.load().model_copy(update=dict(token=SecretStr(key),echo_policy=path,echo_manifest=None,
        pulse_version='sim-ops-v3',horizon_version='sim-ops-v2',horizon_capacity=proc/'capacity.json',nexus_graph=proc/'graph.json'))
    server=uvicorn.Server(uvicorn.Config(create_app(settings),log_level='error',access_log=False))
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        th=threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True)
        th.start()
        def call(name,obj=None):
            con=HTTPConnection(*sock.getsockname(),timeout=60)
            try:
                con.request('POST' if obj else 'GET','/internal/v1/'+name,json.dumps(obj) if obj else None,
                            {'X-Internal-Token':key,'Content-Type':'application/json'})
                res=con.getresponse()
                data=json.loads(res.read())
                assert res.status==200,(name,res.status,str(data)[:180])
                return data
            finally:con.close()
        try:
            for _ in range(300):
                if server.started:break
                time.sleep(.05)
            assert call('health')['ready']
            if len(sys.argv)==4 and sys.argv[1]=='--integrate':
                from .prepare import refs
                import pandas as pd
                names=pd.read_parquet(refs/'registry.parquet').set_index('district_id').district_name.to_dict()
                from datetime import date
                from .check_engines import snapshots
                _, following, _, _ = next(snapshots(date(2024, 10, 22)))
                subprocess.run(['node','scripts/run/integrate.mjs',sys.argv[2],sys.argv[3],
                                str(sock.getsockname()[1]),str(proc/'replay_request.json')],
                               input=json.dumps(dict(key=key,names=names,following=following.model_dump(mode='json'))),text=True,check=True)
                return
            if len(sys.argv)==3 and sys.argv[1]=='--backend':
                subprocess.run(['node','tests/integration/live_replay.mjs',sys.argv[2],
                                str(sock.getsockname()[1]),str(proc/'replay_request.json')],
                               input=key,text=True,timeout=70,check=True)
                return
            request=json.loads((proc/'example_request.json').read_text())
            result=call('infer',request)
            assert len(result['prism'])==len(result['pulse'])==len(result['echo'])==36
            for alert in result['pulse']:
                evidence={e['metric']:e['value'] for e in alert['evidence']}
                tier=alert['priority_tier']
                assert tier==evidence['priority_tier']
                assert tier in ('high','watch','none','unscored')
                assert (tier in ('high','watch'))==alert['candidate']
                assert (tier=='unscored')==(alert['anomaly_score'] is None)
                assert (tier=='high')==(alert['candidate'] and alert['anomaly_score']>=.8
                    and evidence['reported_cases']>=1 and evidence['positive_lab_days_7d']>=5)
            assert all(v['status']!='unavailable' for v in result['engine_statuses'].values())
            for series in result['horizon']['resource_forecasts']:
                rows=series['forecasts']
                if not all(any(x['resource_type']==k and x['gap'] is not None for x in rows) for k in ['staff','stock_units','icu_beds','diagnostics']):continue
                pin={k:request[k] for k in ['simulation_run_id','inference_run_id','data_mode']}
                r=call('simulate',dict(**pin,district_id=series['district_id'],horizon_days=14,
                    assumptions=dict(additional_staff=2,additional_supplies=5,mobile_icu_beds=1,additional_tests_per_day=10)))
                for kind,units in [('staff',2),('stock',5),('icu',1),('tests',10)]:
                    assert r['result'][kind+'_capacity']==r['baseline'][kind+'_capacity']+units
                print('Health, inference and scenario passed',series['district_id'],len(result['horizon']['case_forecasts']))
                return
            raise ValueError('No complete district')
        finally:
            server.should_exit=True
            th.join(10)

if __name__=='__main__':main()
