---
id: forecasting/commit-evidence
domain: forecasting
title: Commit evidence
question: How much of our Commit is backed by buyer evidence versus worth questioning?
metrics: [commit_evidenced, commit_worth_questioning, commit_evidenced_share]
checks: [PIPE-08, PIPE-09]
brain_files: [brain/HOW-WE-SELL.md]
related: [forecasting/forecast-call, forecasting/closing-this-month, pipeline/deal-slippage]
---

# Commit evidence

## Question

Answers how much of the team's Commit total rests on verified buyer evidence across all four criteria versus how much is worth questioning on the forecast call.

## Method

1. Check `brain/HOW-WE-SELL.md` first for the team's own Commit definition; if they define Commit differently, follow their rule and say so.
2. Judge each Commit deal against four pieces of buyer evidence from `brief`, `conversations` and the forecast rows:
   - Signer named by name in a call, email or buying committee.
   - Dated next step agreed by both sides (not "follow up next week" or a stale CRM field).
   - Close date holds (`PIPE-08` not slipped twice or more, and `PIPE-09` buyer timing not later than the CRM close date).
   - Paper process started (legal, security review, procurement or order form in the buyer's words).
3. Pass the placed deal ids into `metrics { kind: "forecast", period, commit_evidenced, commit_questioned }` so Root computes `commit_evidenced`, `commit_worth_questioning` and `commit_evidenced_share` in code. Never add up commit totals by hand.
4. For every deal worth questioning, write one specific question for its owner aimed at the exact missing piece.

## Limits

- Without connected calls or emails, no deal can be marked evidenced Commit; every Commit deal goes under worth questioning and you state why.
- When close-date history or buyer timing is unavailable for a deal, mark that piece unknown rather than met.
- Deals in different currencies are returned separately in `by_currency` and must never be summed together.

## Sources

- [fact] `commit_evidenced`, `commit_worth_questioning` and `commit_evidenced_share` are computed once in Root's metrics registry (`commitSplit`) via `metrics { kind: "forecast" }`.
- [fact] Audit checks `PIPE-08` and `PIPE-09` flag deals whose close dates moved twice or more or disagree with buyer-stated timing.
- [opinion] Splitting Commit into evidenced and worth questioning turns the weekly forecast call from rep storytelling into concrete gap-closing questions.
