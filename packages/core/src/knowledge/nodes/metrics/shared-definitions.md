---
id: metrics/shared-definitions
domain: metrics
title: Shared metric definitions
question: Do we all mean the same thing when we say win rate, pipeline or quiet deals?
metrics: [win_rate, win_rate_decided, quiet_deals, pipeline_value]
checks: []
brain_files: [brain/METRICS.md]
related: [metrics/no-decision-policy, metrics/benchmarks-vs-own-history, pipeline/pipeline-coverage]
---

# Shared metric definitions

## Question

Answers how every headline revenue number is defined in this workspace so leadership, reps, reports and AI agents never argue over conflicting copies of the same metric.

## Method

1. Call `metrics { kind: "definitions" }` before explaining any number: it returns every registered metric with this workspace's `brain/METRICS.md` settings filled in.
2. Quote Root's exact wording for each definition and never compute a second copy of a metric in prose or ad-hoc SQL.
3. Keep workspace-wide choices (`no_decision_counts_as_loss`, `quiet_after_days`) in `brain/METRICS.md`; when the team wants to change a definition, propose an edit to `brain/METRICS.md` for an admin to accept so every report updates together.
4. Record the reason behind any definition change in `brain/domains/metrics/decisions.md` with its date and approver.

## Limits

- Nothing to count is always `null`, never `0` (zero closed deals is not a 0% win rate).
- Model internals (such as smoothed stage priors in the forecast) are internal statistics, not reported metrics.

## Sources

- [fact] Root's semantic layer (`GET /v2/metrics/definitions`) serves one canonical definition per number, governed by `brain/METRICS.md` and enforced by `check-metric-defs.mjs`.
- [opinion] Locking shared definitions before reviewing numbers eliminates most executive meeting debates over whose spreadsheet is right.
