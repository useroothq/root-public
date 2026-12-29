---
id: lifecycle/renewal-readiness
domain: lifecycle
title: Renewal pipeline and readiness
question: Are upcoming renewals tracked separately from new business and backed by evidence?
metrics: [customer_retention, close_date_moves]
checks: [PIPE-05, PIPE-02]
brain_files: [brain/HOW-WE-SELL.md]
related: [lifecycle/customer-health, lifecycle/expansion-signals, pipeline/deal-slippage]
---

# Renewal pipeline and readiness

## Question

Answers whether renewals and upsells are cleanly separated from the new-business pipeline, which renewals are coming up, and whether renewal dates are backed by buyer confirmation.

## Method

1. Run `metrics { kind: "audit", area: "renewals" }` to check `PIPE-05` (renewals or upsells sitting inside a new-business pipeline, which inflates new-business win rate and coverage).
2. Check upcoming renewals via `metrics { kind: "customer_success" }` and `find { kind: "deals" }`, flagging any renewal with a past-due close date (`PIPE-02`) or repeated pushes (`close_date_moves`).
3. Verify each upcoming renewal against recent buyer conversations (`brief` and `conversations`): confirm multi-threaded sponsor alignment, no unresolved blockers, and clear paperwork timing.
4. Keep renewal revenue separate from `brain/TARGETS.md` new-business targets so coverage and capacity stay honest.

## Limits

- If renewals are not tracked as CRM deals or subscriptions, Root can only surface renewal timing mentioned in calls and emails; state that gap.
- Root never moves a renewal deal between CRM pipelines; flag `PIPE-05` deals for the ops owner to move.

## Sources

- [fact] Audit check `PIPE-05` flags renewals or upsells sitting inside a new-business pipeline, and `PIPE-02` flags past-due close dates.
- [opinion] Mixing renewals into a new-business pipeline inflates reported win rates and masks new-logo acquisition gaps.
