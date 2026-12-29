---
id: pipeline/pipeline-creation
domain: pipeline
title: Pipeline creation
question: Are we creating enough new pipeline to keep future quarters healthy?
metrics: [pipeline_created, created_to_won, pipeline_value]
checks: [PROC-04]
brain_files: [brain/TARGETS.md]
related: [pipeline/pipeline-coverage, pipeline/stage-conversion, pipeline/pipeline-hygiene]
---

# Pipeline creation

## Question

Answers how much new qualified pipeline the team is opening each period, how it breaks down by outcome, and whether creation pace can sustain next quarter's target.

## Method

1. Read `pipeline_created` from `metrics { kind: "revenue" }` or `metrics { kind: "coverage" }` (which shows created-so-far this period beside each past quarter's creation and won total).
2. Compare the creation pace against `required_pipeline` for the upcoming quarter, not just against current-quarter closes.
3. Inspect the outcome split (won, lost, no decision, still open) and `created_to_won` to separate real demand generation from low-fit deals that inflate creation volume.
4. Check `PROC-04` (deals created within a day of closing): heavy back-logging at signature distorts both creation timing and sales cycle length.

## Limits

- Deals created without an amount are counted beside `pipeline_created` but add nothing to the dollar total; if many early-stage deals lack amounts, creation looks artificially low.
- A spike in creation from a CRM import or bulk migration is not real demand; check whether the deals have real buyer activity before crediting the trend.
- Creation volume alone says nothing about deal quality without reading `stage_conversion` and win rate beside it.

## Sources

- [fact] Pipeline created and created-to-won are computed in Root's metrics registry and served through `metrics { kind: "revenue" }` and `metrics { kind: "coverage" }`.
- [fact] Audit check `PROC-04` flags won deals opened within a day of closing.
- [opinion] Next quarter's revenue risk usually shows up in pipeline creation one to two quarters before it shows up in closed-won.
