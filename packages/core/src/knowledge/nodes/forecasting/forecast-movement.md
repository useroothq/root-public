---
id: forecasting/forecast-movement
domain: forecasting
title: Forecast movement
question: What moved in the forecast since our last review?
metrics: [forecast_changes, close_date_moves, deals_closed]
checks: [PIPE-08]
brain_files: [brain/TARGETS.md]
related: [forecasting/forecast-call, pipeline/pipeline-creation]
---

# Forecast movement

## Question

Answers why the forecast number changed since last Monday or a chosen review date: which deals were won, lost, closed with no decision, newly opened, pulled in, pushed out or resized.

## Method

1. Pull `metrics { kind: "forecast", period, since }` where `since` is the `YYYY-MM-DD` date of the last review (or omit `since` to compare against the last Monday snapshot via `since_last_snapshot`).
2. Read `changes_since` by bucket (new, pushed, pulled in, amount changed, won, lost, closed with no decision), reporting each bucket's deal count and summed amount as returned by Root.
3. Never fold `no_decision` deals into `lost`: report them on their own line.
4. Compare the movement against `brain/domains/forecasting/state.md` so recurring pushers or serial resizes stand out week over week.

## Limits

- If no snapshot existed on or before `since` and there is no CRM history, Root says so; compare against the last saved forecast report in `brain/reports/forecast/` or state that this is the first forecast.
- Late-period pull-ins and amount increases deserve extra scrutiny until backed by buyer evidence.

## Sources

- [fact] `forecast_changes` is defined in Root's metrics registry and computed by `GET /v2/report/forecast` (`changes_since` and `since_last_snapshot`).
- [opinion] Tracking the waterfall between reviews reveals whether forecast misses come from deal slippage, sudden losses or missing pipeline creation.
