---
id: pipeline/pipeline-hygiene
domain: pipeline
title: Pipeline hygiene
question: Can we trust the pipeline data we are reviewing?
metrics: [pipeline_value, quiet_deals, close_date_moves]
checks: [PIPE-01, PIPE-02, PIPE-03, PIPE-04, PIPE-06, PIPE-07, PIPE-08, PIPE-09, PROC-04]
brain_files: [brain/HOW-WE-SELL.md, brain/METRICS.md]
related: [pipeline/quiet-deals, pipeline/deal-slippage, pipeline/pipeline-coverage]
---

# Pipeline hygiene

## Question

Answers whether the open pipeline in the CRM is clean enough to trust for coverage, reviews and forecasting, and which hygiene problems to fix first.

## Method

1. Run `metrics { kind: "audit", area: "pipeline" }` for pipeline hygiene (`PIPE-01`–`PIPE-04`, `PIPE-06`–`PIPE-09`) and lead with the `hygiene_score` out of 100 and its severity weights (`high: 3, medium: 2, low: 1`). Request `area: "process"` for `PROC-04` and `area: "renewals"` (or the full audit without `area`) when checking `PIPE-05`.
2. List every red and yellow check (`PIPE-01`–`PIPE-04`, `PIPE-06`–`PIPE-09`, plus `PIPE-05` / `PROC-04` from their areas) with its affected deal count and a concrete sample deal.
3. Separate structural hygiene (missing amounts or close dates in `PIPE-03`, past-due dates in `PIPE-02`, missing loss reasons in `PIPE-04`) from behavioural drift (quiet deals in `PIPE-01`, serial pushing in `PIPE-08`, logging deals at signature in `PROC-04`).
4. Compare the hygiene score and red checks against the last baseline in `brain/domains/pipeline/state.md` to show what improved and what got worse.

## Limits

- A check marked `not_assessed` could not run (for example, missing history or no synced conversations); say so and never fill it in.
- Hygiene fixes do not create pipeline on their own; cleaning out dead deals lowers apparent `pipeline_value` while making `pipeline_coverage` honest.

## Sources

- [fact] Pipeline hygiene is scored out of 100 by `metrics { kind: "audit", area: "pipeline" }` using severity-weighted pass rates across pipeline checks (`PIPE-01`–`PIPE-04`, `PIPE-06`–`PIPE-09`); `PIPE-05` and `PROC-04` are audited under `renewals` and `process` (or a full audit).
- [opinion] Fix high-severity hygiene red checks (quiet deals and past-due close dates) before debating forecast numbers, otherwise leadership argues over phantom pipeline.
