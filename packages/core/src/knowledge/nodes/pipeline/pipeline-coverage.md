---
id: pipeline/pipeline-coverage
domain: pipeline
title: Pipeline coverage
question: Do we have enough pipeline to hit our target?
metrics: [pipeline_coverage, required_pipeline, remaining_target, pipeline_gap, historical_coverage, in_period_conversion]
checks: [PIPE-02, PIPE-03]
brain_files: [brain/TARGETS.md, brain/METRICS.md]
related: [pipeline/pipeline-creation, pipeline/deal-slippage, pipeline/sales-capacity]
---

# Pipeline coverage

## Question

Answers whether the open pipeline that can still close in a period is enough to cover the remaining new business target, and how large any gap is.

## Method

1. Pull `metrics { kind: "coverage", period }` (default `this_quarter`, or `next_quarter`). Do not compute coverage by hand or apply a fixed 3x rule of thumb.
2. Check `status` first. If `no_target`, stop and ask the team for their period target, then propose it into `brain/TARGETS.md`.
3. State the `basis` Root used:
   - `history`: Root learned `needed_coverage_x` from this team's past quarters in the CRM (`historical_coverage` and `in_period_conversion`), capturing slippage and mid-quarter creation. Say how many past periods it rests on and the range across quarters.
   - `win_rate`: fewer than four usable past quarters were available, so required pipeline falls back to remaining target divided by the workspace's headline `win_rate`.
4. Read `pipeline_gap_usd` alongside `pipeline_created` (recent quarterly creation rate) to judge whether new creation can close the gap before the period ends.
5. Check `PIPE-02` (past-due deals) and `PIPE-03` (deals missing close dates or amounts): those deals are excluded from open coverage and reported as caveats.

## Limits

- Never assume a target from an earlier quarter when `brain/TARGETS.md` has no row for the period.
- When `basis` is `win_rate` and closed deals are below 20, treat required pipeline as a wide range rather than a point estimate.
- Historical coverage uses today's deal amounts because CRMs rarely store full amount history; state that caveat.
- Coverage inside a quarter already underway is a floor because some wins come from deals opened mid-quarter.

## Sources

- [fact] Pipeline coverage, required pipeline, remaining target, pipeline gap, historical coverage and in-period conversion are computed once in Root's metrics registry (`metrics { kind: "coverage" }`).
- [fact] Period targets live in `brain/TARGETS.md` and win-rate settings (`no_decision_counts_as_loss`) live in `brain/METRICS.md`.
- [benchmark] Many B2B sales teams cite 3x pipeline coverage as a starting rule of thumb, but real required coverage varies widely with win rate, deal slippage and sales cycle length.
- [opinion] A team's own historical day-one-to-won conversion is more reliable than a generic multiple because it accounts for how much of their pipeline slips each quarter.
