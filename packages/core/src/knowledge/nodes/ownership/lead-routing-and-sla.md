---
id: ownership/lead-routing-and-sla
domain: ownership
title: Lead routing and response SLA
question: Are inbound leads routed fast with clear response SLAs and no dropped inquiries?
metrics: [touches, new_accounts, tasks_created]
checks: [DQ-01, DQ-05, ACT-01]
brain_files: [brain/HOW-WE-SELL.md]
related: [ownership/account-ownership, ownership/handoff-discipline, crm-data/activity-capture]
---

# Lead routing and response SLA

## Question

Answers whether newly created accounts and inbound inquiries get assigned to an owner quickly, receive a first touch inside SLA, and avoid sitting untouched in a queue.

## Method

1. Check `DQ-01` (unowned open deals), `DQ-05` (unowned companies) and `ACT-01` (open deals with zero linked calls, emails or meetings) via `metrics { kind: "audit" }`.
2. Read `touches`, `new_accounts` and `tasks_created` via `metrics { kind: "metric" }` to compare inbound volume against actual rep follow-up.
3. Ask the team (via the GTM audit interview or `brain/HOW-WE-SELL.md`) what their response SLA is and how leads route by segment, territory or round-robin.
4. Keep confirmed routing rules and SLAs in `brain/domains/ownership/decisions.md` so exceptions are spotted immediately.

## Limits

- Without email and calendar connected to Root, first-touch speed rests on CRM activity logs only.
- A queue kept unassigned on purpose (such as a nurture bucket) is a question first, not automatically a routing failure.

## Sources

- [fact] Audit checks `DQ-01`, `DQ-05` and `ACT-01` surface unowned deals, unowned companies and open deals with zero linked activity.
- [benchmark] Fast inbound response (measured in minutes rather than days) consistently converts at materially higher rates than delayed follow-up across B2B motions.
- [opinion] Routing rules fail most often at the edges: duplicate domains (`DQ-03`), existing customer contacts submitting a form, and rep PTO handoffs.
