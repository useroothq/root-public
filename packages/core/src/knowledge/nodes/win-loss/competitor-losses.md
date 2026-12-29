---
id: win-loss/competitor-losses
domain: win-loss
title: Competitor losses
question: Who are we really losing to versus who is only mentioned?
metrics: [losses_by_competitor, primary_loss_reasons]
checks: []
brain_files: [brain/HOW-WE-SELL.md]
related: [win-loss/primary-loss-reasons, win-loss/buyer-objections]
---

# Competitor losses

## Question

Answers which named competitors are actually taking deals away versus which competitors merely come up in discovery calls.

## Method

1. Call `metrics { kind: "win_loss", months: 36 }` when no period is specified (or the requested window), and read `primary_reasons.split` alongside `competitors.losses_by_competitor`.
2. Show every competitor by name with three numbers side by side: deals where that competitor was the main loss reason, deals lost where it was only mentioned, and deals won where it was mentioned.
3. Keep non-competitor reasons (no decision, budget, timing, status quo, security, champion left) on their own lines so the team sees whether competitors or status quo is the real enemy.
4. Where a competitor row carries a `brain_note` or new loss quotes, propose an update to its file in `brain/competitors/` via `brain { action: "propose" }`.

## Limits

- A competitor mentioned on a lost deal is not automatically the reason the deal was lost; distinguish mentions from primary loss reasons.
- Small loss counts against a single competitor should be read as individual deal stories, not a market shift.

## Sources

- [fact] `losses_by_competitor` is computed in `GET /v2/report/win_loss` and pairs primary competitor losses with mentions on won and lost deals.
- [opinion] The competitor reps mention most often is frequently not the one costing the most revenue; no decision and status quo often outrank every named rival.
