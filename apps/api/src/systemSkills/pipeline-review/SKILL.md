---
name: Pipeline review
domain: pipeline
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
- Pipeline domain memory and method nodes: `brain { action: "domain", domain: "pipeline" }` reads where the team stands (`brain/domains/pipeline/state.md`), what they decided (`brain/domains/pipeline/decisions.md`), what we are hearing (`brain/domains/pipeline/hearing.md`), and the list of Pipeline method nodes in one call. Open any node with `brain { action: "node", id: "pipeline/pipeline-coverage" }` for the method, limits and caveats behind each question.
- Pipeline against the target: `metrics { kind: "coverage", period: "this_quarter" }` (or `next_quarter`) gives the remaining target, required pipeline, coverage against what this team needs and the gap, all counted in code. With enough CRM history the need is learned from the team's past quarters (how much of the day-one pipeline was won, slipped or lost); say so, and how many quarters it rests on. Otherwise it uses the win rate, and says which. No target in the Brain's TARGETS.md: ask for it and propose it there, never assume one.
- Sales capacity against the target: `metrics { kind: "capacity", period: "this_quarter" }` (or `next_quarter`) gives ramped rep equivalents, ramped quota and the capacity gap from the Brain's CAPACITY.md. No roster there: ask for headcount, start dates, ramp months and quotas and propose them into CAPACITY.md, never invent them.

**Root tools:** `whoami`, `metrics`, `find`, `sql`, `brief`, `conversations`, `search`, `brain`.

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
  date pushed, stage back, `quiet: true` on the deal), At risk (an objection, a competitor, the champion quiet),
  and Work these this week (five deals, one next step each).
- **Evidence over stage.** A stage someone set is a claim; the last conversation is the evidence. A deal
  "in negotiation" with no reply in three weeks has slipped.
- **Say it as strong as the evidence, and give the CRM line.** A deal whose buyer named a competitor
  that "covers it" and pushed the date is "effectively lost to X", not "on hold"; a cancel event plus a
  tool review is "probably not renewing". Each Slipped and At risk deal ends with what the CRM still says
  where `brief`'s WHERE THE CRM DIFFERS shows a difference (stage, close date, amount, contact), and the
  conversation that holds the truth, by type and date. A moved date says who set the first one and which
  conversation moved it.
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
Then keep it as a report: `brain { action: "report", kind: "pipeline-review", title, text }`, and propose updates to Pipeline domain memory with `evidence: { note: "<review date or confirmed by person>" }`: `brain { action: "propose", path: "brain/domains/pipeline/state.md" }` for the new baseline and what moved, `brain/domains/pipeline/decisions.md` only for decisions the person confirmed in this session, and `brain/domains/pipeline/hearing.md` for recurring themes with evidence. When the review also checks sales capacity (`metrics { kind: "capacity" }`) or metric baselines, propose confirmed updates to `brain/domains/capacity/state.md` (or `brain/domains/capacity/decisions.md`) and `brain/domains/metrics/state.md`.

0. Domain memory: `brain { action: "domain", domain: "pipeline" }` to read the last baseline, open decisions and recurring themes before pulling numbers.
1. The hygiene score: `metrics { kind: "audit", area: "pipeline" }`. Take the pipeline row's
   `hygiene_score` and `score_weights`, and the pipeline checks with their rate, colour and samples.
2. The numbers: `metrics { kind: "metric", measure: "pipeline_by_stage", since_days: 7 }` and
   `metrics { kind: "metric", measure: "stage_moves", since_days: 7 }` for what moved against the week
   before, and `metrics { kind: "crm_coverage", since_days: 30 }` for what the CRM does not know (deals
   gone quiet, close dates moved twice, open commitments). For the bigger picture,
   `metrics { kind: "revenue" }`. Use the numbers as they come; do no arithmetic on them.
3. The deals: `find { kind: "deals" }` with `filters: { status: "open" }` (or your own CRM connector).
   Amounts exactly as the CRM gives them.
3b. What closes this month: `find { kind: "outlook" }` and its CLOSING THIS MONTH section, judged from
   what each deal is waiting on, never filtered on the CRM close date. Likely deals with their
   `waiting_on` and ref, possible ones said apart, and each `disagreement` with the CRM close date. A
   stalled or slipping deal never goes under likely.
4. What moved and slipped: `sql` over `root_sql.deal_stage_history` and `root_sql.deals`, for example stage changes in the
   last 7 days and close dates now earlier than today on open deals. What buyers said on open deals is
   `root_sql.facts` (one row per fact with its deal), for example open promises per deal: `select deal_name, count(*) from facts where category = 'action_item' and status = 'open' and deal_outcome = 'open' group by 1`.
5. For the deals that moved, slipped or look at risk: `brief { focus: "<deal id>", intent: "account_review" }`,
   then `conversations { account: "<account id>" }` for the last conversation. Open one with `ref` and
   `find` for the buyer's words. `search` finds a competitor or an objection across the pipeline. For what
   buyers object to or customers complain about most, count first: `metrics { kind: "complaints" }`, or
   `count(distinct account_id)` by theme in `root_sql.facts` (by `theme_name` when the facts view has it).
   Read transcripts only to quote.
6. Read your previous review, when you have one, for the comparison.
7. Write it: Hygiene score (the number, its weights and the red and yellow checks), Summary (totals and the change), Closing this month (from step 3b), Moved forward, Slipped, At risk, Work these this week (five
   deals, one next step each). Every deal named comes from the CRM; every risk has a quote or a link.
   Under five open deals: say so and list them.

## What this skill does not do

- The quarter's number: use Forecast.
- Deals where the buyer went silent, as a daily list: use Deals going quiet.
- Why closed deals were won or lost: use Win/loss.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. The hygiene
score as one number out of 100 with its checks as red, yellow and green rows; the pipeline by stage as
bars, this week against last; Moved, Slipped and At risk as three columns of deal cards (deal, amount,
the evidence in one line); the five deals to work as a short list. Where your host cannot draw, use a
table.
