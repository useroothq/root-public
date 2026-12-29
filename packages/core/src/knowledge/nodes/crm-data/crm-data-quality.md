---
id: crm-data/crm-data-quality
domain: crm-data
title: CRM data quality
question: Can we trust the core fields, owners and company links in our CRM?
metrics: [new_accounts, pipeline_value]
checks: [DQ-01, DQ-02, DQ-04, DQ-05, PIPE-03]
brain_files: [brain/HOW-WE-SELL.md]
related: [crm-data/duplicate-accounts, crm-data/evidence-backed-cleanup, pipeline/pipeline-hygiene]
---

# CRM data quality

## Question

Answers whether accounts and open deals carry the baseline fields required for reporting, routing and forecasting: owners, company links, names, domains, amounts and close dates.

## Method

1. Run `metrics { kind: "audit", area: "data_hygiene" }` and lead with every red and yellow check (`DQ-01` open deals with no owner, `DQ-02` open deals not linked to a company, `DQ-04` companies with no name or domain, `DQ-05` companies with no owner), plus `PIPE-03` for missing deal amounts or close dates.
2. Report the affected record count and concrete sample records from Root; never recount by hand.
3. Fix structural gaps in priority order: unowned open deals (`DQ-01`) and unlinked deals (`DQ-02`) first because they break account roll-ups, routing and forecasts immediately.
4. Compare counts against the previous baseline in `brain/domains/crm-data/state.md` to show whether hygiene is improving or drifting.

## Limits

- Checks marked `not_assessed` could not run (for example, missing synced fields); say so plainly and never guess a pass rate.
- `new_accounts` spikes on the day a backfill or bulk import ran; separate import bursts from organic creation.

## Sources

- [fact] Audit checks `DQ-01`, `DQ-02`, `DQ-04`, `DQ-05` and `PIPE-03` measure missing owners, missing company links, blank names/domains and missing deal amounts or close dates in `metrics { kind: "audit", area: "data_hygiene" }`.
- [opinion] Fixing unowned and unlinked open deals before debating forecast or territory reports prevents downstream numbers from silently dropping revenue.
