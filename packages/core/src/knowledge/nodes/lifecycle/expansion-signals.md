---
id: lifecycle/expansion-signals
domain: lifecycle
title: Expansion signals
question: Which existing customers are asking for expansion with no open deal?
metrics: [signals_raised, pipeline_value]
checks: [PIPE-05]
brain_files: [brain/VALUE-PROP.md]
related: [lifecycle/customer-health, lifecycle/renewal-readiness, crm-data/activity-capture]
---

# Expansion signals

## Question

Answers which healthy customers have mentioned new teams, additional seats, new modules or cross-sell use cases in calls or emails without a corresponding expansion deal in the CRM.

## Method

1. Call `metrics { kind: "crm_coverage" }` and `metrics { kind: "customer_success" }` to surface expansion asks that have no open CRM deal attached.
2. Open `brief` and the source conversation for each expansion signal to quote the buyer's exact words, who asked, and which product capability (`brain/products/` and `brain/VALUE-PROP.md`) fits.
3. Verify the customer is healthy (`lifecycle/customer-health`) before pitching expansion: pitching an upsell to an account with an unresolved blocker backfires.
4. Track expansion separately from new-business pipeline (`PIPE-05`) so net retention and new-logo acquisition stay distinct.

## Limits

- An offhand curiosity question on a support call is not qualified expansion; quote the buyer's words so the AE or CSM can judge readiness.
- Root never creates an expansion deal in the CRM; the rep opens it in the CRM once qualified.

## Sources

- [fact] `metrics { kind: "crm_coverage" }` and `metrics { kind: "customer_success" }` detect expansion asks from buyer conversations that have no open CRM deal.
- [opinion] Unlogged expansion asks are some of the highest-win-rate revenue sitting untouched in existing customer conversations.
