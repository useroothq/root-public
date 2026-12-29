---
id: operating-model/decision-memory-loop
domain: operating-model
title: Decision memory and check-back loop
question: How does Root remember what we decided and check whether it worked?
metrics: [pipeline_coverage, win_rate]
checks: []
brain_files: [brain/BRAIN.md]
related: [operating-model/gtm-audit-and-roadmap, operating-model/revops-cadence]
---

# Decision memory and check-back loop

## Question

Answers how confirmed RevOps decisions are stored per domain, surfaced automatically on the next review, and verified at their check-back date so the system learns over time.

## Method

1. Before running any domain review, call `brain { action: "domain", domain }` to load the domain's three standard files (`state.md`, `decisions.md`, `hearing.md`) and its method nodes in one read.
2. Record only decisions a person explicitly confirmed in `brain/domains/<id>/decisions.md` with five columns: Date, Decision, Confirmed by, Why, and Check back.
3. On the next review after a decision's check-back date, compare the new `state.md` metrics against the prior baseline and state plainly whether the decision improved the metric, had no effect, or made it worse.
4. Keep unwritten questions that no method node covers transparent: state plainly that the topic is not covered by Root's method yet rather than disguising general advice as company method.

## Limits

- Unconfirmed suggestions from chat or agent drafts never go into `decisions.md` until a human confirms them.

## Sources

- [fact] Every one of Root's ten RevOps domains has `state.md`, `decisions.md` and `hearing.md` under `brain/domains/<id>/`, read in one call via `GET /v2/gtm-brain/domain/:id`.
- [opinion] Closing the check-back loop turns RevOps from repeating the same weekly analysis into a compounding institutional memory.
