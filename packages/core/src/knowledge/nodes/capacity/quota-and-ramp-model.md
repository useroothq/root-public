---
id: capacity/quota-and-ramp-model
domain: capacity
title: Quota and ramp model
question: How much ramped quota do we have on the floor this quarter and next?
metrics: [ramped_reps, sales_capacity, capacity_coverage, capacity_gap]
checks: []
brain_files: [brain/CAPACITY.md, brain/TARGETS.md]
related: [capacity/hiring-lead-time, capacity/quota-to-target-buffer, pipeline/sales-capacity]
---

# Quota and ramp model

## Question

Answers how many ramped rep equivalents (`ramped_reps`), how much ramped quota (`sales_capacity`), and how much ramp drag (`ramp_cost_usd`) the team has for a quarter or month.

## Method

1. Call `metrics { kind: "capacity", period }` (`this_quarter`, `next_quarter`, `this_month` or `next_month`). Never estimate ramp or prorate quotas by hand.
2. If `status` is `no_capacity`, ask the team for their quota-carrying reps, start dates, ramp months and quarterly quotas, then propose them into `brain/CAPACITY.md`.
3. Report active headcount split (ramped, ramping, not started, departed), `active_fte`, `ramped_fte`, `sales_capacity_usd`, `ramp_cost_usd`, and against `brain/TARGETS.md` report `capacity_coverage_pct` and `capacity_gap_usd` (or `capacity_surplus_usd`).
4. State every caveat returned: missing target, confirmations older than 90 days, missing start dates or missing ramp lengths.

## Limits

- Ramp is linear from 0% on start date to 100% after `ramp_months` (50.0% across a full quarter for a rep starting day 1 with a 3-month ramp); monthly periods use one third of quarterly quota.
- Root never invents headcount, start dates or quotas.

## Sources

- [fact] `ramped_reps`, `sales_capacity`, `capacity_coverage` and `capacity_gap` are computed in `packages/core/src/metrics/capacity.mjs` from `brain/CAPACITY.md` and `brain/TARGETS.md`.
- [opinion] Separating `full_quota_usd` from `sales_capacity_usd` makes the real cost of onboarding ramp visible during annual and quarterly planning.
