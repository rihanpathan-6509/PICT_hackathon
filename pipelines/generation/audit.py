"""Check the exported Parquet independently. Never load all facility-day rows at once."""
from .simulate import *
import pyarrow.parquet as pq
from collections import Counter

def audit(key):
    summary=Counter()
    def fetch(owner,name,cols):
        path=(private if owner==7 else folders[owner])/name/(part+'.parquet')
        table=pq.read_table(path,columns=cols.split())
        summary[name]+=len(table)
        return table.to_pandas()
    daily=pd.read_parquet(proc/'district_daily'/(key+'.parquet')).set_index('date')
    last={}
    backlog=0
    carry=pd.DataFrame()
    stats=Counter()
    for year in range(2016,2026):
        part=f'{key}-{year}'
        visits=fetch(2,'visits','visit_id episode_id facility_id')
        assert visits.visit_id.is_unique and visits.episode_id.is_unique
        truth=fetch(7,'episode_truth','episode_id')
        assert np.array_equal(truth.episode_id,visits.episode_id)
        lab=fetch(3,'lab_events','episode_id visit_id test_result lab_test_id ordered_date result_date test_type testing_facility_id')
        assert lab.lab_test_id.is_unique and lab.visit_id.isin(visits.visit_id).all()
        assert np.array_equal(visits.set_index('visit_id').episode_id.loc[lab.visit_id],lab.episode_id)
        conf=fetch(3,'confirmation_events','lab_test_id episode_id')
        assert conf.episode_id.is_unique and set(conf.lab_test_id)==set(lab[lab.test_result=='positive'].sort_values(['result_date','lab_test_id']).drop_duplicates('episode_id').lab_test_id)
        assert (lab.result_date>=lab.ordered_date).all()
        stats.update(lab.test_type.tolist())
        stats['delayed']+=int((lab.result_date>lab.ordered_date).sum())
        stats['repeat_assays']+=int(lab.episode_id.duplicated().sum())
        cohort=pd.concat([carry,lab],ignore_index=True)
        carry=cohort[cohort.result_date.dt.year>year]
        completed=cohort[cohort.result_date.dt.year==year]
        a=fetch(2,'facility_day_visits','date facility_id total_visits fever_visits suspected_dengue_visits dengue_admission_indicated')
        assert not a.duplicated(['date','facility_id']).any() and (a.fever_visits<=a.total_visits).all()
        assert a.fever_visits.sum()==len(visits) and (a.suspected_dengue_visits<=a.fever_visits).all()
        b=fetch(3,'facility_day_lab','facility_id date valid_tests negative_tests positive_tests invalid_tests tests_performed tests_ordered pending_tests confirmed_episodes')
        assert (b.negative_tests+b.positive_tests==b.valid_tests).all() and b.tests_performed.sum()==len(completed)
        assert b.tests_ordered.sum()==len(lab)
        bydate=b.groupby('date')[['tests_ordered','tests_performed','pending_tests']].sum()
        assert np.array_equal(backlog+(bydate.tests_ordered-bydate.tests_performed).cumsum(),bydate.pending_tests)
        backlog=len(carry)
        assert backlog==bydate.pending_tests.iloc[-1]
        assert (b.valid_tests+b.invalid_tests==b.tests_performed).all()
        c=fetch(5,'facility_day_resources','date facility_id staffed_beds operational_beds physical_beds opening_occupied_beds admissions transfers_in transfers_out discharges deaths occupied_beds dengue_occupied_beds opening_kits kits_received kits_used diagnostic_kits staffed_icu occupied_icu dengue_icu '+ ' '.join(prefix+unit for unit in ['iv_bags','oxygen_units'] for prefix in ['opening_','received_','used_','retired_','']))
        for unit in ['iv_bags','oxygen_units']:
            assert (c['opening_'+unit]+c['received_'+unit]-c['used_'+unit]-c['retired_'+unit]==c[unit]).all()
            assert c[unit].min()>=0
        assert (c.dengue_icu<=c.occupied_icu).all() and (c.occupied_icu<=c.staffed_icu).all()
        assert (c.dengue_icu<=c.dengue_occupied_beds).all() and (c.occupied_icu<=c.occupied_beds).all()
        assert (c.staffed_icu<=c.staffed_beds).all()
        moves=fetch(5,'transfers','date from_facility_id to_facility_id patients transfer_id')
        assert moves.transfer_id.is_unique and (moves.from_facility_id!=moves.to_facility_id).all()
        for side,field in [('from_facility_id','transfers_out'),('to_facility_id','transfers_in')]:
            actual=c.loc[c[field]>0].set_index(['date','facility_id'])[field].sort_index()
            expected=moves.groupby(['date',side]).patients.sum().sort_index()
            assert list(actual.items())==list(expected.items())
        stats['transferred']+=int(moves.patients.sum())
        stats['icu_patient_days']+=int(c.occupied_icu.sum())
        for df in [b,c]:
            assert a[['date','facility_id']].equals(df[['date','facility_id']])
        assert (c.staffed_beds<=c.operational_beds).all() and (c.operational_beds<=c.physical_beds).all()
        assert (c.occupied_beds>=c.dengue_occupied_beds).all()
        assert (c.opening_occupied_beds+c.admissions+c.transfers_in-c.transfers_out-c.discharges-c.deaths==c.occupied_beds).all()
        assert (c.opening_kits+c.kits_received-c.kits_used==c.diagnostic_kits).all() and (c.kits_used==b.tests_performed).all()
        prior=c.groupby('facility_id').occupied_beds.shift().fillna(c.facility_id.map(last)).fillna(0)
        assert (prior==c.opening_occupied_beds).all()
        last=c.groupby('facility_id').occupied_beds.last().to_dict()
        final=fetch(4,'surveillance_final','admissions deaths discharges laboratory_confirmed fever_visits')
        assert (final.laboratory_confirmed==b.confirmed_episodes).all() and (final.fever_visits==a.fever_visits).all()
        assert final[['admissions','deaths','discharges']].equals(c[['admissions','deaths','discharges']])
        if 2016 <= year <= 2025:
            close=daily[daily.index.year==year]
            accepted=np.zeros(len(close),int);due=accepted.copy()
            for ch,metric in [('lab','confirmed_episodes'),('hospital','fever_visits'),('resources','occupied_beds')]:
                s=fetch(6,'report_schedules/'+ch,'report_id period_end')
                e=fetch(6,'report_events/'+ch,'report_id payload_ref accepted_at acceptance_status revision field_completeness')
                p=fetch(6,'report_payloads/'+ch,'payload_ref '+metric)
                assert s.report_id.is_unique and not e.duplicated(['report_id','revision']).any() and e.report_id.isin(s.report_id).all()
                assert p.payload_ref.is_unique and p.payload_ref.equals(e.payload_ref)
                stats['rejections']+=int(e.acceptance_status.eq('rejected').sum())
                stats['revisions']+=int((e.revision>1).sum())
                stats['partial']+=int((e.field_completeness<1).sum())
                assert e[e.acceptance_status.eq('rejected')].accepted_at.isna().all()
                j=e[e.acceptance_status=='accepted'].merge(s,on='report_id').merge(p,on='payload_ref')
                j=j[j.accepted_at<=j.period_end.dt.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=23,minutes=59,seconds=59)]
                j=j.sort_values('revision').drop_duplicates('report_id',keep='last')
                partial=j.field_completeness.lt(1).groupby(j.period_end).sum().reindex(close.index,fill_value=0)
                assert np.array_equal(partial,close[ch+'_partial'])
                accepted+=j.groupby('period_end').size().reindex(close.index,fill_value=0).to_numpy()
                due+=s.groupby('period_end').size().reindex(close.index,fill_value=0).to_numpy()
                sums=j.groupby('period_end')[metric].sum().reindex(close.index).fillna(-1)
                assert np.array_equal(sums,close[metric].fillna(-1))
            assert np.array_equal(accepted,close.received_reports) and np.array_equal(due,close.expected_reports)
    return summary,stats

if __name__=='__main__':
    import sys
    keys=pd.read_parquet(d1/'facilities.parquet').groupby('district_id').size().sort_values().index.tolist()
    if len(sys.argv)>1:keys=sys.argv[1:]
    with ProcessPoolExecutor(2) as pool:
        total=Counter();metrics=Counter()
        for i,r in enumerate(pool.map(audit,keys)):
            total.update(r[0]);metrics.update(r[1])
            if i%6==5:print(i+1,'checked',flush=True)
    if len(keys)==36:
        counts=Counter();size=0
        for parent in list(folders.values())+[refs,proc]:
            for path in parent.rglob('*.parquet'):
                counts[str(path.parent.relative_to('data'))]+=pq.ParquetFile(path).metadata.num_rows
                size+=path.stat().st_size
        (proc/'audit.json').write_text(json.dumps(dict(districts=len(keys),bytes=size,metrics=metrics,rows=counts,report_replay_years=list(range(2016,2026))),indent=2))
    print('verified',len(keys),total['visits'],total['facility_day_resources'])


