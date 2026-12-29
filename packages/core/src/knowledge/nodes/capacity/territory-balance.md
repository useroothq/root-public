---
id: capacity/territory-balance
domain: capacity
title: Territory and book balance
question: Are accounts and pipeline balanced fairly across reps?
metrics: [pipeline_value, quiet_deals, new_accounts]
checks: [DQ-01, DQ-05, PIPE-07]
brain_files: [brain/CAPACITY.md]
related: [capacity/quota-and-ramp-model, ownership/account-ownership, pipeline/quiet-deals]
---

# Territory and book balance

## Question

Answers whether open pipeline, target accounts and quiet-deal load are distributed sensibly across active reps, or whether one rep is overloaded while another is starved.

## Method

1. Run `metrics { kind: "audit", area: "data_hygiene" }` and `area: "pipeline"` to check `DQ-01` (unowned open deals), `DQ-05` (unowned companies) and `PIPE-07` (one owner holding most quiet deals well beyond their pipeline share).
2. Compare each active rep's open pipeline (`find { kind: "deals" }` or `sql` grouped by owner) against their `ramped_quota_usd` from `metrics { kind: "capacity" }`.
3. Look for two opposite imbalances: a rep holding far more open deals than they can work (`PIPE-07` quiet concentration), or a newly ramped rep with too little pipeline to hit quota.
4. Log confirmed territory or segment carve decisions in `brain/domains/capacity/decisions.md`.

## Limits

- Unowned deals (`DQ-01`) and unowned companies (`DQ-05`) distort per-rep book comparisons until assigned.
- Comparing raw deal counts without weighting by ICP tier (`icp/account-scoring`) hides unequal territory quality.

## Sources

- [fact] Audit checks `DQ-01`, `DQ-05` and `PIPE-07` detect unowned open deals, unowned companies and disproportionate quiet-deal concentration on one owner.
- [opinion] Rebalancing overloaded books before adding headcount often unlocks immediate pipeline conversion at zero hiring cost.
