---
id: lifecycle/sales-to-cs-handoff
domain: lifecycle
title: Sales to CS handoff
question: What promises and buyer goals from the sales cycle must carry into onboarding?
metrics: [tasks_created, touches]
checks: [ACT-01]
brain_files: [brain/HOW-WE-SELL.md]
related: [lifecycle/customer-health, crm-data/activity-capture]
---

# Sales to CS handoff

## Question

Answers what the buyer actually bought to achieve, which commitments the sales team made before signature, and who the key stakeholders are so onboarding starts without forcing the customer to repeat themselves.

## Method

1. For every newly won customer, read `brief { focus: "<account id>", intent: "full_record" }` to pull the buyer's stated goals, pains, buying committee, and every open `our_commitment` (`tasks_created`) made during the sales cycle.
2. Check `ACT-01` and `touches`: if a won deal had zero linked calls or emails in the CRM, pull the conversations from Root's context graph by account and attendees before kickoff.
3. Hand off a concise brief to CS covering: why they bought (buyer quotes), open commitments with due dates, key risks or constraints raised during procurement, and who owns success on both sides.
4. Log recurring handoff misses (such as unfulfilled sales promises) in `brain/domains/lifecycle/hearing.md` so the team tightens `brain/HOW-WE-SELL.md`.

## Limits

- Commitments made verbally in unrecorded calls or side channels cannot be extracted automatically; confirm the handoff checklist with the AE.
- Root does not replace a CS onboarding project tracker; it preserves the customer's context and commitments from sales into CS.

## Sources

- [fact] `tasks_created` and `brief` preserve extracted commitments (`our_commitment`), buyer goals and stakeholder maps across the sales-to-CS transition.
- [opinion] Most early churn starts during a broken sales-to-CS handoff where onboarding misses the exact outcome the buyer signed up to achieve.
