---
id: icp/account-scoring
domain: icp
title: Account scoring and tiering
question: Which accounts fit our ICP and which tier should the team work first?
metrics: [new_accounts, signals_raised]
checks: [ICP-05, ICP-06]
brain_files: [brain/icp/core.md]
related: [icp/icp-definition, icp/buying-signals, crm-data/crm-data-quality]
---

# Account scoring and tiering

## Question

Answers how accounts rank against the workspace's ICP (0 to 100 fit score and Tier 1, 2, 3 or Not a fit), what is still unknown on each account, and which accounts lack a score.

## Method

1. Read `brain/icp/core.md` and `brain { action: "list", folder: "icp" }` so tier explanations use the team's own criteria and segment names.
2. Check `ICP-05` (companies with an open deal and no ICP score) and `ICP-06` (open deals outside the ICP) via `metrics { kind: "audit", area: "icp" }`.
3. Use `score` and `find { kind: "accounts" }` to read Root's canonical ICP fit score and tier on every record. Never invent a parallel fit score or custom tiering rubric.
4. Pair every score with a one-line evidence reason from the record or calls ("Series B, 140 people, RevOps lead on two calls") and explicitly list what is unknown.

## Limits

- Unknown data is never zero: when firmographic or pain data is missing, say it is unknown instead of guessing a low score.
- If the team disagrees with how accounts are scoring, update `brain/icp/core.md` rather than overriding individual scores by hand.

## Sources

- [fact] Root's scoring model computes ICP fit (0 to 100) and tiers from `brain/icp/core.md` and retrains on closed deals; `ICP-05` flags open-deal accounts missing a score.
- [opinion] Sharing one canonical score on the account record keeps sales, marketing and every AI agent working the same priority order.
