---
id: icp/buying-signals
domain: icp
title: Buying signals and readiness
question: Which buying signals and triggers tell us an ICP account is ready now?
metrics: [signals_raised, new_accounts, wins_by_source]
checks: [ICP-05]
brain_files: [brain/MARKET.md, brain/icp/core.md]
related: [icp/account-scoring, win-loss/wins-by-source]
---

# Buying signals and readiness

## Question

Answers which external and conversational triggers (leadership changes, hiring, tech-stack shifts, funding, pain stated on calls) indicate an ICP account is entering a buying window.

## Method

1. Read `brain/MARKET.md` and `brain { action: "list", folder: "signals" }` to see the signals the team already tracks.
2. Check `signals_raised` via `metrics { kind: "metric" }` and search recent conversations (`search`) to see which triggers actually precede qualified pipeline and wins (`wins_by_source`).
3. Pair every signal with the account's ICP tier (`icp/account-scoring`): a strong trigger on a Not-a-fit account is still noise.
4. Propose newly observed buying triggers (with buyer quotes or won-deal counts) into `brain/signals/` via `brain { action: "propose" }`.

## Limits

- Signals (opens, post engagement, enrichment runs, job postings) are readiness indicators, not `touches` and not proof of active buyer intent on their own.
- Without connected calls and emails, signal validation rests on public triggers and CRM outcomes only.

## Sources

- [fact] `signals_raised` is defined in Root's metrics registry and team buying signals live in `brain/MARKET.md` and `brain/signals/`.
- [opinion] Combining ICP fit with timely buying signals outperforms pure firmographic targeting because fit says who could buy while signals say when.
