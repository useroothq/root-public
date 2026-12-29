---
id: operating-model/revops-cadence
domain: operating-model
title: RevOps operating cadence
question: What weekly, monthly and quarterly RevOps rhythms keep the team aligned?
metrics: [pipeline_coverage, forecast_changes, stage_moves]
checks: [PIPE-01, PIPE-08]
brain_files: [brain/BRAIN.md, brain/HOW-WE-SELL.md]
related: [operating-model/gtm-audit-and-roadmap, operating-model/decision-memory-loop, pipeline/pipeline-hygiene]
---

# RevOps operating cadence

## Question

Answers which recurring reviews (daily quiet-deal check, Monday CRM cleanup, weekly pipeline review and forecast call, quarterly win/loss, ICP review and capacity refresh) keep the revenue system compounding.

## Method

1. Anchor each cadence to one Root skill and one domain memory folder so every run compares against the previous baseline:
   - Weekly: CRM cleanup (`crm-data`), pipeline review (`pipeline`), forecast call (`forecasting`).
   - Monthly: coverage and capacity check (`pipeline` and `capacity`), complaints check (`win-loss` and `lifecycle`).
   - Quarterly: full GTM audit (`operating-model`), win/loss review (`win-loss`), ICP review (`icp`), and target/capacity refresh (`brain/TARGETS.md` and `brain/CAPACITY.md`).
2. Save each finished run via `brain { action: "report" }` and update the domain's `state.md` so progress shows as movement ("3 improved, 1 got worse since last review").
3. Confirm the team's actual meeting calendar and owners in `brain/domains/operating-model/decisions.md`.

## Limits

- Running every cadence before basic CRM hygiene (`crm-data/crm-data-quality`) is clean creates alert fatigue; sequence the rollout from the GTM audit roadmap.

## Sources

- [fact] Every Root system skill maps to one of the ten RevOps domains in `packages/core/src/revopsDomains.mjs` and keeps dated reports in `brain/reports/`.
- [opinion] A lightweight, evidence-backed weekly rhythm beats sporadic quarterly cleanups because drift gets caught while deals are still salvageable.
