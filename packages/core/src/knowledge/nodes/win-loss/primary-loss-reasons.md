---
id: win-loss/primary-loss-reasons
domain: win-loss
title: Primary loss reasons
question: Why are we really losing deals?
metrics: [primary_loss_reasons, win_rate, win_rate_decided, deals_closed]
checks: [PIPE-04]
brain_files: [brain/METRICS.md]
related: [win-loss/competitor-losses, win-loss/buyer-objections, pipeline/quiet-deals]
---

# Primary loss reasons

## Question

Answers why closed deals did not convert based on what buyers said near the close, rather than trusting the rep's CRM dropdown picked on the way out.

## Method

1. Call `metrics { kind: "win_loss", months }` (default 6; pass `months: 36` when no period is named so older losses count, and state the window).
2. Lead with `primary_reasons.reasons` and `primary_reasons.split`: one mutually exclusive main reason per lost deal so the counts add up to the lost total. Never fold no decision, budget, timing and status quo into "no competitor".
3. Report each deal's `evidence` level plainly:
   - `stated`: buyer said it directly near the close.
   - `inferred`: judged from buyer hints across the deal ("likely <reason>, from what they said", with the quote).
   - `silence`: went quiet before close (no decision).
   - `background`: weaker earlier mention only.
4. Show whether the CRM's stated reason agrees or contradicts (`crm_agrees`), and check `PIPE-04` for lost deals with no CRM reason at all.
5. Keep `taxonomy.causes` as overlapping background only, never as the headline total.

## Limits

- Under 20 closed deals, `metrics { kind: "win_loss" }` cannot carry a full pattern report; list the deals one by one instead of inventing themes.
- `taxonomy.no_evidence` counts deals with no conversation or fact on record; report that count plainly and never spread them across causes.
- Without connected calls or emails, every CRM dropdown reason stays a hunch.

## Sources

- [fact] `primary_loss_reasons` assigns one main reason per non-won deal from buyer evidence in `GET /v2/report/win_loss`, with `crm_agrees` beside it.
- [fact] Audit check `PIPE-04` flags lost deals in the last 12 months that have no lost reason recorded in the CRM.
- [opinion] CRM closed-lost dropdowns systematically over-report price and under-report no decision; buyer quotes near the close are the reliable source.
