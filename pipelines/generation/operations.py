"""Event-level synthetic lab and reporting operations. No clinical decision rules."""
import numpy as np
import pandas as pd

METHODS={'NS1':'ns1_testing_available','IgM':'igm_elisa_testing_available','RDT':'rapid_diagnostic_testing_available'}

class LabQueue:
    def __init__(self,f,active,days):
        self.f=f
        self.days=days
        self.ids=f.facility_id.to_numpy()
        self.enabled=active.all(0)&f.laboratory_reporting_enabled.to_numpy()
        self.start=pd.to_datetime(f.surveillance_activation_date).to_numpy()
        self.pending=np.zeros(len(f),int)
        self.carry=None

    def process(self,key,r,sel,q,h,ep,visit,truth,ill,t,capacity):
        # One primary assay per order, with a subset receiving an additional assay.
        repeat=sel[r.random(len(sel))<.19]
        idx=np.r_[sel,repeat]
        suffix=np.where(np.arange(len(idx))<len(sel),'.1','.2')
        method=np.where(ill[idx]>=5,'IgM',np.where(r.random(len(idx))<.24,'RDT','NS1'))
        method[len(sel):]=np.where(ill[repeat]>=5,'NS1','IgM')
        origin=t[q[idx]]
        ordered=self.days[origin]
        lab=np.empty(len(idx),int)
        for kind,col in METHODS.items():
            sites=np.flatnonzero(self.enabled & self.f[col].to_numpy() & (capacity>0))
            if not len(sites):
                raise ValueError((key,kind,'no eligible testing facility'))
            where=np.flatnonzero(method==kind)
            # Weighted draws within identical activation periods
            bucket=np.searchsorted(np.sort(self.start[sites]),ordered[where].values,side='right')
            for level in np.unique(bucket):
                ix=where[bucket==level]
                valid=sites[self.start[sites]<=ordered[ix[0]].to_datetime64()] if level else sites
                lab[ix]=r.choice(valid,len(ix),p=capacity[valid]/capacity[valid].sum())
        delay=np.select([method=='IgM',method=='NS1'],[r.integers(1,5,len(idx)),r.choice([0,1,2],len(idx),p=[.62,.30,.08])],0)
        result=ordered+pd.to_timedelta(delay,unit='D')
        valid=r.random(len(idx))>.022
        positive=valid & (r.random(len(idx))<np.where(truth[idx],.85,.002))
        event=pd.DataFrame(dict(lab_test_id='L'+ep[idx]+suffix,test_order_id='O'+ep[idx]+suffix,
            episode_id=ep[idx],visit_id=visit[idx],record_version=1,ordering_facility_id=self.ids[h[idx]],
            testing_facility_id=self.ids[lab],ordered_date=ordered,specimen_date=ordered,result_date=result,
            test_type=method,test_status='completed',test_result=np.select([~valid,positive],['invalid','positive'],'negative'),
            is_valid=valid,source_available_ts=result.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=20,minutes=30)))
        event=event.sort_values(['result_date','lab_test_id']).reset_index(drop=True)
        event['first_confirmation']=event.test_result.eq('positive') & ~event.episode_id.where(event.test_result.eq('positive')).duplicated()
        conf=event.loc[event.first_confirmation,['episode_id','lab_test_id','record_version','source_available_ts','result_date']].rename(columns={'result_date':'confirmation_date'}).copy()
        conf['confirmation_event_id']='C'+conf.episode_id
        conf['residence_district_id']=key
        conf['case_definition_version']='synthetic_first_positive_v2'
        results=pd.concat([self.carry,event],ignore_index=True) if self.carry is not None else event
        future=results.result_date>self.days[t[-1]]
        self.carry=results[future].copy()
        done=results[~future]
        day=(done.result_date-self.days[t[0]]).dt.days.to_numpy()
        site=pd.Index(self.ids).get_indexer(done.testing_facility_id)
        assert (day>=0).all() and (site>=0).all()
        shape=(len(t),len(self.ids))
        def count(x,y):
            a=np.zeros(shape,np.int32)
            np.add.at(a,(x,y),1)
            return a
        def total(mask):
            return count(day[mask],site[mask])
        orders=count(q[idx],lab)
        performed=count(day,site)
        good=total(done.is_valid.to_numpy())
        positive=total(done.test_result.eq('positive').to_numpy())
        first=total(done.first_confirmation.to_numpy())
        pending=(orders-performed).cumsum(axis=0)+self.pending
        assert pending.min()>=0 and pending[-1].sum()==len(self.carry)
        self.pending=pending[-1].copy()
        return event,conf,orders,performed,good,positive,first,pending

def ledger(schedule,event,payload,ok,r,channel):
    """Simulate transport rejection, partial initial submissions and later corrections."""
    mask=r.random(len(ok))
    rejected=~ok & (mask<.16)
    partial=ok & (mask<.07) & ~event.is_nil.to_numpy()
    revise=partial & (mask<.055)
    event['reason']=pd.Series(pd.NA,index=event.index,dtype='string')
    event.loc[rejected,'acceptance_status']='rejected'
    event.loc[rejected,'accepted_at']=pd.NaT
    event.loc[rejected,'reason']='simulated_validation_failure'
    event.loc[rejected,'source_available_ts']=event.loc[rejected,'received_at']
    correction=event[revise].copy()
    corrected=payload[revise].copy()
    correction['revision']=2
    correction['payload_ref']+='.2'
    corrected['payload_ref']+='.2'
    delay=pd.to_timedelta(r.choice([15,1440,2880],len(correction)),unit='min')
    for name in ['submitted_at','received_at','accepted_at','source_available_ts']:
        correction[name]=correction[name]+delay
    optional={'hospital':'suspected_dengue_visits','lab':'invalid_tests','resources':'available_nurses'}[channel]
    payload[optional]=payload[optional].astype('Int64')
    payload.loc[partial,optional]=pd.NA
    event.loc[partial,'field_completeness']=1-1/(len(payload.columns)-5)
    events=pd.concat([event[ok|rejected],correction],ignore_index=True)
    payloads=pd.concat([payload[ok|rejected],corrected],ignore_index=True)
    assert not events.duplicated(['report_id','revision']).any()
    return events,payloads

def visible(events,cutoff):
    eligible=events.acceptance_status.eq('accepted') & (events.accepted_at<=cutoff)
    return events[eligible].sort_values('revision',kind='stable').drop_duplicates('report_id',keep='last')
