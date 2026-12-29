---
id: lifecycle/customer-health
domain: lifecycle
title: Customer health and churn risk
question: Which customers are healthy and which are at risk of churning?
metrics: [customer_retention, complaint_accounts, signals_raised]
checks: []
brain_files: [brain/HOW-WE-SELL.md]
related: [lifecycle/renewal-readiness, lifecycle/churn-and-retention, win-loss/customer-complaints]
---

# Customer health and churn risk

## Question

Answers which existing customers show active risk signals (adoption drop, champion departure, unresolved complaints, silent executive sponsor) versus healthy engagement, combining CRM health fields with recent calls and emails.

## Method

1. Read `brain { action: "domain", domain: "lifecycle" }` first to see the last customer-health baseline and confirmed CS priorities.
2. Call `metrics { kind: "customer_success" }` to get customers at risk and expansion candidates from both the CRM's health fields and conversation evidence.
3. For each at-risk customer, open `brief { focus: "<account id>", intent: "account_review" }` and quote the concrete driver (open blocker, champion departure, complaint theme, or drop in two-way engagement) with its date and source.
4. Cross-check `metrics { kind: "complaints" }` to see whether an account's frustration is an isolated issue or part of a product-wide theme.

## Limits

- CRM health colors set manually by CSMs often lag behind buyer conversations; whenever the CRM health field and recent calls disagree, state both plainly.
- Without connected customer calls or emails, health rests on CRM fields and usage data alone; say so.

## Sources

- [fact] `metrics { kind: "customer_success" }` and `metrics { kind: "complaints" }` surface at-risk customers and complaint themes from the context graph and CRM health fields.
- [opinion] One unaddressed risk signal or departed executive sponsor is a stronger early warning of churn than a green manual health score.
