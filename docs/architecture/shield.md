# SHIELD | Response planning

SHIELD uses the Horizon forecast and the PRISM review order for the same run and cutoff. PRISM carries reporting, anomaly, spatial and shortage evidence. SHIELD fits no model and consumes no evaluation labels. Every output is a proposal. Human operators verify inputs, authorize resources and manage any dispatch separately.

## Scenarios

The baseline is the pinned 7 or 14 days starting tomorrow in India. For each day t, scenario reported cases equal m × forecast(t), with m defaulting to 1. The provisional policy allows 0 through 3. An assumed 0.8 multiplier imposes a 20% reduction. It supplies no evidence of intervention effectiveness. Changing capacity alone leaves cases unchanged. Scenario intervals are withheld because Horizon's calibration applies to the original forecast.

The engine reruns [Horizon](horizon.md) with the original census, length of stay, admissions, ward split, transfers, discharges and non-dengue flows. The following whole, nonnegative additions are treated as ready from day one.

| Assumption | Effect |
|---|---|
| additional_staff | Staff equivalents available each day |
| additional_staffed_beds | General ward staffed places within operational headroom, requiring ward data |
| additional_tests_per_day | Additional daily diagnostic throughput |
| additional_supplies | Once-only inventory increment against cumulative consumption |

Cases are summed over the window. Other fields give separate maxima of demand, capacity and daily gap = max(0, demand − capacity). Peak unmet beds sums ward deficits before taking the maximum, since spare general beds cannot cover ICU deficits. Missing metrics stay null. Missing forecast days, requested capacity without complete observations and infeasible plans cannot produce a scenario.

The offline intervention CSV accepts exactly the header in tests/fixtures/shield_interventions.csv. For each parameter take the latest available_at at or before the cutoff within run, mode and district. Explicit plan assumptions override CSV defaults. Treat all changes as hypothetical. The sample's future row is ignored. The scenario and allocation are independent alternatives. A simulated staff increase does not reserve inventory.

## One allocation decision

Use staff or stock_units (alias supplies). For each district with a defined gap take the earliest such target date per Express v1. This includes explicit zero demand. Unknown gaps never imply zero. Let q be the ceiling of that gap. Never sum daily stock gaps. Restrict to one comparable unit and up to 36 districts. Available units must be an additional deployable pool outside existing facility inventory.

1. Cap c at the minimum of q, transport and receiving limits. An ineligible district has c = 0. Unspecified limits add no restriction. Budget B = min(available − reserve, Σc).
2. Allocate B proportionally to c using floors of Bc/Σc and then the largest remainders. Break ties by district ID. With zero capacity allocate nothing.
3. Guarantee floor(equity_fraction × proportional allocation) per district. Assign remaining units in descending PRISM priority, breaking ties by district ID. The objective minimizes Σ weight × (q − allocation) under caps, guarantees and budget. All units cost one. Moving any free unit from lower to higher weight with room improves the objective, so this ordering is optimal for this single-pool problem. Strictly increasing weights affect the objective value and preserve the ordering.
4. Report total and weighted unmet units and deployed/(available − reserve), null for zero denominator. Compare like-for-like pools only.

For low, medium and urgent requests of 50, 30 and 20 with 60 deployable units, proportional gives 30, 18 and 12. At a 25% guarantee and weights 1, 2, 4 and 8, priority gives 10, 30 and 20. Both leave 40 unmet. Weighted unmet drops from 108 to 40 in this constructed example. The two-district demo has only one positive staff request, so both policies tie.

## Investigation proposals

An offline team roster maps each available team to eligible districts. NetworkX matches teams one-to-one to non-low PRISM priorities. First maximize the number served, then prefer earlier ranks with edge weight 2^(queue length − zero-based rank). Unmatched districts stay queued. The roster must reflect current availability and travel restrictions. No routes, schedules or approvals are inferred.

## Internal interface

Use X-Internal-Token over the trusted private service. POST /internal/v1/infer first. Its shield list stays empty until an operator specifies inventory. The engine status indicates planning readiness. Use the same simulation_run_id, inference_run_id and data_mode in subsequent commands.

- POST /internal/v1/allocate takes resource_type, available_units and minimum_reserve. Optional evidence is the earliest defined district gap, unit and target_date per district with district_id.
- POST /internal/v1/simulate takes district_id, horizon_days and assumptions. Optional evidence is an object containing forecasts with every pinned resource row in the window. Simulation responses use staff and stock_units labels and identifier-safe units. Use stock_units for the Express database lookup.
- Supplied evidence must match the pinned rows exactly. Missing pins or unavailable inputs return 503. Invalid assumptions or changed evidence return 422. Conflicting published snapshots return 409.

For example, inside the README FastAPI try block just after inference, run the following in PowerShell.

```powershell
$pin = @{simulation_run_id=$response.simulation_run_id; inference_run_id=$response.inference_run_id; data_mode=$response.data_mode}
$pool = $pin + @{resource_type="staff"; available_units=2; minimum_reserve=1}
$scenario = $pin + @{district_id="DEMO-D01"; horizon_days=7; assumptions=@{additional_staff=2}}
Invoke-RestMethod "$url/allocate" -Method Post -Headers $headers -ContentType "application/json" -Body ($pool | ConvertTo-Json)
Invoke-RestMethod "$url/simulate" -Method Post -Headers $headers -ContentType "application/json" -Body ($scenario | ConvertTo-Json)
```

A single input may request both horizons under one pin when overlapping forecasts match. Planning retains the longer horizon and its priorities. Use a separate inference ID for independent decisions. Use a single worker. A process retains the last 32 published pins by default. After eviction or restart repeat inference from the original snapshot. No persistent inventory or reservation ledger exists. Receiving caps, transport limits and team eligibility are offline plan inputs because v1 has no dedicated fields for them. Verify live Express publication and access controls before deployment. All current fixtures, resource rates, priority weights and scenarios are illustrative.
