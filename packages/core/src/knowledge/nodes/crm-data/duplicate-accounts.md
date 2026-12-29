---
id: crm-data/duplicate-accounts
domain: crm-data
title: Duplicate accounts
question: Which company records are duplicates splitting deal and activity history?
metrics: [new_accounts]
checks: [DQ-03, DQ-04]
brain_files: [brain/HOW-WE-SELL.md]
related: [crm-data/crm-data-quality, crm-data/evidence-backed-cleanup]
---

# Duplicate accounts

## Question

Answers which CRM company records share the same domain or represent the same account, splitting calls, emails and deals across multiple records.

## Method

1. Run `metrics { kind: "audit", area: "data_hygiene" }` and read `DQ-03` (more than one company on the same domain) and `DQ-04` (companies missing a domain, which hides duplicates).
2. Group suspected duplicates by domain first, listing each candidate's open deals, owner and latest activity so a human can choose the surviving record safely.
3. Never auto-merge companies on name alone: two companies with similar names on different domains may be unrelated entities or distinct subsidiaries.
4. Confirm merge decisions with an admin in the CRM, and log recurring duplicate sources (such as form fills or enrichment imports) in `brain/domains/crm-data/hearing.md`.

## Limits

- Companies missing a domain (`DQ-04`) will not appear in `DQ-03` until their domain is populated.
- Root never deletes or merges CRM records directly; it surfaces the exact duplicate candidates for the team to merge in their CRM.

## Sources

- [fact] Audit check `DQ-03` detects multiple company records sharing the same domain, and `DQ-04` flags companies missing a name or domain.
- [opinion] Duplicate company records silently break multi-threading, engagement trends and account-level forecasting by scattering interactions across records.
