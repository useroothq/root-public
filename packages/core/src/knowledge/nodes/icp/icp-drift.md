---
id: icp/icp-drift
domain: icp
title: ICP drift
question: Is our real buyer base drifting away from our written ICP?
metrics: [win_rate_decided, won_revenue_share, avg_deal_size]
checks: [ICP-02, ICP-06, ICP-07]
brain_files: [brain/icp/core.md]
related: [icp/icp-definition, icp/bad-fit-disqualification, win-loss/wins-by-source]
---

# ICP drift

## Question

Answers whether recent closed wins and active open pipeline are moving outside the written ICP compared to the prior 18 months, signaling either a market shift or undisciplined targeting.

## Method

1. Run `metrics { kind: "audit", area: "icp" }` and inspect `ICP-02` (deals won outside the ICP over 18 months), `ICP-07` (last quarter's out-of-ICP wins versus the 18 months before), and `ICP-06` (open deals at companies outside the ICP).
2. Compare `win_rate_decided` and `avg_deal_size` for the out-of-ICP cohort against in-ICP deals before recommending a change.
3. Diagnose which of two causes is happening:
   - Market expansion: out-of-ICP deals are winning at strong rates and retaining well, so the written ICP needs a new segment file under `brain/icp/`.
   - Targeting drift: reps are chasing out-of-ICP deals that lose or churn, so targeting needs tightening rather than widening `brain/icp/core.md`.
4. Record the team's confirmed choice in `brain/domains/icp/decisions.md` so the team changes either the ICP or the targeting, never both blindly.

## Limits

- A single large out-of-ICP win in a quarter is not drift by itself; check the deal count and retention alongside dollar share.
- Without at least 18 months of closed deal history, `ICP-07` may be thin or `not_assessed`; state that plainly.

## Sources

- [fact] Audit checks `ICP-02`, `ICP-06` and `ICP-07` measure out-of-ICP wins, out-of-ICP open pipeline and quarter-over-quarter ICP drift in `metrics { kind: "audit", area: "icp" }`.
- [opinion] Catching ICP drift quarterly prevents teams from either starving an emerging segment or burning AE capacity on bad-fit pipeline.
