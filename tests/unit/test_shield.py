import json
import socket
import threading
import time
import unittest
from dataclasses import replace
from http.client import HTTPConnection
from itertools import product
from types import SimpleNamespace

import uvicorn

from ml.common.core import ROOT, Unavailable
from ml.common.inputs import AllocateRequest, SimulateRequest
from ml.engines.shield.planning import Limit, Need, Policy, allocate, investigations
from ml.evaluation.shield import compare
from ml.inference.shield import Pins, interventions, wire
from ml_service.app import create_app
from tests.fixtures.horizon_smoke import A, B
from tests.unit.test_prism_integration import SnapshotFixture


class AllocationTests(unittest.TestCase):
    def setUp(self):
        self.policy = Policy.load()
        self.rows = [Need(district_id=d, requested=n, priority=p)
                     for d,n,p in zip("ABC",(50,30,20),("low","medium","urgent"))]
        self.risks = [SimpleNamespace(district_id=r.district_id, investigation_priority=r.priority)
                      for r in reversed(self.rows)]

    def test_proportional_and_priority(self):
        base = allocate(self.rows,65,5,self.policy,baseline=True)
        plan = allocate(self.rows,65,5,self.policy)
        self.assertEqual([r.allocated_units for r in base.allocations], [30,18,12])
        self.assertEqual([r.allocated_units for r in plan.allocations], [10,30,20])
        self.assertEqual(base.unmet_demand,plan.unmet_demand)
        self.assertEqual(plan.unmet_demand,40)
        self.assertEqual(compare(base,plan,self.risks,self.policy)["weighted_reduction"],68)

    def test_bounded_optimum(self):
        rows = [r.model_copy(update={"requested":6}) for r in self.rows]
        for budget in range(19):
            base = allocate(rows,budget,0,self.policy,baseline=True)
            proposal = allocate(rows,budget,0,self.policy)
            floors = [r.allocated_units//4 for r in base.allocations]
            best = max(a+2*b+8*c for a,b,c in product(*(range(f,7) for f in floors)) if a+b+c<=budget)
            self.assertEqual(sum(w*r.allocated_units for w,r in zip((1,2,8),proposal.allocations)),best)

    def test_limits_and_ineligible(self):
        rows = [r.model_copy(update={"limit":limit}) for r,limit in zip(self.rows,
                (Limit(receiving_capacity=2),Limit(transport_capacity=3),Limit(eligible=False)))]
        plan = allocate(rows,100,0,self.policy)
        self.assertEqual([r.allocated_units for r in plan.allocations],[2,3,0])

    def test_zero_pool(self):
        plan = allocate(self.rows,2,2,self.policy)
        self.assertIsNone(compare(plan,plan,self.risks,self.policy)["priority"]["utilization"])
        self.assertEqual(plan.unmet_demand,100)

    def test_duplicates_reserve_and_negative(self):
        for rows,n,m in [(self.rows*2,5,0),(self.rows,1,2),(self.rows,-1,0)]:
            with self.assertRaises(ValueError):
                allocate(rows,n,m,self.policy)

    def test_all_districts_deterministic(self):
        rows = [Need(district_id=f"D{i}",requested=1,priority="high") for i in range(36)]
        self.assertEqual(allocate(rows,31,4,self.policy),allocate(rows[::-1],31,4,self.policy))
        self.assertEqual(allocate(rows,31,4,self.policy).unmet_demand,9)

    def test_team_eligibility_and_queue(self):
        self.assertEqual([r["proposed_team"] for r in investigations(self.risks,{"any":"BC","local":"C"})],
                         ["local","any"])
        self.assertEqual([r["status"] for r in investigations(self.risks,{"any":"BC"})],
                         ["proposed","queued"])


class ShieldIntegration(SnapshotFixture, unittest.TestCase):
    def setUp(self):
        self.snap, = self.out["shield"].context
        self.keys = self.req.model_dump(include={"simulation_run_id","inference_run_id","data_mode"})
        self.pool = dict(**self.keys,resource_type="staff",available_units=2,minimum_reserve=1)
        self.params = dict(**self.keys,district_id=A,horizon_days=7,assumptions={"additional_staff":2})
        self.pins = Pins()
        self.pins.publish(self.req,self.out["shield"])

    def test_capacity_only(self):
        for days in (7,14):
            x = self.snap.simulate(A,days,{"additional_staff":2,"additional_supplies":20})
            a,b = x["baseline"],x["result"]
            self.assertEqual(a["cases"],b["cases"])
            self.assertAlmostEqual(a["staff_gap"]-b["staff_gap"],2.)
            self.assertAlmostEqual(a["stock_gap"]-b["stock_gap"],20.)
            self.assertEqual(a,self.snap.simulate(A,days,{})["result"])

    def test_csv_scope_and_future(self):
        path = ROOT/"tests/fixtures/shield_interventions.csv"
        self.assertEqual(interventions(path,self.req,B),{})
        params = interventions(path,self.req,A)
        self.assertEqual(params,{"case_multiplier":.8})
        x = self.snap.simulate(A,14,params)
        self.assertAlmostEqual(x["result"]["cases"],x["baseline"]["cases"]*.8)

    def test_invalid_changes(self):
        for params in ({"effect":1},{"additional_staff":.5},{"case_multiplier":4},
                       {"additional_staffed_beds":999},{"additional_staff":-1}):
            with self.assertRaises(ValueError):
                self.snap.simulate(A,7,params)

    def test_missing_inputs(self):
        with self.assertRaises(Unavailable):
            replace(self.snap,details={}).simulate(A,7,{})
        with self.assertRaises(Unavailable):
            replace(self.snap,risks=()).plan("staff",1,0)
        with self.assertRaises(Unavailable):
            self.snap.simulate("unknown",7,{})

    def test_pin_isolation_and_conflict(self):
        for changes in (dict(simulation_run_id="other"),dict(inference_run_id="other"),dict(data_mode="simulation")):
            with self.assertRaises(Unavailable):
                self.pins.run(AllocateRequest(**(self.pool|changes)))
        with self.assertRaises(ValueError):
            self.pins.publish(self.req,replace(self.out["shield"],context=(replace(self.snap,details={}),)))

    def test_nested_horizons(self):
        short = self.req.model_copy(update={"horizon_days":7})
        _, outcomes = self.registry.infer_with_context(short)
        pins = Pins()
        pins.publish(short, outcomes["shield"])
        pins.publish(self.req, self.out["shield"])
        pins.publish(short, outcomes["shield"])
        self.assertIn("result",pins.run(SimulateRequest(**(self.params | {"horizon_days":14}))))
        with self.assertRaises(ValueError):
            pins.publish(short.model_copy(update={"snapshot_version":"other"}),outcomes["shield"])

    def test_evidence(self):
        records = [dict(district_id=d,gap=p.gap,target_date=p.target_date,unit=p.unit)
                   for d,p in self.snap.demands("staff").items()]
        self.assertEqual(self.pins.run(AllocateRequest(**self.pool,evidence=records)).unmet_demand,1)
        records[0]["gap"] += 1
        with self.assertRaises(ValueError):
            self.pins.run(AllocateRequest(**self.pool,evidence=records))
        _, demand = self.snap.window(A,7)
        self.assertIn("staff",[wire(p).resource_type for p in demand])
        rows = [p.model_dump() for p in demand]
        self.pins.run(SimulateRequest(**self.params,evidence={"forecasts":rows}))
        with self.assertRaises(ValueError):
            self.pins.run(SimulateRequest(**self.params,evidence={"forecasts":rows[:-1]}))

    def test_private_routes(self):
        app = create_app(self.settings,self.registry)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            server = uvicorn.Server(uvicorn.Config(app,log_level="error",ws="none",http="h11"))
            thread = threading.Thread(target=server.run,kwargs={"sockets":[sock]},daemon=True)
            thread.start()
            def post(route,body,status=200,auth=True):
                client = HTTPConnection("127.0.0.1",sock.getsockname()[1],timeout=25)
                try:
                    headers = {"Content-Type":"application/json"}
                    if auth:
                        headers["X-Internal-Token"] = self.settings.token.get_secret_value()
                    client.request("POST","/internal/v1/"+route,json.dumps(body),headers)
                    response = client.getresponse()
                    data = json.loads(response.read())
                    self.assertEqual(response.status,status)
                    return data
                finally:
                    client.close()
            try:
                for _ in range(250):
                    if server.started:
                        break
                    time.sleep(.02)
                self.assertTrue(server.started)
                post("allocate",self.pool,401,False)
                post("simulate",self.params,503)
                post("infer",self.req.model_dump(mode="json"))
                self.assertEqual(post("allocate",self.pool)["status"],"proposed")
                self.assertEqual(post("simulate",self.params)["assumptions"],self.params["assumptions"])
                post("simulate",self.params|{"assumptions":{"bad":1}},422)
            finally:
                server.should_exit = True
                thread.join(timeout=5)
