---
id: operating-model/gtm-audit-and-roadmap
domain: operating-model
title: GTM audit and fix-first roadmap
question: What is broken in our revenue system and what should we fix first?
metrics: [pipeline_value, quiet_deals, win_rate]
checks: [DQ-01, PIPE-01, PIPE-02, ICP-01]
brain_files: [brain/BRAIN.md]
related: [operating-model/revops-cadence, operating-model/decision-memory-loop, crm-data/crm-data-quality]
---

# GTM audit and fix-first roadmap

## Question

Answers how healthy every area of the revenue system is (red, yellow or green), what moved since the last audit, and the exact fix-first order leadership should execute.

## Method

1. Read `brain { action: "domain", domain: "operating-model" }` first so the audit builds on prior baselines and confirmed roadmap priorities.
2. Run `metrics { kind: "audit" }` for the full scorecard over the CRM and Context Graph, then ask only the returned `interview.questions` and submit the team's answers via `metrics { kind: "audit", answers }`.
3. Pull `metrics { kind: "roadmap" }` once the audit has run: present the ranked fix-first roadmap in Root's exact order, with each fix's owner, effort and test of done. Never reorder or invent fixes.
4. Keep the finished readout as a report and propose the updated baseline into `brain/domains/operating-model/state.md`.

## Limits

- Checks marked `not_assessed` could not run; never call a not-assessed area green or fill in a guess.
- Three traps are always questions first, never automatic findings: a real large deal, a queue kept apart on purpose, and a pipeline excluded on purpose.

## Sources

- [fact] `metrics { kind: "audit" }` and `metrics { kind: "roadmap" }` compute the red/yellow/green scorecard and ranked fix-first roadmap in code.
- [opinion] Fixing trusted data first (`DQ-01`, `PIPE-02`), then pipeline discipline (`PIPE-01`), then forecasting and ICP (`ICP-01`) prevents teams from optimizing on broken numbers.
