---
id: metrics/sales-velocity
domain: metrics
title: Sales velocity levers
question: What levers move our revenue velocity fastest: deal size, win rate, cycle time or pipeline volume?
metrics: [avg_deal_size, win_rate, days_to_close, pipeline_created]
checks: [PIPE-06, PROC-04]
brain_files: [brain/METRICS.md]
related: [metrics/shared-definitions, pipeline/stage-conversion, pipeline/pipeline-creation]
---

# Sales velocity levers

## Question

Answers which of the four core revenue levers (qualified pipeline volume, average won deal size, win rate, and median days to close) is the biggest bottleneck right now.

## Method

1. Pull `metrics { kind: "revenue" }` to read all four components computed in code: `headline.pipeline_created_usd`, `headline.avg_deal_size_usd` (with `headline.deals_with_value`), `headline.win_rate_pct` and `headline.days_to_close_won` / `headline.days_to_close_lost`.
2. Inspect `PIPE-06` (deals stuck in stage more than twice the stage median) and `PROC-04` (won deals opened within a day of closing): both distort `days_to_close` if left uncleaned.
3. Diagnose which single lever has the cleanest upside before proposing changes:
   - Low `pipeline_created`: demand or outbound capacity bottleneck.
   - Low `win_rate` with high `no_decision`: qualification or ICP fit issue.
   - Long `days_to_close` with high `PIPE-06`: mid-funnel stage stall or missing exit criteria.
4. Track baseline values in `brain/domains/metrics/state.md` so quarterly reviews measure real movement across all four levers.

## Limits

- Read `days_to_close` for won and lost deals separately: a fast loss is not a fast sale.
- `avg_deal_size` leaves out won deals with no amount; check `headline.deals_with_value` beside it.

## Sources

- [fact] `avg_deal_size`, `win_rate`, `days_to_close` and `pipeline_created` are defined in Root's metrics registry and served by `metrics { kind: "revenue" }`.
- [opinion] Improving two levers modestly (such as disqualifying bad-fit deals to lift win rate while cutting mid-funnel stalls) compounds faster than pushing top-of-funnel volume alone.
