---
id: crm-data/crm-as-system-of-record
domain: crm-data
title: CRM vs context graph boundary
question: Where is the boundary between the CRM and Root's context graph?
metrics: [touches, stage_moves]
checks: [ACT-01, DQ-02, PROC-04]
brain_files: [brain/BRAIN.md, brain/HOW-WE-SELL.md]
related: [crm-data/activity-capture, crm-data/crm-data-quality]
---

# CRM vs context graph boundary

## Question

Answers which facts belong exclusively in the CRM as the system of record versus what Root observes, derives and holds in the context graph and GTM Brain.

## Method

1. Hold the line: deals are born in the CRM and their stage or close-date changes happen in the CRM; Root mirrors them and tracks buyer evidence beside them.
2. Use Root's context graph for first-party customer history (calls, emails, meetings, extracted claims, commitments, risks, buying committees) and the GTM Brain for team strategy, definitions and confirmed decisions.
3. Whenever `brief`'s WHERE THE CRM DIFFERS shows a contradiction between the CRM and a buyer conversation, report both plainly (what the CRM says and what the buyer said, with date and source) so the rep updates the CRM.
4. Watch `PROC-04` (deals opened within a day of closing) and `ACT-01` (open deals with no linked activity): both signal that reps are bypassing the CRM until signature.

## Limits

- Root never creates, edits or deletes deals directly, and never pushes CRM-sourced activities back to the CRM.
- When no CRM is connected, Root can read an agent-provided CRM snapshot for audits, coverage, win/loss and forecasts, but the team's live CRM remains the system of record.

## Sources

- [fact] Root's architecture keeps deal creation and manual stage changes in the CRM while mirroring deals, dated property history and buyer evidence into the context graph.
- [opinion] Keeping a strict boundary prevents two competing systems of record from drifting apart and destroying trust in RevOps numbers.
