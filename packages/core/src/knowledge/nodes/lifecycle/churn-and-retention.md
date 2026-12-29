---
id: lifecycle/churn-and-retention
domain: lifecycle
title: Churn and retention drivers
question: Why are customers churning and how does retention differ inside vs outside our ICP?
metrics: [customer_retention, complaint_accounts]
checks: [ICP-04]
brain_files: [brain/icp/core.md]
related: [lifecycle/customer-health, icp/bad-fit-disqualification, win-loss/customer-complaints]
---

# Churn and retention drivers

## Question

Answers what share of customers retain (`customer_retention`), whether in-ICP customers retain better than out-of-ICP customers (`ICP-04`), and which product or onboarding gaps drive churn.

## Method

1. Read `customer_retention` from the metrics registry and `ICP-04` from `metrics { kind: "audit", area: "icp" }` to compare retention inside versus outside the written ICP.
2. Pair churned accounts with `metrics { kind: "complaints" }` (`complaint_accounts`) and `conversations` to separate product gaps, onboarding failures, champion turnover and bad-fit selling.
3. Feed confirmed bad-fit churn patterns back into `brain/icp/core.md` Exclude criteria (`icp/bad-fit-disqualification`) and log confirmed retention initiatives in `brain/domains/lifecycle/decisions.md`.

## Limits

- Never mix customer churn with new-business closed-lost deals: they have different causes and different fixes.
- Small customer cohorts make retention percentages noisy; always report the account count (`n`) beside the percentage.

## Sources

- [fact] `customer_retention` is defined in Root's metrics registry and `ICP-04` compares retention and expansion inside versus outside the ICP.
- [opinion] Separating bad-fit churn from product-gap churn stops teams from building features for customers who never fit the ICP in the first place.
