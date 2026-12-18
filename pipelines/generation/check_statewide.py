"""Offline 36-district reporting test. Uses in-memory fixtures and real model inference."""
from pipelines.generation.check_engines import reporting_week,pulse_registry,Settings,proc,echo_policy,refs,pd,InferenceRequest
import subprocess,json,sys

if __name__ == "__main__":
    week=reporting_week()
    names=pd.read_parquet(refs/'registry.parquet').set_index('district_id').district_name.to_dict()
    r=subprocess.run(['node','scripts/run/check-statewide.mjs',sys.argv[1] if len(sys.argv)>1 else 'backend'],input=json.dumps(dict(names=names,week=week)),text=True,stdout=subprocess.PIPE,check=True)
    requests=json.loads(r.stdout)
    assert len(requests)==7
    settings=Settings.load().model_copy(update=dict(nexus_graph=proc/'graph.json',pulse_version='sim-ops-v3',horizon_version='sim-ops-v2',horizon_capacity=proc/'capacity.json',echo_manifest=None,echo_policy=echo_policy))
    registry=pulse_registry(settings)
    for request in requests:
        data=InferenceRequest.model_validate_json(json.dumps(request))
        out,context=registry.infer_with_context(data)
        districts=set(names)
        assert len(districts)==36
        for results in (out.pulse,out.echo,out.prism):
            assert {r.district_id for r in results}==districts
        forecasts=out.horizon.case_forecasts
        withheld=context["horizon"].context[0]["withheld"]
        assert len(forecasts)>=35 and {f.district_id for f in forecasts}==districts-set(withheld)
        assert all(reason=="INSUFFICIENT_OBSERVATIONS" for reason in withheld.values())
        assert all(len(f.points)==14 for f in forecasts)
        print(data.origin, "36 districts,",len(forecasts),"forecasts, withheld:",
              {names[k]:v for k,v in withheld.items()},flush=True)
