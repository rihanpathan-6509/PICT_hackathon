"""Single-run offline simulation. Independent deterministic district streams, continuous year boundaries."""
if __package__:
    from .prepare import *
    from .operations import LabQueue,ledger,visible
else:
    from prepare import *
    from operations import LabQueue,ledger,visible
from concurrent.futures import ProcessPoolExecutor
import argparse,time
cfg=json.loads((refs/'calibration.json').read_text())
folders={i:next(root.glob(f'{i:02}_*'))/build for i in range(1,8)}
private=folders[7]/'restricted'
def write(d,name,df,key):
    df['simulation_run_id']=run
    save(df,(private if d==7 else folders[d])/name/(key+'.parquet'))

def simulate(key):
    clock=time.time()
    district=int(key[-2:])
    def rng(stage):return np.random.default_rng([cfg['seed'],district,stage])
    f=pd.read_parquet(d1/'facilities.parquet',filters=[('district_id','=',key)]).sort_values('facility_id').reset_index(drop=True)
    ids=f.facility_id.to_numpy()
    cap=pd.read_parquet(d1/'facility_year_capacity.parquet')
    cap=cap[cap.facility_id.isin(ids)].set_index(['year','facility_id']).sort_index()
    weather=pd.read_parquet(refs/'weather_daily.parquet',filters=[('district_id','=',key)]).sort_values('date')
    reg=pd.read_parquet(refs/'registry.parquet')
    days=pd.DatetimeIndex(weather.date)
    T=len(days);F=len(ids)
    assert T==3653 and days.equals(pd.date_range('2016-01-01','2025-12-31'))
    opening=pd.to_datetime(f.opening_date).to_numpy()
    closing=pd.to_datetime(f.closure_date).fillna(pd.Timestamp('2030-01-01')).to_numpy()
    active=(days.values[:,None]>=opening)&(days.values[:,None]<=closing)
    labs=np.where(f.laboratory_reporting_enabled & f.ns1_testing_available & active.all(0) & (f.estimated_daily_dengue_test_capacity>0))[0]
    assert len(labs)
    # Shared latent state. Annual totals scale the generator, never become model inputs.
    r=rng(1)
    pop=reg.set_index('district_id').population[key]
    rain=weather.rainfall_mm.rolling(14,min_periods=1).mean().shift(14,fill_value=0).to_numpy()
    intensity=np.array([cfg['annual'][str(y)] for y in days.year])*pop/reg.population.sum()/365.25
    season=np.array(cfg['month'])[days.month-1]
    base=r.poisson(1.65*intensity*season*(.88+np.clip(rain,0,18)*.02))
    extra=np.zeros(T,int);outbreak=np.full(T,None,object);phase=np.full(T,'baseline',object)
    disruption=np.zeros(T,bool)
    episodes=[]
    for year in range(2016,2026):
        start=days.get_loc(f'{year}-01-01')
        a=start+int(r.integers(15,345));disruption[a:a+int(r.integers(3,10))]=True
        if r.random()<.33:continue
        s=start+int(r.integers(170,308));length=int(r.integers(14,39));e=s+length
        pulse=np.sin(np.linspace(0,np.pi,length))**2
        extra[s:e]=r.poisson((1.8+intensity[s]*7)*pulse)
        peak=s+np.argmax(extra[s:e]);oid=f'OB-{key}-{year}'
        outbreak[s:e]=oid;phase[s:peak]='growth';phase[peak]='peak';phase[peak+1:e]='decline'
        episodes.append([key,oid,days[s],days[peak],days[e-1]])
    latent=pd.DataFrame(dict(district_id=key,date=days,baseline_infections=base,excess_infections=extra,true_infections=base+extra,outbreak_id=outbreak,outbreak_flag=pd.notna(outbreak),phase=phase))
    write(7,'district_daily_state',latent,key)
    write(7,'outbreak_episodes',pd.DataFrame(episodes,columns=['district_id','outbreak_id','onset','peak','end']),key)
    write(7,'disruption_labels',pd.DataFrame(dict(district_id=key,date=days,reporting_disruption=disruption)),key)
    # One fever visit per observed episode. Infections outside care remain in latent state only.
    r=rng(2);lab_rng=rng(3);bed_rng=rng(5);rep=rng(6)
    occ=np.zeros(F,int);docc=occ.copy();kits=occ.copy()
    release=days.tz_localize('Asia/Kolkata')+pd.Timedelta(hours=20)
    stats=[]
    queue=LabQueue(f,active,days)
    supply=rng(8); critical=rng(9); corrections=rng(10)
    fluid=np.zeros(F,int);oxygen=fluid.copy()
    for year in range(2016,2026):
        part=f'{key}-{year}';t=np.flatnonzero(days.year==year);N=len(t);a=active[t];ti,fi=np.nonzero(a)
        c=cap.loc[year].loc[ids]
        def vec(n):return c[n].fillna(0).to_numpy(dtype=int)
        def grid():return np.zeros((N,F),dtype=np.int32)
        def flat(x):return x[ti,fi]
        def frame(**data):
            return pd.DataFrame(dict(facility_id=ids[fi],district_id=key,date=days[t[ti]],source_available_ts=release[t[ti]],**{k:flat(v) for k,v in data.items()}))
        opd=vec('estimated_daily_opd_capacity')
        total=r.poisson(opd*.47*(1-.23*(days[t].dayofweek==6)[:,None])*a).astype('int32')
        bg=r.binomial(total,.004).astype('int32')
        inf=grid();ex=grid()
        for i,day in enumerate(t):
            weights=opd*a[i];p=weights/weights.sum()
            ex[i]=r.multinomial(r.binomial(extra[day],.79),p)
            inf[i]=ex[i]+r.multinomial(r.binomial(base[day],.79),p)
        fever=bg+inf;total+=inf
        ix=np.repeat(np.arange(N*F),fever.ravel())
        q,h=np.divmod(ix,F);m=len(q)
        offset=np.arange(m)-np.repeat(np.cumsum(fever.ravel())-fever.ravel(),fever.ravel())
        truth=offset<inf[q,h];is_excess=offset<ex[q,h]
        def counts(mask,facility=h,day=q):
            return np.bincount(day[mask]*F+facility[mask],minlength=N*F).reshape(N,F).astype('int32')
        suspect=r.random(m)<np.where(truth,.92,.044)
        pres=suspect&(r.random(m)<.42)
        indicated=suspect&(r.random(m)<np.where(pres,.24,.068))
        referral=indicated&(vec('total_beds')[h]==0)
        ill=r.integers(1,6,m)
        ep=np.array([f'E{district:02}{year}{j:07}' for j in range(m)],object)
        visit='V'+ep
        write(7,'episode_truth',pd.DataFrame(dict(episode_id=ep,true_dengue=truth,onset_date=days[t[q]]-pd.to_timedelta(ill-1,unit='D'),residence_district_id=key,non_dengue_cause=np.where(truth,None,'other_fever'),outbreak_id=np.where(is_excess,outbreak[t[q]],None))),part)
        write(2,'visits',pd.DataFrame(dict(visit_id=visit,episode_id=ep,facility_id=ids[h],visit_date=days[t[q]],residence_district_id=key,fever_flag=True,syndrome_category='fever',dengue_clinical_status=np.select([pres,suspect],['presumptive','suspected'],'none'),illness_day_at_visit=ill,admission_indicated=indicated,referral_intent=referral,source_available_ts=release[t[q]])),part)
        sus=counts(suspect);dem=counts(indicated)
        nd=r.binomial(total-fever,.021)
        write(2,'facility_day_visits',frame(total_visits=total,fever_visits=fever,syndromic_fever_new=fever,suspected_dengue_visits=sus,dengue_admission_indicated=dem,non_dengue_admission_indicated=nd),part)
        sel=np.flatnonzero(suspect & (lab_rng.random(m)<np.where(pres,.9,.63)))
        event,conf,orders,performed,good,positive,first,pending=queue.process(key,lab_rng,sel,q,h,ep,visit,truth,ill,t,vec('estimated_daily_dengue_test_capacity'))
        write(3,'lab_events',event,part)
        write(3,'confirmation_events',conf,part)
        zero=grid()
        lab=frame(tests_ordered=orders,tests_performed=performed,valid_tests=good,positive_tests=positive,negative_tests=good-positive,pending_tests=pending,invalid_tests=performed-good,inconclusive_tests=zero,confirmed_episodes=first)
        lab['source_available_ts']+=pd.Timedelta(minutes=30)
        write(3,'facility_day_lab',lab,part)
        pre=frame(fever_visits=fever,syndromic=fever,suspected_dengue_visits=sus,presumptive=counts(pres),laboratory_confirmed=first,unique_fever_episodes=fever,valid_tests=good,positive_tests=positive)
        pre['source_available_ts']+=pd.Timedelta(minutes=30)
        write(4,'surveillance_pre_resource',pre,part)
        # State persists across years. No movement across districts.
        beds=vec('total_beds')*a;oper=np.maximum(vec('staffed_beds')*a,(beds*.94).astype(int))
        staffed=np.minimum(beds,vec('staffed_beds')*a)
        oper=np.minimum(oper,beds)
        staff=bed_rng.binomial((vec('doctor_count')+vec('nurse_count')+vec('lab_technician_count'))*a,.89)
        op,adm,dadm,dis,dead,close,dclose,unmet,stock,receipts,opening_stock,transfer_in,transfer_out=[grid() for _ in range(13)]
        # Within-district redirection before admission is counted only at destination.
        redirected=grid();rejected=grid();destinations=np.argsort(-vec('staffed_beds'))
        icu=np.minimum(staffed,vec('icu_beds')*a)
        nurses=critical.binomial(vec('nurse_count')*a,.89)
        staff=nurses+critical.binomial((vec('doctor_count')+vec('lab_technician_count'))*a,.89)
        movements=[]
        for i,k in enumerate(t):
            op[i]=occ;ending=(closing==days.values[k])
            dead[i]=bed_rng.binomial(occ,.00065)
            ddead=bed_rng.hypergeometric(docc,occ-docc,dead[i])
            docc-=ddead;occ-=dead[i]
            dd=bed_rng.binomial(docc,.23);other=bed_rng.binomial(occ-docc,.26)
            dis[i]=np.where(ending,occ,dd+other)
            docc=np.where(ending,0,docc-dd);occ-=dis[i]
            room=np.maximum(0,staffed[i]-occ)*(~ending)
            # Already admitted non-dengue patients moving to higher-care hospitals.
            candidates=critical.binomial(occ-docc,.004)*(icu[i]==0)
            slots=np.maximum(0,np.minimum(room,icu[i]-occ//12))
            if candidates.any() and slots.any():
                targets=list(np.flatnonzero(slots))
                for src in np.flatnonzero(candidates):
                    while candidates[src] and targets:
                        dst=targets[-1]
                        amount=min(slots[dst],candidates[src])
                        transfer_out[i,src]+=amount;transfer_in[i,dst]+=amount
                        slots[dst]-=amount;candidates[src]-=amount
                        movements.append((days[k],ids[src],ids[dst],amount))
                        if not slots[dst]:targets.pop()
                occ+=transfer_in[i]-transfer_out[i]
                room=np.maximum(0,staffed[i]-occ)*(~ending)
            dadm[i]=np.minimum(dem[i],room)
            room-=dadm[i]
            needed=dem[i]-dadm[i]
            for source in np.flatnonzero(needed):
                for target in destinations:
                    if not room[target]:continue
                    take=min(needed[source],room[target])
                    needed[source]-=take;room[target]-=take;dadm[i,target]+=take;redirected[i,source]+=take
                    if not needed[source]:break
            rejected[i]=needed
            other_adm=np.minimum(room,nd[i])
            adm[i]=dadm[i]+other_adm;unmet[i]=needed+nd[i]-other_adm
            occ+=adm[i];docc+=dadm[i];close[i]=occ;dclose[i]=docc
            opening_stock[i]=kits
            receipts[i]=np.where((kits<10)&queue.enabled,40,0)
            receipts[i]+=np.maximum(0,performed[i]-kits-receipts[i])
            kits+=receipts[i]-performed[i];stock[i]=kits
        assert np.array_equal(op+adm+transfer_in-transfer_out-dis-dead,close) and (dclose<=close).all()
        assert np.array_equal(opening_stock+receipts-performed,stock) and stock.min()>=0
        assert np.array_equal(dadm.sum(1)+rejected.sum(1),dem.sum(1))
        transfer=pd.DataFrame(movements,columns=['date','from_facility_id','to_facility_id','patients'])
        transfer['transfer_id']=[f'T{part}.{j}' for j in range(len(transfer))]
        transfer['district_id']=key
        write(5,'transfers',transfer,part)
        assert transfer_in.sum()==transfer_out.sum()==transfer.patients.sum()
        intensive=np.minimum(critical.binomial(dclose,.14),icu)
        occupied_icu=intensive+np.minimum(icu-intensive,critical.binomial(close-dclose,.08)+transfer_in)
        occupied_icu=np.minimum(occupied_icu,intensive+close-dclose)
        # Ensure general beds can hold remaining patients when the ward split is tight.
        need=np.maximum(0,np.minimum(close,staffed)-staffed+icu-occupied_icu)
        intensive+=np.maximum(0,need-(close-dclose-occupied_icu+intensive))
        occupied_icu+=need
        assert (intensive<=dclose).all() and (occupied_icu<=icu).all()
        resource={}
        for label,inventory,demand in [('iv_bags',fluid,supply.poisson(close*.22+dclose*.6)),('oxygen_units',oxygen,supply.poisson(occupied_icu*.9))]:
            opening_inv,received_inv,used_inv,short_inv,remaining,expired=[grid() for _ in range(6)]
            target=np.where(beds>0,8+beds*2,0)
            for i,k in enumerate(t):
                opening_inv[i]=inventory
                received_inv[i]=np.maximum(0,target[i]-inventory)*((k%7==0)|(opening==days.values[k]))*(supply.random(F)>.05)
                inventory+=received_inv[i]
                used_inv[i]=np.minimum(inventory,demand[i])
                short_inv[i]=demand[i]-used_inv[i]
                inventory-=used_inv[i]
                expired[i]=np.where(closing==days.values[k],inventory,0)
                inventory-=expired[i];remaining[i]=inventory
            assert np.array_equal(opening_inv+received_inv-used_inv-expired,remaining)
            resource.update({label:remaining,'opening_'+label:opening_inv,'received_'+label:received_inv,'used_'+label:used_inv,'short_'+label:short_inv,'retired_'+label:expired})
        res=frame(**resource,available_nurses=nurses,staffed_icu=icu,occupied_icu=occupied_icu,dengue_icu=intensive,tests_per_day=vec('estimated_daily_dengue_test_capacity')*a,physical_beds=beds,operational_beds=oper,staffed_beds=staffed,opening_occupied_beds=op,occupied_beds=close,dengue_occupied_beds=dclose,admissions=adm,dengue_admissions=dadm,discharges=dis,transfers_in=transfer_in,transfers_out=transfer_out,deaths=dead,available_staff=staff,opening_kits=opening_stock,kits_received=receipts,kits_used=performed,diagnostic_kits=stock,unmet_demand=unmet,over_staffed_capacity=close>staffed,referrals_sent=redirected)
        res['source_available_ts']+=pd.Timedelta(hours=1)
        write(5,'facility_day_resources',res,part)
        for name in ['admissions','dengue_admissions','discharges','deaths','transfers_in','transfers_out']:pre[name]=res[name]
        pre['source_available_ts']=res.source_available_ts
        pre['taluka_shape_id']=f.taluka_shape_id.to_numpy()[fi]
        write(4,'surveillance_final',pre,part)
        daily=pre.groupby(['district_id','date']).sum(numeric_only=True).reset_index()
        daily['source_available_ts']=release[t]+pd.Timedelta(hours=1)
        assert daily.laboratory_confirmed.sum()==first.sum()
        write(4,'district_daily',daily,part)
        write(4,'taluka_daily',pre.groupby(['district_id','taluka_shape_id','date'],dropna=False).sum(numeric_only=True).reset_index(),part)
        stats.append(report(key,part,f,days,t,ti,fi,pre,lab,res,disruption[t],rep,corrections))
    save(pd.concat(stats,ignore_index=True),proc/'district_daily'/(key+'.parquet'))
    print(key,'complete',round(time.time()-clock,1),flush=True)

def report(key,part,f,days,t,ti,fi,pre,lab,res,disrupt,r,corrections):
    dates=days[t];n=len(t)
    clock=dates.tz_localize('Asia/Kolkata')
    result=pd.DataFrame(dict(district_id=key,date=dates,as_of_timestamp=clock+pd.Timedelta(hours=23,minutes=59),simulation_run_id=run,data_mode='simulation'))
    expected=np.zeros(n,int);received=expected.copy();on_time=expected.copy()
    missing=[set() for _ in range(n)]
    for channel,flag,source,names in [
        ('hospital','syndromic_reporting_enabled',pre,['fever_visits','suspected_dengue_visits','admissions','discharges','dengue_admissions']),
        ('lab','laboratory_reporting_enabled',lab,['valid_tests','positive_tests','negative_tests','tests_ordered','invalid_tests','pending_tests','confirmed_episodes']),
        ('resources','hospital_resource_reporting_enabled',res,['staffed_beds','occupied_beds','dengue_occupied_beds','available_staff','diagnostic_kits','available_nurses','physical_beds','operational_beds','staffed_icu','occupied_icu','dengue_icu','tests_per_day','iv_bags','oxygen_units','transfers_in','transfers_out'])]:
        eligible=f[flag].to_numpy()[fi] & (pd.to_datetime(f.surveillance_activation_date).to_numpy()[fi]<=dates.values[ti])
        idx=np.flatnonzero(eligible)
        sites=fi[idx];j=ti[idx];stamp=clock[j];fid=f.facility_id.to_numpy()[sites]
        rid=np.array([f'R{channel[0]}{part}.{k}' for k in idx],object)
        prob=f.baseline_reporting_probability.to_numpy()[sites]
        ok=r.random(len(j))<np.where(disrupt[j],prob*.28,prob)
        late=r.random(len(j))<.12
        delay=np.where(late,r.integers(25,72,len(j)),r.integers(0,150,len(j))/60)
        sent=stamp+pd.Timedelta(hours=21)+pd.to_timedelta(delay,unit='h')
        at=sent+pd.Timedelta(minutes=2)
        due=stamp+pd.Timedelta(hours=23)
        seen=ok&(at<=stamp+pd.Timedelta(hours=23,minutes=59))
        payload=source.iloc[idx][names].reset_index(drop=True)
        nil=(payload==0).all(axis=1).to_numpy() if channel!='resources' else np.zeros(len(j),bool)
        scheduled=pd.DataFrame(dict(report_id=rid,facility_id=fid,district_id=key,channel=channel,period_start=dates[j],period_end=dates[j],due_at=due,eligible=True))
        assert len(set(rid))==len(rid)
        event=pd.DataFrame(dict(report_id=rid,revision=1,payload_ref='P'+rid,submitted_at=sent,received_at=sent+pd.Timedelta(minutes=1),accepted_at=at,acceptance_status='accepted',is_nil=nil,field_completeness=1.,source_available_ts=at))
        payload['payload_ref']='P'+rid;payload['channel']=channel;payload['source_grain']='facility_day';payload['facility_id']=fid;payload['date']=dates[j]
        events,payloads=ledger(scheduled,event,payload,ok,corrections,channel)
        for name,df in [('report_schedules',scheduled),('report_events',events),('report_payloads',payloads)]:
            write(6,name+'/'+channel,df,part)
        for k,site in zip(j[~seen],fid[~seen]):missing[k].add(site)
        expected+=np.bincount(j,minlength=n);received+=np.bincount(j[seen],minlength=n)
        on_time+=np.bincount(j[seen&(at<=due)],minlength=n)
        current=visible(events,events.report_id.map(pd.Series(stamp+pd.Timedelta(hours=23,minutes=59,seconds=59),index=rid)))
        accepted=current.merge(payloads,on='payload_ref',validate='one_to_one')
        assert set(accepted.report_id)==set(rid[seen])
        result[channel+'_partial']=accepted.field_completeness.lt(1).groupby(accepted.date).sum().reindex(dates,fill_value=0).to_numpy()
        sums=accepted.groupby('date')[names].sum(min_count=1).reindex(dates).reset_index(drop=True)
        for name in names:result[name]=sums[name].astype('Int64')
    result['expected_reports']=expected;result['received_reports']=received
    result['on_time_reports']=on_time;result['backlog']=expected-received
    result['affected_facility_ids']=[sorted(x) for x in missing]
    result['reporting_completeness']=received/np.where(expected>0,expected,np.nan)
    result['reported_cases']=result.confirmed_episodes
    result['stock_units']=result.iv_bags
    result['fever_cases']=result.fever_visits
    return result

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--workers',type=int,default=2)
    p.add_argument('--only',nargs='+')
    p.add_argument('--resume',action='store_true')
    args=p.parse_args()
    keys=args.only or pd.read_parquet(d1/'facilities.parquet').groupby('district_id').size().sort_values().index.tolist()
    if args.resume:keys=[k for k in keys if not (proc/'district_daily'/(k+'.parquet')).exists()]
    if args.workers==1:
        for k in keys:simulate(k)
    else:
        with ProcessPoolExecutor(args.workers) as pool:list(pool.map(simulate,keys))


