"""Offline comparison of priority filters. Original alerts are never overwritten."""
from itertools import product
from datetime import timedelta
import pandas as pd
import json
from .evaluate_run import store,settings,inputs,score,proc,private


def collect(model,src,start,end):
    scores={}
    _,pred=score(model,src,start,end,scores)
    rows=[]
    for k,flag in pred['pulse'].items():
        _,district,day=k
        f=src[0][district][day].features
        history=(src[0][district].get(day-timedelta(days=i)) for i in range(7))
        positive=sum(1 for row in history if row and not row.features.lab_missing and pd.notna(row.features.positivity_input)
                     and row.features.positivity_input>0)
        score_value,tier=scores[k]
        expected='unscored' if flag is None else 'none' if not flag else 'watch'
        if flag and score_value>=.8 and (f.case_count_input or 0)>=1 and positive>=5:
            expected='high'
        assert tier==expected,(k,tier,expected)
        rows.append((district,day,flag is True,score_value,f.case_count_input,positive))
    d=pd.DataFrame(rows,columns=['district_id','date','flag','score','cases','positive_days'])
    d.date=pd.to_datetime(d.date)
    d=d.sort_values(['district_id','date'])
    truth=pd.read_parquet(private/'outbreak_labels.parquet',columns=['district_id','date','outbreak_id'])
    return d.merge(truth,on=['district_id','date'],validate='1:1')


def evaluate(df,rule):
    threshold,minimum,days=rule
    mask=df.flag.copy()
    if threshold: mask &= df.score.ge(threshold)
    if minimum: mask &= df.cases.ge(minimum)
    alerts=df[mask & df.positive_days.ge(days)]
    tp=int(alerts.outbreak_id.notna().sum())
    n=len(alerts)
    keys=['district_id','outbreak_id']
    onset=df.groupby(keys).date.min()
    first=alerts.groupby(keys).date.min()
    return dict(rule=rule,precision=tp/n if n else 0,alerts=n,false_days=n-tp,
                detected=len(first),events=len(onset),event_recall=len(first)/len(onset),
                median_delay=float((first-onset.loc[first.index]).dt.days.median()) if len(first) else None)


def main():
    model,_=store.load('pulse','sim-ops-v3',settings.feature_version)
    src=inputs()
    val=collect(model,src,2023,2023)
    grid=[evaluate(val,r) for r in product([0,.6,.7,.8,.9],[0,1,2,3],[0,3,4,5])]
    choices={'original':grid[0]}
    for goal in [.95,.9,.8,.7]:
        eligible=[m for m in grid if m['event_recall']>=goal]
        if eligible:
            choices[str(goal)]=max(eligible,key=lambda m:(m['precision'],m['detected'],m['alerts']))
    test=collect(model,src,2024,2025)
    results={k:evaluate(test,v['rule']) for k,v in choices.items()}
    assert results['original']['alerts']==int(test.flag.sum())
    for result in results.values():
        result['watch_only_events']=results['original']['detected']-result['detected']
    (proc/'priority_comparison.json').write_text(json.dumps(
        dict(rule_order=['minimum_score','minimum_cases_today','minimum_positive_days_in_last_7'],
             validation_2023=choices,backtest_2024_2025=results),indent=2,allow_nan=False))
    print(results)

if __name__=='__main__':main()
