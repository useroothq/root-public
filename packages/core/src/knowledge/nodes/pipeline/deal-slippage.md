---
id: pipeline/deal-slippage
domain: pipeline
title: Deal slippage
question: Which deals are slipping and which close dates cannot be trusted?
metrics: [close_date_moves, likely_this_month, waiting_on]
checks: [PIPE-02, PIPE-08, PIPE-09]
brain_files: [brain/HOW-WE-SELL.md]
related: [pipeline/pipeline-coverage, pipeline/quiet-deals, pipeline/pipeline-hygiene]
---

# Deal slippage

## Question

Answers which open deals have pushed their close dates repeatedly, where the CRM close date disagrees with what the buyer actually said, and which deals are genuinely likely to close this month.

## Method

1. Pull `find { kind: "outlook" }` to read `likely_this_month`, `waiting_on`, and explicit disagreements between the CRM close date and buyer evidence.
2. Pull `metrics { kind: "crm_coverage" }` and `metrics { kind: "audit", area: "pipeline" }` for `PIPE-02` (past-due close dates), `PIPE-08` (close date moved twice or more), and `PIPE-09` (buyer timing disagrees with CRM).
3. For every slipped deal you highlight, inspect `brief` and the last conversation so you cite the buyer's words, who set the original date, and what the deal is waiting on.
4. Keep stalled or slipping deals out of the likely-to-close group even if the CRM close date is still inside the month.

## Limits

- Multiple close-date edits on the same calendar day count as one move in `close_date_moves`, so typo fixes do not inflate slippage.
- Without connected calls or emails, slippage rests on CRM date history only; state that clearly.
- A close date pushed once because of a documented buyer milestone (like a board date) is different from silent serial pushing.

## Sources

- [fact] Close date moves (`close_date_moves`) and `likely_this_month` / `waiting_on` are defined in Root's metrics registry; twice or more is slipped (`PIPE-08`).
- [fact] Audit checks `PIPE-02`, `PIPE-08` and `PIPE-09` measure past-due dates, repeated pushes and CRM-vs-buyer timing disagreements.
- [opinion] Evidence from the latest buyer conversation always outranks a CRM close date when judging whether a deal will close on time.
