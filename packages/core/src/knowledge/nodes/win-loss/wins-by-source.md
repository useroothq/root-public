---
id: win-loss/wins-by-source
domain: win-loss
title: Wins by source
question: Where do our best customers actually come from?
metrics: [wins_by_source, avg_deal_size, won_revenue_share]
checks: []
brain_files: [brain/icp/core.md]
related: [win-loss/primary-loss-reasons, pipeline/pipeline-creation]
---

# Wins by source

## Question

Answers which acquisition sources produce closed-won customers (founder network, named partners, referrals, free trial, inbound, outbound, events) with the quote and deal behind each win.

## Method

1. Call `metrics { kind: "win_loss", section: "wins_by_source", months: 36 }` (or the asked window) so the full `wins_by_source` breakdown comes back without truncation.
2. Report `wins_by_source` line by line with every source's count and deals so the rows add up to total wins.
3. Pair source counts with `avg_deal_size` and `won_revenue_share` to distinguish high-volume small wins from the sources driving real revenue.
4. Quote the buyer or CRM evidence behind each attributed source, and report "no source on record" plainly instead of guessing.

## Limits

- Multi-touch journeys are reduced to one primary source per win so counts sum to total wins; note when a deal had both a referral and a trial.
- A large "no source on record" bucket is a CRM capture gap to fix in `crm-data`, not evidence that inbound or outbound failed.

## Sources

- [fact] `wins_by_source`, `avg_deal_size` and `won_revenue_share` are defined in Root's metrics registry and served through `metrics { kind: "win_loss", section: "wins_by_source" }`.
- [opinion] Early and mid-stage teams frequently underestimate founder networks, referrals and partners when they only read last-touch marketing attribution fields.
