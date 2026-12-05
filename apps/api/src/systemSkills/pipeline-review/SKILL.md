---
name: Pipeline review
order: 11
match: [pipeline review, review my pipeline, pipeline digest, weekly pipeline, monday pipeline, what moved in the pipeline, how is my pipeline, what slipped, deals at risk]
description: Review the open pipeline from the evidence: the pipeline hygiene score out of 100, what moved, what slipped, what is at risk and the five deals to work this week, each with the buyer's words or a link behind it. You write it yourself, in your own host. One review now, or every Monday on a schedule in your own agent. Use for "review my pipeline", "how's my pipeline", "what slipped this week", "weekly pipeline review", "which deals are at risk". Do NOT use for the quarter's number (use Forecast), deals where the buyer went silent (use Deals going quiet), or why closed deals were won or lost (use Win/loss).
---

# Pipeline review

A short review of the open pipeline that a manager can act on in five minutes: what moved, what slipped,
what is at risk and what to work this week. Every claim names the deal and the evidence.

## What this skill needs

**Data**

- Open CRM deals: amount, stage, close date, owner, and stage history (to see what moved and what went
  back). From Root's synced CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- Calls and emails on those deals: the last conversation is the evidence behind moved, slipped and at risk.
- The GTM Brain's HOW-WE-SELL.md, for the team's stages and what each one needs.

**Root tools:** `whoami`, `metrics`, `find`, `sql`, `context`, `conversations`, `search`, `brain`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: use your own CRM connector if you have one (open deals with stage, amount, close date
  and owner, and stage changes). Neither: stop and tell the person to connect HubSpot in
  Root (Settings > Integrations) or to give you a CRM connector. There is no review without deals.
- No calls or emails: say so before you start. Without them you can still give the structure (totals,
  stage moves, close dates pushed, deals with no activity), but not why a deal is at risk: risk then rests
  on dates and stages only, and you say so. Tell them to connect a note-taker and email in Root
  (Settings > Integrations) for the buyer's side.
- No CRM in Root but your own CRM connector: the hygiene score needs the records sent to Root first (see
  the GTM audit skill: `metrics { kind: "audit" }` with a `snapshot`). Without that, leave the score out and
  say why.
- No `metrics` tool in your tool list: this is a self-hosted Root, and `metrics` is part of Root Cloud.
  Read the counts with `sql` over the warehouse views instead, say they come from your own queries and
  not from Root's definitions, and never estimate a number you could not query.

## How to think about it

- **Open with the hygiene score.** `metrics { kind: "audit", area: "pipeline" }` scores the pipeline out
  of 100 (`hygiene_score` on the pipeline row of the scorecard): a pass rate over its checks, weighted by
  severity (`score_weights`: high 3, medium 2, low 1). Give the score with its weights, then the checks
  behind it that are red or yellow, each with how many deals fail and one sample. A check marked
  `not_assessed` was not checked: say so and why, never fill it in. Run on one area, the reading is not
  kept; the trend over time comes from the full GTM audit's readings.
- **Ask what the data cannot show.** The pipeline run also returns `interview_questions`: where the forecast
  is built, whether there is a weekly review, and whether the forecast categories are defined. Ask the ones
  with `answered: null` once, and send the answers with `metrics { kind: "audit", answers }`.
- **What good looks like.** The hygiene score, totals and how they moved against last week, then Moved forward, Slipped (close
  date pushed, stage back, no reply in 14 days), At risk (an objection, a competitor, the champion quiet),
  and Work these this week (five deals, one next step each).
- **Evidence over stage.** A stage someone set is a claim; the last conversation is the evidence. A deal
  "in negotiation" with no reply in three weeks has slipped.
- **Compare with last week.** The baseline is your own previous review (the file you wrote last week) and
  the readings `metrics` keeps (`metrics { kind: "metric" }` gives each window with the previous one
  beside it). Neither: the first review says it is the first and compares nothing.
- **Common mistakes.** Listing every deal. Numbers that don't match the CRM. Risk without a quote.

## What you can set up

- **One review now.** Right for "how does my pipeline look today".
- **Every Monday.** The same review on a schedule in the person's own agent (for example a Claude Code
  scheduled task on Monday morning with the prompt "Review my pipeline with the Pipeline review skill").
  Each run keeps its review as a dated markdown file, so the next one compares with it and the files read
  as the weeks.

## How to build each

You do the work yourself and write the review in your own host (an artifact, a canvas or markdown).
Nothing is saved into Root.

1. The hygiene score: `metrics { kind: "audit", area: "pipeline" }`. Take the pipeline row's
   `hygiene_score` and `score_weights`, and the pipeline checks with their rate, colour and samples.
2. The numbers: `metrics { kind: "metric", measure: "pipeline_by_stage", since_days: 7 }` and
   `metrics { kind: "metric", measure: "stage_moves", since_days: 7 }` for what moved against the week
   before, and `metrics { kind: "crm_coverage", since_days: 30 }` for what the CRM does not know (deals
   gone quiet, close dates moved twice, open commitments). For the bigger picture,
   `metrics { kind: "revenue" }`. Use the numbers as they come; do no arithmetic on them.
3. The deals: `find { kind: "deals" }` with `filters: { status: "open" }` (or your own CRM connector).
   Amounts exactly as the CRM gives them.
4. What moved and slipped: `sql` over `root_sql.deal_stage_history` and `root_sql.deals`, for example stage changes in the
   last 7 days and close dates now earlier than today on open deals.
5. For the deals that moved, slipped or look at risk: `context { focus: "<deal id>", intent: "account_review" }`,
   then `conversations { account: "<account id>" }` for the last conversation. Open one with `ref` and
   `find` for the buyer's words. `search` finds a competitor or an objection across the pipeline.
6. Read your previous review, when you have one, for the comparison.
7. Write it: Hygiene score (the number, its weights and the red and yellow checks), Summary (totals and the change), Moved forward, Slipped, At risk, Work these this week (five
   deals, one next step each). Every deal named comes from the CRM; every risk has a quote or a link.
   Under five open deals: say so and list them.

## What this skill does not do

- The quarter's number: use Forecast.
- Deals where the buyer went silent, as a daily list: use Deals going quiet.
- Why closed deals were won or lost: use Win/loss.
