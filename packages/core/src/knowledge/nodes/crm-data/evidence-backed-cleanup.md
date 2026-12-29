---
id: crm-data/evidence-backed-cleanup
domain: crm-data
title: Evidence-backed CRM cleanup
question: How do we clean stale CRM fields without guessing or overwriting truth?
metrics: [close_date_moves, quiet_deals]
checks: [DQ-01, DQ-02, PIPE-02, PIPE-03, PIPE-09]
brain_files: [brain/HOW-WE-SELL.md]
related: [crm-data/crm-data-quality, crm-data/activity-capture, pipeline/deal-slippage]
---

# Evidence-backed CRM cleanup

## Question

Answers how to turn stale or missing CRM fields into a safe, reviewable cleanup list where every proposed value rests on a dated quote rather than a guess.

## Method

1. Start from structural checks (`metrics { kind: "audit", area: "data_hygiene" }` and `area: "pipeline"`) and `metrics { kind: "crm_coverage" }` so you only review deals that actually fail a check.
2. Follow the strict rule: no quote, no fix. For every proposed change, show the field, the current CRM value, the proposed new value, and the dated buyer or rep quote from `brief` and `conversations`.
3. When calls and emails do not prove the right value, flag the field as a question for the owner rather than inventing a placeholder value.
4. Do not duplicate contact-level enrichment (job titles, phones, LinkedIn, ICP score) that Root's scheduled CRM hygiene run already proposes.
5. Never write silently to the CRM: wait for human approval of each item, then write only through the user's own CRM connector if they have one.

## Limits

- Without connected calls or emails, structural checks still find broken records, but every item stays a question for the owner rather than a proposed value.
- A guessed value written into the CRM looks indistinguishable from a real one and corrupts downstream metrics.

## Sources

- [fact] The Keep the CRM clean skill enforces "no quote, no fix" and never writes silently to the CRM without per-item approval.
- [opinion] Weekly evidence-backed cleanup before Monday pipeline and forecast reviews keeps CRM hygiene high without forcing reps into manual admin marathons.
