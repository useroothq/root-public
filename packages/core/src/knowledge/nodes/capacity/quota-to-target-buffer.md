---
id: capacity/quota-to-target-buffer
domain: capacity
title: Quota-to-target buffer
question: How much street quota do we need above the company target to buffer for attainment variance?
metrics: [sales_capacity, capacity_coverage, capacity_gap, remaining_target]
checks: []
brain_files: [brain/CAPACITY.md, brain/TARGETS.md]
related: [capacity/quota-and-ramp-model, capacity/hiring-lead-time, pipeline/pipeline-coverage]
---

# Quota-to-target buffer

## Question

Answers whether assigned ramped quota (`sales_capacity`) gives leadership enough cushion above the operating plan (`brain/TARGETS.md`) to absorb normal rep attainment variance and attrition.

## Method

1. Pull `metrics { kind: "capacity", period }` to read `capacity_coverage_pct` (`sales_capacity_usd` divided by `target_usd`), `capacity_gap_usd` and `capacity_surplus_usd`.
2. Distinguish two gaps:
   - `capacity_coverage_pct < 100%`: the team mathematically cannot hit the target even if every active rep hits 100% of ramped quota.
   - `capacity_coverage_pct` between 100% and 110%: zero or thin buffer if any rep misses or leaves mid-quarter.
3. Pair `capacity_coverage_pct` with `pipeline_coverage` (`metrics { kind: "coverage", period }`): both headcount capacity and open pipeline must cover the target.
4. Record the team's chosen street-quota cushion in `brain/domains/capacity/decisions.md`.

## Limits

- Over-assigning unrealistic individual quotas to manufacture a fake capacity buffer destroys rep morale and hides real hiring needs.
- Root reports exact `capacity_coverage_pct` and never invents a target buffer percentage for the team.

## Sources

- [fact] `capacity_coverage` (`capacity_coverage_pct`), `capacity_gap` and `capacity_surplus_usd` are computed in code from `brain/CAPACITY.md` and `brain/TARGETS.md`.
- [benchmark] Many B2B sales organizations plan 110% to 125% ramped street quota relative to the board operating plan to absorb rep attainment distribution and unplanned attrition.
- [opinion] Checking both capacity coverage and pipeline coverage every quarter exposes plan risk early enough to adjust hiring or targets.
