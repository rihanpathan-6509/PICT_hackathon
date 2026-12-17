import unittest
from types import SimpleNamespace as NS
from datetime import date,timedelta,datetime,timezone
from ml.engines.pulse.detector import _district, priority_tier
from ml.engines.pulse.model import Policy
from ml.engines.prism.detector import local_channels

class Sustained(unittest.TestCase):
    def signal(self, values, coverage=1.0, positive_offsets=()):
        end=date(2025,6,30)
        policy=Policy.load().model_copy(update={'count_window':7})
        model=NS(policy=policy,forests={'a':object()},train_end=date(2024,12,31),version='test')
        req=NS(origin=end,data_mode='simulation',simulation_run_id='test',inference_run_id='test',
               as_of_timestamp=datetime.now(timezone.utc))
        rows={}
        for n,v in enumerate(reversed(values)):
            f=NS(cases_missing=False,fever_missing=False,lab_missing=True,case_count_input=v,
                 fever_input=10,reporting_completeness=coverage if n==0 else 1.,
                 rainfall_prior_14_mean=None,humidity_pct=None)
            if n in positive_offsets:
                f.lab_missing=False
                f.positivity_input=.2
                f.season_sin=f.season_cos=None
            rows[end-timedelta(days=n)]=NS(features=f,quality_flags=[])
        return rows[end].features,_district(model,'a',rows,{},{},req)[0]

    def test_sustained_without_assay_and_prism(self):
        f,a=self.signal([0]*22+[3]*7)
        self.assertTrue(a.candidate)
        self.assertEqual(a.priority_tier,'watch')
        self.assertEqual(local_channels(f,a,None,None)['clinical'],1.)
        self.assertEqual(next(e.value for e in a.evidence if e.metric=='window_prior'),0.)

    def test_missing_reports_not_replaced(self):
        _,a=self.signal([0]*22+[3]*7,coverage=.05)
        self.assertIsNone(a.anomaly_score)
        self.assertEqual(a.priority_tier,'unscored')
        self.assertFalse(a.candidate)

    def test_no_change(self):
        _,a=self.signal([2]*29)
        self.assertEqual(a.anomaly_score,0.)
        self.assertEqual(a.priority_tier,'none')
        self.assertFalse(a.candidate)

    def test_priority_thresholds(self):
        self.assertEqual(priority_tier(True,.8,1,5),'high')
        self.assertEqual(priority_tier(True,.799,1,5),'watch')
        self.assertEqual(priority_tier(True,.9,0,6),'watch')
        self.assertEqual(priority_tier(False,.9,1,6),'none')

    def test_priority_calendar_window(self):
        for offset,expected in [(6,'high'),(7,'watch')]:
            _,a=self.signal([0]*22+[3]*7,positive_offsets=(0,1,2,3,offset))
            self.assertTrue(a.candidate)
            self.assertEqual(a.priority_tier,expected)
