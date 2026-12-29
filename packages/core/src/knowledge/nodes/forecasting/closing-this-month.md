---
id: forecasting/closing-this-month
domain: forecasting
title: Closing this month
question: Which deals are genuinely likely to close this month regardless of CRM close dates?
metrics: [likely_this_month, waiting_on, close_date_moves]
checks: [PIPE-02, PIPE-08, PIPE-09]
brain_files: [brain/HOW-WE-SELL.md]
related: [forecasting/commit-evidence, pipeline/deal-slippage, pipeline/quiet-deals]
---

# Closing this month

## Question

Answers which open deals can actually close before month end based on what each deal is waiting on in buyer conversations, rather than filtering on the CRM close date.

## Method

1. Call `find { kind: "outlook" }` and read its `this_month` section (`likely_this_month` and `waiting_on`). Never rebuild "closing this month" by filtering deals on `closing_within_days`.
2. Present `likely` deals first, each with its `waiting_on` step and source ref (opening the ref via `conversations` to quote the buyer when needed).
3. Present `possible` deals separately as possible, never mixed into `likely`.
4. Surface every `disagreement` between the evidence and the CRM close date (a likely deal dated next month, or a deal dated this month that is stalled or slipping) as a direct question for the owner.

## Limits

- A stalled or slipping deal never belongs under `likely`, even if its CRM close date is inside the current month.
- Without email or call transcripts connected, Root cannot read buyer `waiting_on` signals and must state that limitation.

## Sources

- [fact] `likely_this_month` and `waiting_on` are defined in Root's metrics registry and served by `find { kind: "outlook" }`.
- [fact] Audit checks `PIPE-02`, `PIPE-08` and `PIPE-09` detect past-due close dates, repeated pushes and CRM-vs-buyer timing disagreements.
- [opinion] A CRM close date is a rep's guess; the concrete open step the buyer is waiting on is a far better predictor of month-end closes.
