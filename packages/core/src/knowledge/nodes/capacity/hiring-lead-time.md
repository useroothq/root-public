---
id: capacity/hiring-lead-time
domain: capacity
title: Hiring lead time and start dates
question: When do we need to hire a new rep so they actually contribute to a future quarter's target?
metrics: [ramped_reps, sales_capacity, capacity_gap, days_to_close]
checks: []
brain_files: [brain/CAPACITY.md, brain/TARGETS.md]
related: [capacity/quota-and-ramp-model, capacity/quota-to-target-buffer, pipeline/pipeline-creation]
---

# Hiring lead time and start dates

## Question

Answers how far ahead a new sales hire must start to close a future quarter's `capacity_gap`, accounting for linear ramp and sales cycle length.

## Method

1. Pull `metrics { kind: "capacity", period: "next_quarter" }` (or an explicit period like `"2027-Q2"`) and check `headline.days_to_close_won` from `metrics { kind: "revenue" }` to see the size of `capacity_gap_usd` and how long a won deal takes to close.
2. Add planned hires as dated rows in `brain/CAPACITY.md` (for example `Planned AE #1`, start date `2027-04-01`, ramp months, quarterly quota) so Root models their exact `ramped_fte` and `ramped_quota_usd` per quarter.
3. Account for the full lead time: recruiting time to signed offer, plus notice period, plus ramp months before a rep reaches 100% quota.
4. Record confirmed hiring plans and target start dates in `brain/domains/capacity/decisions.md`.

## Limits

- A rep whose start date falls inside a quarter with a 3-month ramp contributes at most 50% of their quarterly quota in that quarter (and less if they start mid-quarter).
- Adding headcount without enough `pipeline_created` per rep lowers attainment rather than closing the revenue gap.

## Sources

- [fact] `salesCapacity` models future hires (`not_started` before their start date, `ramping` during their ramp window) directly from `brain/CAPACITY.md`.
- [benchmark] B2B AE ramp commonly runs 3 months for SMB/velocity motions and 4 to 6 months for mid-market or enterprise cycles, roughly tracking 1x to 1.5x median sales cycle length.
- [opinion] Planning AE start dates at least one full quarter before the revenue is needed avoids last-minute hiring that misses the target window.
