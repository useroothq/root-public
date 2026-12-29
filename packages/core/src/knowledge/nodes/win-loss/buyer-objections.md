---
id: win-loss/buyer-objections
domain: win-loss
title: Buyer objections
question: What do buyers push back on most, and which answers actually move deals?
metrics: [signals_raised, primary_loss_reasons]
checks: []
brain_files: [brain/HOW-WE-SELL.md]
related: [win-loss/primary-loss-reasons, win-loss/competitor-losses]
---

# Buyer objections

## Question

Answers which objections prospects and customers raise most often across distinct accounts, which ones are rising, and which responses actually advance deals.

## Method

1. Count first with `sql` over `root_sql.facts` (`count(distinct account_id)` where `category = 'objection'` and `side = 'them'`, grouped by `theme_name` when present, else `label`). Never count by scanning transcripts.
2. Read the team's existing objection files (`brain { action: "list", folder: "objections" }`) so phrasings of the same underlying worry stay grouped under one theme.
3. Judge every proposed answer by what happened next in the deal:
   - Proven: after the answer, the buyer agreed to a next step, the objection did not return, or the deal advanced.
   - Hunch: it sounded good on the call, or a rep believes it works, without deal progression evidence.
4. Propose new themes, buyer quotes, or proven answers into `brain/objections/` via `brain { action: "propose" }`, and use `brain { action: "tidy", folder: "objections" }` to merge near-duplicates.

## Limits

- Count distinct accounts, never raw mentions: one buyer repeating a concern five times is one account, not five objections.
- Only prospects and customers count as buyer objections; exclude internal, partner or advisor opinions.
- Without connected calls or emails, Root can only show what is already saved in `brain/objections/`.

## Sources

- [fact] Buyer objections are extracted as `category = 'objection'` facts in `root_sql.facts` and maintained as one file per theme under `brain/objections/`.
- [opinion] Rising or newly appearing objections signal a market shift or competitor pitch earlier than total all-time objection counts.
