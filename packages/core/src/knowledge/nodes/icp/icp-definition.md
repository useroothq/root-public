---
id: icp/icp-definition
domain: icp
title: ICP definition
question: Is our written ICP accurate and backed by closed deals?
metrics: [win_rate, win_rate_decided, won_revenue_share]
checks: [ICP-01, ICP-03]
brain_files: [brain/icp/core.md]
related: [icp/icp-drift, icp/bad-fit-disqualification, icp/account-scoring]
---

# ICP definition

## Question

Answers whether the team's written Ideal Customer Profile in `brain/icp/core.md` actually separates high-win-rate buyers from low-fit companies, and which criteria are proven versus hypotheses.

## Method

1. Read `brain { action: "domain", domain: "icp" }` and `brain { action: "file", path: "brain/icp/core.md" }` first so you start from the team's written profile and past decisions.
2. Run `metrics { kind: "audit", area: "icp" }` to check `ICP-01` (written ICP with a bad-fit tier) and `ICP-03` (win rate inside the ICP versus outside over the last 18 months).
3. Grade every criterion as Must have, Nice to have or Exclude, carrying its exact decided win rate (`win_rate_decided`) and `won_revenue_share` from Root. Mark any criterion with no deal evidence as a hypothesis.
4. Propose edits into `brain/icp/core.md` via `brain { action: "propose" }`; saving it updates the ICP and rebuilds the scorer's baseline.

## Limits

- Below roughly 10 won and 10 lost deals, treat every criterion as an early hypothesis and do not force a score change.
- Never invent an alternative ICP rubric outside `brain/icp/core.md`.

## Sources

- [fact] `brain/icp/core.md` is the single ICP source of truth read by Root's scoring model, and `ICP-01` / `ICP-03` test it in `metrics { kind: "audit", area: "icp" }`.
- [opinion] An ICP without explicit Exclude criteria fails to focus sales effort because almost any prospect can be rationalized into a broad positive description.
