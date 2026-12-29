---
id: metrics/benchmarks-vs-own-history
domain: metrics
title: Benchmarks versus own history
question: When should we use our own history versus external RevOps benchmarks?
metrics: [historical_coverage, in_period_conversion, stage_conversion, win_rate]
checks: []
brain_files: [brain/METRICS.md, brain/TARGETS.md]
related: [metrics/shared-definitions, pipeline/pipeline-coverage, forecasting/forecast-accuracy]
---

# Benchmarks versus own history

## Question

Answers when Root has enough workspace history to rely on the company's own conversion and coverage numbers versus when small samples require treating a number as a range or external benchmark.

## Method

1. Always check sample sizes and `basis` first:
   - Coverage: Root switches from `win_rate` to `basis: "history"` (`historical_coverage`) once at least 4 usable past quarters (or 6 months) exist in the CRM.
   - Win rate: below 20 closed deals, Root flags `win_rate` as unstable; read it as a range.
   - Stage conversion: Root withholds rates below 8 deals in a stage.
   - Win/loss patterns: below 20 closed deals, read deals individually rather than claiming themes.
2. Prefer this team's own history over generic industry rules of thumb (like "3x coverage") whenever the sample passes Root's minimum threshold.
3. Label every external reference explicitly as a `[benchmark]` and never present it as the team's own target.

## Limits

- A recent pricing, ICP or motion change can make 18-month-old history stale even when the sample size is large; note structural business changes in `brain/domains/metrics/state.md`.

## Sources

- [fact] Root enforces explicit sample thresholds in code: 4 usable quarters for `historical_coverage`, 20 closed deals for stable `win_rate`, and 8 deals per stage for `stage_conversion`.
- [opinion] External benchmarks are useful sanity checks for early-stage teams, but a company's own CRM history quickly becomes more accurate once four quarters of clean data exist.
