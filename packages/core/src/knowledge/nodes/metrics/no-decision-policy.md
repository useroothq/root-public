---
id: metrics/no-decision-policy
domain: metrics
title: No-decision win rate policy
question: Should deals that closed with no decision count against our win rate?
metrics: [win_rate, win_rate_decided, required_pipeline]
checks: [PIPE-04]
brain_files: [brain/METRICS.md]
related: [metrics/shared-definitions, pipeline/pipeline-coverage, win-loss/primary-loss-reasons]
---

# No-decision win rate policy

## Question

Answers how `no_decision_counts_as_loss` in `brain/METRICS.md` changes headline `win_rate` and `required_pipeline`, and when to read `win_rate_decided` beside it.

## Method

1. Check the workspace's active setting via `metrics { kind: "definitions" }` (`settings.no_decision_counts_as_loss`, default `true`).
2. Explain the two named win rates plainly:
   - `win_rate` (headline): follows the workspace setting (by default won divided by won + lost + no decision).
   - `win_rate_decided`: always won divided by won + lost, used for comparing segments and training models regardless of the setting.
3. When `no_decision_counts_as_loss` is `false`, always state the caveat on coverage: leaving out no-decision deals makes `win_rate` higher and `required_pipeline` lower than counting them would.
4. Check `PIPE-04` (lost deals with no lost reason) so silent no-decision deals are not mislabelled as missing data.

## Limits

- Changing `no_decision_counts_as_loss` shifts historical comparisons immediately across every report; note the date of the policy switch in `brain/domains/metrics/decisions.md`.

## Sources

- [fact] `win_rate` and `win_rate_decided` are both registered in Root's metrics registry and controlled by `no_decision_counts_as_loss` in `brain/METRICS.md`.
- [opinion] Counting no-decision deals against headline win rate keeps pipeline coverage honest because a stalled deal consumes rep time and still fails to produce revenue.
