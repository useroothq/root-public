---
id: icp/bad-fit-disqualification
domain: icp
title: Bad-fit disqualification
question: Which companies should we stop selling to and disqualify early?
metrics: [win_rate_decided, customer_retention, primary_loss_reasons]
checks: [ICP-01, ICP-04, ICP-06]
brain_files: [brain/icp/core.md]
related: [icp/icp-definition, icp/icp-drift, win-loss/primary-loss-reasons]
---

# Bad-fit disqualification

## Question

Answers which company traits predict low win rates, heavy discounting or early churn, and how to turn those traits into explicit Exclude criteria that protect rep capacity.

## Method

1. Run `metrics { kind: "audit", area: "icp" }` and inspect `ICP-04` (retention and expansion inside vs outside the ICP) and `ICP-06` (open deals sitting at bad-fit accounts).
2. Pair `win_rate_decided` with `customer_retention` and `primary_loss_reasons`: a segment that closes easily but churns inside 12 months is still a bad fit.
3. Write concrete Exclude rules in `brain/icp/core.md` (with the win-rate, loss or churn evidence beside each rule) so `ICP-01` passes and reps disqualify consistently in Discovery.
4. Surface open deals matching Exclude criteria (`ICP-06`) during weekly pipeline reviews so leadership explicitly decides whether to exit or make a documented exception.

## Limits

- Never mark a whole industry or size band as Exclude from one or two lost deals; check the sample size and buyer quotes first.
- Root never disqualifies or closes deals in the CRM; reps and managers execute the decision.

## Sources

- [fact] Audit checks `ICP-01`, `ICP-04` and `ICP-06` test for an explicit bad-fit tier, in-ICP vs out-of-ICP retention and open pipeline at bad-fit accounts.
- [opinion] Disqualifying bad-fit deals in Discovery recovers more selling capacity than hiring an extra rep.
