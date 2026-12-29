---
id: ownership/account-ownership
domain: ownership
title: Account and deal ownership
question: Does every active account and open deal have one clear owner?
metrics: [pipeline_value, new_accounts]
checks: [DQ-01, DQ-05]
brain_files: [brain/HOW-WE-SELL.md]
related: [ownership/rules-of-engagement, ownership/lead-routing-and-sla, capacity/territory-balance]
---

# Account and deal ownership

## Question

Answers whether every open deal and active company has a single accountable owner in the CRM, and surfaces orphaned records before they go dark.

## Method

1. Run `metrics { kind: "audit", area: "data_hygiene" }` and check `DQ-01` (open deals with no owner) and `DQ-05` (companies with no owner).
2. List unowned open deals first (ordered by amount and close date) because an unowned open deal has nobody accountable for the next step.
3. Check whether unowned records belong to a departed rep (`brain/CAPACITY.md` `departed` rows) or an automated CRM import that skipped owner assignment.
4. Record confirmed ownership assignment rules in `brain/domains/ownership/decisions.md` and `brain/HOW-WE-SELL.md`.

## Limits

- Root surfaces unowned records and recommends cleanup; an admin or ops owner assigns ownership in the CRM.
- On a closed workspace, a member key only sees their own book; auditing workspace-wide ownership requires an admin key.

## Sources

- [fact] Audit checks `DQ-01` and `DQ-05` detect open deals and companies with no owner in `metrics { kind: "audit", area: "data_hygiene" }`.
- [opinion] Single-threaded accountability on every open deal is the simplest guard against silent pipeline decay.
