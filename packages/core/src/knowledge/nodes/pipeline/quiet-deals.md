---
id: pipeline/quiet-deals
domain: pipeline
title: Quiet deals
question: Which open deals have gone dark and need intervention or cleanup?
metrics: [quiet_deals]
checks: [PIPE-01, PIPE-07]
brain_files: [brain/METRICS.md]
related: [pipeline/deal-slippage, pipeline/pipeline-hygiene, pipeline/pipeline-coverage]
---

# Quiet deals

## Question

Answers which open deals have had no buyer or rep activity beyond the team's quiet threshold, whether silence is concentrated on one owner, and which deals should be re-engaged or closed out.

## Method

1. Read `quiet_deals` via `metrics { kind: "crm_coverage" }` and `metrics { kind: "audit", area: "pipeline" }` (`PIPE-01` and `PIPE-07`).
2. Check the team's `quiet_after_days` setting in `brain/METRICS.md` (core registry default: **21 days**) so every answer uses the workspace's own threshold.
3. For each quiet deal worth working, open `brief` and the last conversation to see what happened before silence started (an unanswered question, a missing next step, a champion change, or a competitor).
4. Check `PIPE-07` before blaming the whole team: when one owner holds most of the quiet deals, treat it as a coaching or capacity issue rather than a market-wide slowdown.

## Limits

- If email or a note-taker is not connected to Root, activity only reflects CRM logs, so deals worked outside the CRM may look quiet; state that caveat.
- Enterprise deals with long legal or procurement queues can legitimately sit quiet longer than the 21-day default; if so, propose raising `quiet_after_days` in `brain/METRICS.md` rather than overriding the rule ad hoc.
- Root never closes or edits deals in the CRM; recommend the cleanup or next step for the rep to execute.

## Sources

- [fact] `quiet_deals` uses the single `quiet_after_days` setting in `brain/METRICS.md`, enforced across reports, the audit (`PIPE-01`, `PIPE-07`) and deal lists.
- [opinion] Leaving dark deals open in late stages inflates pipeline coverage and hides real creation gaps until too late in the quarter.
