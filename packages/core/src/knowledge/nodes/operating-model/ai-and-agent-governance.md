---
id: operating-model/ai-and-agent-governance
domain: operating-model
title: AI and agent governance
question: How do we govern AI agents reading and proposing changes to our revenue system?
metrics: [signals_raised, tasks_created]
checks: [DQ-01, DQ-03]
brain_files: [brain/BRAIN.md, brain/METRICS.md]
related: [operating-model/decision-memory-loop, crm-data/crm-as-system-of-record, metrics/shared-definitions]
---

# AI and agent governance

## Question

Answers what guardrails keep AI agents accurate, auditable and safe when working on revenue operations: read-only CRM boundaries, evidence-backed proposals, shared definitions and privacy scopes.

## Method

1. Keep `brain/BRAIN.md` as the operating rules every agent reads first, and `brain/METRICS.md` as the single source of truth for numbers (`metrics { kind: "definitions" }`).
2. Enforce the write boundary:
   - Strategy and memory changes go through `brain { action: "propose" }` with evidence; a human admin accepts them.
   - CRM deal creation and manual stage updates stay in the CRM, never silently mutated by an agent.
   - Domain memory respects each domain's `fed_by` rule (`own_company`, `buyers`, or `both`) so buyer pain never pollutes internal ops memory.
3. Respect workspace visibility and role scopes (`TOOL_RULES` and message privacy): never leak private notes or cross-book data in shared reports.

## Limits

- Governance rules written in chat are forgotten unless proposed into `brain/BRAIN.md` or `brain/domains/operating-model/decisions.md`.

## Sources

- [fact] Root enforces role-based `TOOL_RULES`, proposal review on GTM Brain changes, and `fed_by` evidence rules across all ten RevOps domains.
- [opinion] Trustworthy RevOps agents are built on deterministic code for math, strict evidence for claims, and human approval for strategy and CRM writes.
