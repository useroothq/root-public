---
id: pipeline/sales-capacity
domain: pipeline
title: Sales capacity
question: Do we have enough ramped rep capacity to carry the target?
metrics: [ramped_reps, sales_capacity, capacity_coverage, capacity_gap]
checks: []
brain_files: [brain/CAPACITY.md, brain/TARGETS.md]
related: [pipeline/pipeline-coverage, pipeline/pipeline-creation]
---

# Sales capacity

## Question

Answers how much ramped quota the sales team actually has on the floor for a period, how much quota is lost to ramp, and whether headcount and start dates can carry the target.

## Method

1. Pull `metrics { kind: "capacity", period }` (default `this_quarter`, or `next_quarter`). Do not estimate ramp or headcount in prose.
2. Check `status` first. If `no_capacity`, ask the team for their quota-carrying reps, start dates, ramp months and quarterly quotas, then propose them into `brain/CAPACITY.md`.
3. Report `headcount` (active, ramped, ramping, not started, departed), `ramped_fte`, `sales_capacity_usd`, `ramp_cost_usd`, and against `brain/TARGETS.md` report `capacity_coverage_pct` and `capacity_gap_usd` (or `capacity_surplus_usd`).
4. Read capacity beside `metrics { kind: "coverage", period }`: a team can have enough ramped quota on paper while still being short on open pipeline, or vice versa.

## Limits

- Root never invents headcount, start dates, ramp lengths or quotas; everything comes from `brain/CAPACITY.md`.
- Ramp is modeled linearly from 0% on start date to 100% after each rep's ramp months, and monthly periods use one third of quarterly quota.
- State every caveat returned by the report: missing target, confirmations older than 90 days, missing start dates or missing ramp lengths.
- Having 100% capacity coverage leaves zero buffer for rep misses or attrition; many teams plan above 100% street quota relative to company target.

## Sources

- [fact] Ramped rep equivalents (`ramped_reps`), `sales_capacity`, `capacity_coverage` and `capacity_gap` are computed once in Root's metrics registry from `brain/CAPACITY.md` and `brain/TARGETS.md`.
- [benchmark] B2B sales organizations commonly carry 110% to 125% assigned street quota relative to the company's operating plan to buffer for rep attainment variance and attrition.
- [opinion] Hiring a rep inside a quarter rarely fixes that quarter's revenue gap because linear ramp pushes most of their productive capacity into the following quarter.
