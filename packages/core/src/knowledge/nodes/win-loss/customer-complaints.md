---
id: win-loss/customer-complaints
domain: win-loss
title: Customer complaints
question: What do existing customers complain about most?
metrics: [complaint_accounts, customer_retention]
checks: []
brain_files: [brain/VALUE-PROP.md]
related: [win-loss/buyer-objections, win-loss/primary-loss-reasons]
---

# Customer complaints

## Question

Answers what existing customers find slow, broken, missing or frustrating, ranked by distinct affected customers rather than loudest ticket volume.

## Method

1. Call `metrics { kind: "complaints", since }` (default `quarter`; supports `month`, `year`, `Nd` or a date). Never count complaints by reading transcripts first.
2. Lead with each complaint theme's distinct customer count (`complaint_accounts`) next to the prior window so rising friction stands out.
3. Open transcripts only to quote representative customer words with their source and date.
4. Never add complaint theme counts together: one customer raising three themes counts once in each theme.

## Limits

- Our own team's words never count as a customer complaint; only existing customers (won deal, customer stage or lifecycle) are included.
- Prospect pushback before buying belongs in `win-loss/buyer-objections`, not customer complaints.

## Sources

- [fact] `complaint_accounts` is defined in Root's metrics registry and served by `metrics { kind: "complaints" }` using distinct customer accounts per theme.
- [opinion] Ranking customer friction by distinct accounts prevents one vocal account from hijacking product and CS priorities.
