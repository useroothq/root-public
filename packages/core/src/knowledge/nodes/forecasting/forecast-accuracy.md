---
id: forecasting/forecast-accuracy
domain: forecasting
title: Forecast basis and accuracy
question: How reliable is our forecast model and how should we read the p10 to p90 band?
metrics: [win_rate, win_rate_decided, days_to_close, historical_coverage]
checks: [PIPE-03, PROC-04]
brain_files: [brain/METRICS.md]
related: [forecasting/forecast-call, forecasting/forecast-movement, pipeline/pipeline-hygiene]
---

# Forecast basis and accuracy

## Question

Answers how much of Root's forecast rests on this team's own closed-deal history versus priors, why the p10 to p90 band is wide or narrow, and what degrades forecast accuracy.

## Method

1. Read `basis` on `metrics { kind: "forecast" }` and state plainly whether probabilities rest on priors or this workspace's own history.
2. Read the p10 to p90 band width as a measure of concentration and uncertainty: a few huge deals create a wide band even when expected revenue looks healthy.
3. Check `PIPE-03` (missing close dates or amounts) and `PROC-04` (deals logged at signature): both blind any forecast model by hiding real open deals until they close.
4. Check `brain/METRICS.md` for `no_decision_counts_as_loss` so everyone interprets `win_rate` consistently alongside `win_rate_decided`.

## Limits

- Small deal counts or lumpy enterprise ACVs produce wide p10 to p90 bands by design; never collapse a wide band into a single point prediction.
- Smoothed stage rates inside the forecast model are internal statistics, not reported stage conversion rates.

## Sources

- [fact] Forecast `basis`, p10 to p90 bands and `win_rate` / `win_rate_decided` are computed in Root's core forecasting engine and metrics registry.
- [fact] Audit checks `PIPE-03` and `PROC-04` measure missing deal amounts/dates and deals created at signature.
- [benchmark] High-performing B2B revenue teams aim to land quarterly forecasts within 5% to 10% of their week-4 call once CRM hygiene is clean.
- [opinion] Improving CRM hygiene (`PIPE-02`, `PIPE-03`, `PROC-04`) lifts forecast accuracy faster than tuning probability weights.
