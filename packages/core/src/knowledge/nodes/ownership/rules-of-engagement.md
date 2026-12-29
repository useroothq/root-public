---
id: ownership/rules-of-engagement
domain: ownership
title: Rules of engagement
question: How do we prevent ownership collisions between outbound, inbound, AEs and CS?
metrics: [touches, quiet_deals]
checks: [DQ-03, DQ-05]
brain_files: [brain/HOW-WE-SELL.md]
related: [ownership/account-ownership, ownership/handoff-discipline, crm-data/duplicate-accounts]
---

# Rules of engagement

## Question

Answers how a revenue team defines clear account ownership boundaries (hold periods, inactivity release, duplicate resolution, and AE vs CS expansion ownership) so reps never step on each other.

## Method

1. Read `brain/HOW-WE-SELL.md` and `brain { action: "domain", domain: "ownership" }` for the team's existing rules of engagement.
2. Check `DQ-03` (duplicate company domains) and `DQ-05` (unowned companies): duplicate company records are the top technical cause of two reps unknowingly working the same account.
3. Pair `quiet_deals` and `touches` to spot accounts held by an owner with zero recent activity that should be released under the team's hold-period policy.
4. Document every confirmed rule of engagement (hold window, inbound override, expansion ownership) in `brain/domains/ownership/decisions.md`.

## Limits

- Root never reassigns account ownership in the CRM automatically; it surfaces conflicts and quiet held accounts for managers to resolve.

## Sources

- [fact] Audit checks `DQ-03` and `DQ-05` identify duplicate company domains and unowned accounts that trigger ownership collisions.
- [opinion] Written, enforced rules of engagement eliminate internal territory disputes and keep buyers from receiving conflicting outreach.
