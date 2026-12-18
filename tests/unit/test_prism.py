"""Controlled Prism evidence, missingness, ranking and temporal safety."""
import math
import unittest
from datetime import timedelta

from ml.common.outputs import Cluster, EngineStatus, ForecastPoint, CaseForecast, ResourcePoint, ResourceForecast
from ml.common.inputs import Beds
from ml.engines.prism.scoring import CHANNELS, Policy, band, combine, review
from ml.engines.prism.detector import local_channels, spatial, preparedness
from ml_service.sample import sample


class FusionTests(unittest.TestCase):
    def setUp(self):
        self.policy = Policy.load()
        self.values = dict(zip(CHANNELS, (.8, .9, .6, .5)))

    def test_illustrative_77_and_additive_evidence(self):
        score, mass, points, missing = combine(self.values, self.policy)
        self.assertEqual((score, mass, missing), (77, 1, []))
        for name, expected in zip(CHANNELS, (36, 27, 9, 5)):
            self.assertAlmostEqual(points[name], expected)
        self.assertEqual(band(score, self.policy), "high")

    def test_missing_channel_renormalization(self):
        index, mass, points, missing = combine(self.values | {"spatial": None}, self.policy)
        self.assertEqual(missing, ["spatial"])
        self.assertAlmostEqual(mass, .85)
        self.assertIsNone(points["spatial"])
        self.assertAlmostEqual(index, 80)

    def test_requires_clinical_and_sufficient_mass(self):
        for edits in ({"clinical": None}, {"laboratory": None, "spatial": None}, dict.fromkeys(CHANNELS)):
            index, _, points, _ = combine(self.values | edits, self.policy)
            self.assertIsNone(index)
            self.assertEqual(band(index, self.policy), "unknown")
            self.assertTrue(all(v is None for v in points.values()))

    def test_zero_is_observed_and_upper_bound_clipped(self):
        self.assertEqual(combine(dict.fromkeys(CHANNELS, 0.), self.policy)[0], 0)
        self.assertEqual(combine(dict.fromkeys(CHANNELS, 1.), self.policy)[0], 100)
        self.assertEqual([band(v, self.policy) for v in (0, 39.99, 40, 65, 80, 100)],
                         ["low","low","watch","high","critical","critical"])

    def test_reject_nonfinite_or_unscaled_values(self):
        for v in (-.01, 1.01, math.nan, math.inf, True):
            with self.assertRaises(ValueError):
                combine(self.values | {"clinical": v}, self.policy)

    def test_invalid_config(self):
        for changes in (dict(weights=[0, .5, .25, .25]), dict(weights=[1.]*4), dict(bands=[40,30,80]),
                        dict(positivity_bounds=[.4,.3]), dict(critical_gap_fraction=0),
                        dict(cluster_strength=[0, .9, .4, 1]), dict(extra_key=1)):
            with self.assertRaises(ValueError):
                Policy.model_validate(self.policy.model_dump() | changes)

    def test_feature_masks_and_environment(self):
        f = sample().observations[-1].features.model_copy(update=dict(
            positivity_input=.8, lab_missing=1, rainfall_prior_14_mean=10., humidity_pct=70.))
        masked = local_channels(f, None, None, self.policy)
        self.assertIsNone(masked["laboratory"])
        self.assertEqual(masked["environmental"], .5)
        f = f.model_copy(update=dict(lab_missing=0, humidity_pct=None))
        self.assertEqual(local_channels(f, None, None, self.policy)["laboratory"], 1.)
        self.assertIsNone(local_channels(f, None, None, self.policy)["environmental"])

    def test_spatial_singleton_and_neighbour_roles(self):
        day = sample().origin
        single = Cluster(cluster_id="a", start_date=day, end_date=day, district_ids=("A",),
                         watch_district_ids=("B",), severity="critical")
        group = single.model_copy(update={"district_ids": ("A","C")})
        self.assertEqual(spatial("A", [single], {}, "ok", self.policy)[:2], (0., "member"))
        self.assertEqual(spatial("A", [group], {}, "ok", self.policy)[0], 1.)
        self.assertEqual(spatial("B", [group]*2, {}, "ok", self.policy)[:2], (.5, "watch"))
        self.assertEqual(spatial("D", [], {}, "ok", self.policy)[:2], (0., "outside"))
        self.assertIsNone(spatial("A", [group], {"geography": "missing"}, "partial", self.policy)[0])
        self.assertIsNone(spatial("A", [], {}, "unavailable", self.policy)[0])

    def test_review_floors(self):
        args = dict(candidate=False, reliability=1., blind=False, backlog=False,
                    growth=0., pressure=0., watch=False)
        for edits, expected in [({}, "low"), (dict(pressure=.25), "urgent"),
                                (dict(candidate=True), "high"), (dict(growth=.75), "high"),
                                (dict(backlog=True), "high"), (dict(reliability=.2), "high"),
                                (dict(reliability=None), "medium"), (dict(watch=True), "medium")]:
            self.assertEqual(review(self.policy, "low", **(args | edits))[0], expected)
        self.assertEqual(review(self.policy, "unknown", **args)[0], "medium")
        self.assertEqual(review(self.policy, "critical", **args)[0], "urgent")

    def test_horizon_missing_day_zero_mean_and_out_of_window(self):
        req = sample()
        f = req.observations[-1].features.model_copy(update={"cases_mean_7": 0.})
        points = [ForecastPoint(target_date=req.origin+timedelta(days=i),
                                predicted_cases=1 if i <= 7 else 100, lower=None, upper=None)
                  for i in range(1, 15)]
        series = CaseForecast(district_id="A", target_definition="mock", model_version="v1", points=points)
        gap = ResourcePoint(target_date=points[0].target_date, resource_type="general_beds",
                            projected_demand=10., available_capacity=8., gap=2., unit="beds")
        later = gap.model_copy(update={"target_date": points[7].target_date, "available_capacity": 0., "gap": 10.})
        census = ResourceForecast(district_id="A", observed=Beds(occupied_beds=1, staffed_beds=8),
                                  forecasts=(gap, later))
        growth, peak = preparedness(req.origin, f, series, census)
        self.assertEqual((growth, peak[0]), (1., .2))
        short = series.model_copy(update={"points": tuple(points[1:])})
        self.assertEqual(preparedness(req.origin, f, short, None), (None, None))
