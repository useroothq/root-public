---
id: pipeline/stage-conversion
domain: pipeline
title: Stage conversion
question: Where are deals stalling or dropping out of our funnel?
metrics: [stage_conversion, stage_moves, pipeline_by_stage, days_to_close]
checks: [PIPE-06]
brain_files: [brain/HOW-WE-SELL.md]
related: [pipeline/pipeline-creation, pipeline/deal-slippage, pipeline/pipeline-hygiene]
---

# Stage conversion

## Question

Answers which funnel stage loses the most deals, where deals stall longest, and whether current stage definitions match how buyers actually advance.

## Method

1. Read `stage_conversion` and median days in stage from `metrics { kind: "revenue" }`, and weekly `stage_moves` and `pipeline_by_stage` from `metrics { kind: "metric" }`.
2. Pair stage drop-off with `PIPE-06` (open deals stuck longer than twice their stage median) to distinguish healthy slow cycles from stalled deals.
3. Read `brain/HOW-WE-SELL.md` to check each stage's exit criteria against what buyers actually did in calls and emails (`brief` and `conversations`).
4. Read `days_to_close` for won and lost deals separately: a fast loss is not a fast sale.

## Limits

- Root withholds stage conversion rates when fewer than 8 deals have stage history for a stage; never invent a percentage on tiny samples.
- A deal lost or disqualified directly from a stage does not count as having advanced past it.
- If reps skip stages or update stages only right before closing (`PROC-04`), stage conversion reflects CRM habits rather than buyer progression.

## Sources

- [fact] Stage conversion is computed once in Root's metrics registry from each deal's dated stage history, withholding rates below 8 deals.
- [fact] Audit check `PIPE-06` identifies open deals stuck in their current stage for more than twice that stage's median.
- [opinion] Fixing the single widest drop-off stage with clear buyer-verifiable exit criteria lifts revenue faster than adding more top-of-funnel volume.
