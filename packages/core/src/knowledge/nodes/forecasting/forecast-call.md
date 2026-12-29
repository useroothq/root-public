---
id: forecasting/forecast-call
domain: forecasting
title: Calling the period forecast
question: What will close this period and how confident is the number?
metrics: [commit_evidenced, commit_worth_questioning, pipeline_coverage, remaining_target]
checks: [PIPE-02, PIPE-03, PIPE-09]
brain_files: [brain/TARGETS.md, brain/HOW-WE-SELL.md]
related: [forecasting/commit-evidence, forecasting/forecast-movement, pipeline/pipeline-coverage]
---

# Calling the period forecast

## Question

Answers what revenue is likely to close this month or quarter, how the model's probability band compares to the reps' Commit, and which deals decide the period.

## Method

1. Read `brain { action: "domain", domain: "forecasting" }` first so the forecast builds on the last call, open decisions and known call risks.
2. Pull `metrics { kind: "forecast", period }` (`month` or `quarter`). Always report the expected revenue alongside its p10 to p90 band and `basis` (priors versus this workspace's own history), never the expected number alone.
3. Compare `expected` with `evidence.expected` (which zeroes deals whose buyer-stated timing starts after the period) and name every deal driving the gap between them.
4. Put the reps' Commit (split via `commit_split`) next to the model band and the period's `remaining_target` from `brain/TARGETS.md` (`metrics { kind: "coverage", period }`).
5. Report `missing_amount_count` and `left_out` counts plainly; never treat missing amounts as zero.

## Limits

- With fewer than five deals closing in the period, list the deals individually instead of reporting category roll-ups.
- When no CRM is connected and rows are implied accounts from conversations (`rows_are` is accounts, not CRM deals), none of them is Commit; state that plainly.
- Never change a deal's forecast category, stage or close date in the CRM; show where the evidence disagrees and let the rep or manager update the CRM.

## Sources

- [fact] `metrics { kind: "forecast" }` computes expected revenue, the p10 to p90 band, `evidence.expected`, `basis` and `commit_split` in code.
- [fact] Period targets live in `brain/TARGETS.md` and team Commit rules live in `brain/HOW-WE-SELL.md`.
- [opinion] Presenting the model's p10 to p90 band beside evidenced Commit exposes optimism bias earlier than rolling up rep categories alone.
