---
id: ownership/handoff-discipline
domain: ownership
title: Handoff discipline
question: Where are commitments and context dropping between marketing, SDR, AE and CS?
metrics: [tasks_created, touches, stage_moves]
checks: [ACT-01, DQ-02]
brain_files: [brain/HOW-WE-SELL.md]
related: [ownership/lead-routing-and-sla, lifecycle/sales-to-cs-handoff, crm-data/activity-capture]
---

# Handoff discipline

## Question

Answers whether buyer context, open commitments (`our_commitment`) and deal-to-company links survive transitions between SDR, AE and CS without forcing the buyer to start over.

## Method

1. Check `metrics { kind: "crm_coverage" }` for open commitments and unanswered buyer questions, plus `ACT-01` (open deals with no linked activity) and `DQ-02` (open deals not linked to a company).
2. Read `brief { focus: "<account id>", intent: "full_record" }` at every handoff boundary (SDR to AE qualification, AE to CS post-signature) to verify all open promises (`tasks_created`) have an owner and due date.
3. Track recurring handoff breakdowns in `brain/domains/ownership/hearing.md` (own-company evidence only) and lock confirmed handoff checklists in `brain/HOW-WE-SELL.md`.

## Limits

- Deals not linked to a company (`DQ-02`) break account-level context roll-ups across handoffs until linked in the CRM.
- Verbal promises made off-call cannot be detected automatically.

## Sources

- [fact] `metrics { kind: "crm_coverage" }`, `ACT-01` and `DQ-02` detect unlogged commitments, deals without linked activity and unlinked deals.
- [opinion] Explicit handoff briefs built from recorded buyer words prevent the most common drop-off points between qualification, closing and onboarding.
