---
id: crm-data/activity-capture
domain: crm-data
title: Activity capture and CRM coverage
question: What buyer conversations, commitments and risks never made it into the CRM?
metrics: [touches, tasks_created, signals_raised]
checks: [ACT-01]
brain_files: [brain/HOW-WE-SELL.md]
related: [crm-data/crm-as-system-of-record, crm-data/evidence-backed-cleanup, pipeline/quiet-deals]
---

# Activity capture and CRM coverage

## Question

Answers how much real buyer interaction is missing from the CRM: unlogged calls and emails, deals with zero linked activity, open commitments, unanswered buyer questions and unlogged risks.

## Method

1. Call `metrics { kind: "crm_coverage", since_days }` (default 30) and `metrics { kind: "audit", area: "activity" }` (`ACT-01`: open deals with no email, call or meeting linked).
2. Report each gap bucket separately (conversations never logged, open commitments, unanswered buyer questions, risks no field holds, expansion asks with no deal). Never add overlapping leakage buckets together.
3. Pair `touches` (recorded two-way calls, meetings, emails and messages) with `tasks_created` and `signals_raised` via `metrics { kind: "metric" }` to see whether capture is improving week over week.
4. Identify whether unlogged activity is a missing integration (email or note-taker not connected in Root) versus deals not associated to contacts in the CRM.

## Limits

- Opens, post engagement, enrichment runs and campaign enrolments are signals, not `touches`.
- Without email and a note-taker connected to Root, `crm_coverage` cannot detect conversations that happened outside the CRM; state that plainly.

## Sources

- [fact] `metrics { kind: "crm_coverage" }` and `ACT-01` measure unlogged conversations, open deals with no linked activity, open commitments and unlogged buyer risks.
- [fact] `touches`, `tasks_created` and `signals_raised` are defined once in Root's metrics registry and served through `GET /v2/report/metric`.
- [opinion] Unlogged calls and emails are the main reason managers and reps disagree on deal health during weekly reviews.
