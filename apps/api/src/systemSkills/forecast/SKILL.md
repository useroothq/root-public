---
name: Forecast
domain: forecasting
order: 12
match: [forecast, commit, best case, closing this month, close this month, quarter number, will we hit, hit the number, landing the quarter, call the quarter, forecast call, forecast prep, commit review]
description: Forecast the quarter from what buyers said, not from the stage a rep set: Commit, Best case and Pipeline, the commit split into evidenced and worth questioning, the questions to ask each rep, our number next to theirs, and what moved since the last review. You write it yourself, in your own host. One forecast now, or every Monday on a schedule in your own agent. Use for "forecast this quarter", "will we hit the number", "what's our commit", "which deals close this month", "prep my forecast call", "set up a weekly forecast". Do NOT use for a weekly review of what moved (use Pipeline review) or for deals where the buyer went silent (use Deals going quiet).
---

# Forecast

A forecast is a bet on what buyers will do, so it should rest on what they said. This job places every
deal closing this quarter by the evidence, checks what the commit really rests on, and gives the manager
the questions to ask each rep on the forecast call.

## What this skill needs

**Data**

- CRM deals closing this quarter: amount, close date, stage, owner, and stage history. From Root's synced
  CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- The rep's forecast category, when the CRM keeps one, and the rep's next step. Root reads them from
  HubSpot (`hs_manual_forecast_category`, `hs_next_step`, `hs_next_step_updated_at`) and serves them on every
  deal as `forecast_category`, `next_step` and `next_step_at` (when the CRM last changed the next step) in
  `find`, `brief` and `metrics { kind: "forecast" }`, and raw in `root_sql.deals.properties`. With a CRM
  synced to Root (`source: "crm_sync"`) or sent by your connector, a forecast row is one open CRM deal, with
  its own stage, the CRM's stage probability (`p_win_basis` says when a deal had none and took the decided
  win rate), its close date, category and next step.
- Calls and emails on those deals: what the buyer said about budget, timing, the signer and the paper
  process. This is what turns a stage into Commit.
- Forecasting domain memory and method nodes: `brain { action: "domain", domain: "forecasting" }` reads where the team stands (`brain/domains/forecasting/state.md`), confirmed decisions (`brain/domains/forecasting/decisions.md`), recurring call themes (`brain/domains/forecasting/hearing.md`), and the list of Forecasting method nodes in one call. Open any node with `brain { action: "node", id: "forecasting/commit-evidence" }` for the method, limits and caveats.
- The GTM Brain's HOW-WE-SELL.md, for the team's own Commit rule and forecast call, when it has them.

**Root tools:** `whoami`, `metrics`, `find`, `brief`, `conversations`, `search`, `brain`, `sql`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: read the deals through your own CRM connector and send them once with
  `metrics { kind: "audit", snapshot }`, with each deal's `stage_probability` (the pipeline stage's
  probability), `forecast_category`, `next_step` and `next_step_at`. Root keeps that snapshot, and
  `metrics { kind: "forecast" }` forecasts its open deals: the expected number, the band, the deals past
  their close date, and each deal's category and next step. Neither: stop and tell the person to
  connect HubSpot in Root (Settings > Integrations) or to give you a CRM connector. There is no forecast
  without deals.
- No calls or emails: say so before you start. Without them you can still give the numbers (`metrics`
  works on CRM data alone: expected revenue, the band, what moved), but no deal is evidenced Commit, since
  nothing the buyer said confirms it. Every Commit deal goes under worth questioning. Tell them to connect
  a note-taker and email in Root (Settings > Integrations) to get a real Commit.
- No `forecast_category` on the deals (the CRM keeps none): you propose one per deal from the evidence
  and say the categories are yours, not the reps'.

## How to think about it

- **Three categories, defined once.** Commit: the buyer confirmed it, and all four pieces of commit
  evidence are there. Best case: real intent, one or two pieces missing. Pipeline: no evidence it closes
  this quarter. The CRM stage alone never makes Commit. When HOW-WE-SELL.md defines Commit differently,
  the team's rule wins: use it and say so.
- **Commit evidence, four pieces.** For every deal in Commit (the rep's or yours):
  1. **Signer named.** The person who signs is known by name, from a call, an email or the buying
     committee in `brief`.
  2. **Dated next step.** A next step with a date both sides agreed, from the last conversation or the
     deal's `next_step`. "Follow up next week" with no date does not count. `next_step_at` is when the
     CRM last changed the field, not the step's date: a next step untouched for weeks is stale.
  3. **Close date holds.** The close date has not moved twice or more, and the buyer's own timing is not
     later than it. Each forecast row says both: `close_date_moves`, `slipping_without_progress` (moved
     twice or more while the stage never changed) and `buyer_timing` (`later_than_close`, `after_period`,
     with the date the buyer gave and when they said it). When `evidence.supports.close_date_history` or
     `evidence.supports.buyer_timing` is false, or a row's field is null, Root could not read it: say this
     piece is unknown for that deal, and mark it unknown rather than met.
  4. **Paper process started.** Legal, security review, procurement or an order form is under way, in
     the buyer's words.
- **Evidenced or worth questioning.** A Commit deal with all four is evidenced; one with any missing is
  worth questioning, with the missing pieces named. Give the commit total split into the two from
  `commit_split` (step 6), never added up yourself.
- **The rep's category next to yours.** When the CRM has a forecast category, show it, and put your own
  beside it only where the evidence disagrees. Never write a category back to the CRM: say what you
  would change and let the rep or the manager change it.
- **The CRM against the evidence.** For each Commit and Best case deal, read `brief { focus: <deal id> }`
  and its WHERE THE CRM DIFFERS. A stage the buyer's words contradict, an amount only an attachment shows,
  a contact who left, a close date the buyer moved: say what the CRM still says and where the truth lives,
  by type and date ("the renewal call on 5 Nov"). When the buyer's verdict and a hard signal agree, say
  the verdict plainly ("effectively lost to X", "probably not renewing") and take the deal out of Commit.
  For a discount or a promise that decides the number, say whether it is logged in the CRM.
- **Questions per rep.** For each deal worth questioning, one or two questions for its owner, each aimed
  at a missing piece ("Who signs at Harborline, and have we met them?", not "How is Harborline going?").
- **Our number next to theirs.** Read `metrics { kind: "forecast", period: "quarter" }`: the model's
  expected revenue with its p10 to p90 band, the deals that carry it, and `basis` (how much rests on
  priors rather than this team's own history). Put it beside the reps' Commit, and say the band and the
  basis, never only the expected number. Its `missing_amount_count` deals have no amount: name them,
  never count them as 0. `rows_are` says what a row is: with no CRM, each row is a company placed in a
  stage by its calls and emails in Root's Context Graph, not a CRM deal (`find` marks them `implied`), so
  none of them is ever Commit; say so in the readout. `left_out` counts the people with no company and the
  mail or invite senders Root kept out of the forecast: report that count, never add them back.
- **Since the last review.** Without a CRM, `since_last_snapshot` on that read is what moved since the last Monday
  snapshot of this period: the change in the number, the deals added, dropped and moved, and stage
  changes, with any `caveat` said out loud. When the last review was another day (a Thursday call, last
  month's review), pass `since: "<YYYY-MM-DD>"`: the number is compared with the snapshot at or before
  that date, and `changes_since` lists the deals closing in the period that are new, pushed, pulled in,
  had their amount changed, won, lost or closed with no decision, each group with its count and amount. Without a snapshot then
  it says so: compare with your own previous forecast (a file you wrote last time), or say this is the
  first forecast.
- **Closing this month is judged from the evidence, never filtered on the close date.** A close date is
  the rep's guess. A renewal whose only open step is the CEO's countersignature can read "January" in the
  CRM and still close this month; a deal dated this month whose buyer just paused it will not. Build
  "closing this month" from the `this_month` read on `find { kind: "outlook" }` (step 1b): each open deal
  is `likely`, `possible` or `not_this_month`, with `waiting_on` (legal redlines, a countersignature,
  procurement paperwork, in plain words with the `source_ref` it came from), what holds it (a stall, a
  pushed or slipping close date, a departed champion, the buyer naming a later date, silence) and
  `disagreement` where the evidence and the CRM close date part ways. Likely is the list; possible is
  said apart as possible, never mixed in; a stalled or slipping deal is never on it, whatever its date.
  Say every disagreement with the CRM date out loud, as a question for the owner.
- **Common mistakes.** Filtering "this month" on the CRM close date. Rolling up rep calls without checking. Amounts that differ from the CRM. Totals by
  category with under five deals closing. A risk with no quote behind it.

## What you can set up

- **One forecast now.** Right before a forecast call.
- **Every Monday.** The same forecast on a schedule in the person's own agent (for example a Claude Code
  scheduled task with the prompt "Prep my forecast call with the Forecast skill"). Each run keeps its
  output (a dated markdown file) so the next run can compare with it.

## How to build each

You do the work yourself and write the forecast in your own host (an artifact, a canvas or markdown).
Then keep it as a report: `brain { action: "report", kind: "forecast", title, text }`, and propose updates to Forecasting domain memory: `brain { action: "propose", path: "brain/domains/forecasting/state.md" }` for the new forecast baseline and band, `brain/domains/forecasting/decisions.md` only for decisions the person confirmed in this session, and `brain/domains/forecasting/hearing.md` for recurring internal forecast themes.

0. Domain memory: `brain { action: "domain", domain: "forecasting" }` to read the last forecast call baseline, open decisions and method nodes before pulling numbers.
1. `metrics { kind: "forecast", period: "quarter" }`: the expected number, the band, the basis, the
   deals that carry it and `since_last_snapshot`. `evidence` holds the same number with what buyers said
   (`evidence.expected`: a deal whose buyer's own timing starts after the period counts 0), the deals whose
   buyer gave a later date (`timing_later_than_close`, `timing_after_period`) and the deals slipping without
   progress. When the two numbers differ, show both and name the deals behind the gap: the buyer may have
   been speculating, so it is a question for the owner, never a correction.
   1b. For "what closes this month": `find { kind: "outlook" }`. Its CLOSING THIS MONTH section is the
   answer: list the likely deals, each with what it is waiting on and the ref behind it, then the
   possible ones as possible, then every deal where the CRM close date disagrees with the evidence (a
   likely deal dated next month, a deal dated this month that is held). Open a `waiting_on` ref with
   `conversations { ref }` to quote the buyer. Never rebuild this list from `closing_within_days`.
2. `find { kind: "deals" }` with `filters: { status: "open", closing_within_days: <days left in the quarter> }`
   and `sort: "close_date"` for the full list with owners, the rep's `forecast_category` and `next_step`.
   Amounts exactly as the CRM gives them.
3. The forecast rows from step 1 carry each deal's close-date moves and the buyer's stated timing. Do not
   compare dates yourself: a deal's `buyer_timing.later_than_close` is the comparison. A buyer's words
   without a date ("I'll know more after the new year") carry no `buyer_timing`; read them in step 4 and
   quote them as a question.
4. For each deal in Commit or Best case, `brief { focus: "<deal id>", intent: "account_review" }` for
   the buying committee, the open questions and the last touch, then its recent conversations with
   `conversations { account: "<account id>" }`. Open one with `ref` and `find` for the buyer's exact
   words on the signer, the next step, timing and the paper process. `search` with words like
   "procurement", "security review", "MSA" or "order form" finds the paper process across the pipeline.
5. `brain { action: "read" }` for the team's own Commit rule, when HOW-WE-SELL.md has one. A quota the
   person gives you goes at the top.
6. Place each deal in Commit, Best case or Pipeline with its evidence, then mark each Commit deal
   evidenced or worth questioning. For the two totals, read the forecast again with the ids:
   `metrics { kind: "forecast", period: "quarter", commit_evidenced: [<ids>], commit_questioned: [<ids>] }`
   (a deal's id from `find`, or a forecast row's `entity_id`). `commit_split` gives each group's total,
   its deal count, how many carry an amount, the evidenced share and the currency; deals in several
   currencies come per currency in `by_currency`, never added together. Send a forecast row or its own
   deals, not both. An id it cannot place is in `unknown_ids`, never counted. The same works with no CRM
   in Root, on the snapshot you sent.
7. Write it:
   - **Closing this month**, when asked or when the month is the question: likely (each with what it is
     waiting on), possible, and the disagreements with the CRM close date, from step 1b.
   - **Summary.** The reps' Commit, split into evidenced and worth questioning; Best case; Pipeline. The
     model's number with its band and basis beside them. What moved since the last review.
   - **Questions for the forecast call.** One table per rep: Deal | Category | Risk | Ask the rep. The
     category shows the rep's and yours when they differ; the risk names the missing evidence with its
     source.
   - **Deals that decide the quarter.** Usually five: the biggest Commit and Best case deals, each with
     the quote behind its place and the gap still open.
   - **Moved since the last review.** From `changes_since` when you passed `since` (new, pushed, pulled
     in, amount changed, won, lost), else `since_last_snapshot`, or your previous file.
   Under five deals closing: say so, list them, no totals by category.

## What this skill does not do

- A weekly review of what moved and slipped: use Pipeline review.
- Deals where the buyer went silent: use Deals going quiet.
- Change a deal's category, stage or close date in the CRM: the rep does that.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. The commit,
best case and pipeline as one bar each against the target, with the gap labelled; each deal behind the
number as a row with its stage, amount and the evidence. A trend line only when there are earlier
forecasts to compare. Where your host cannot draw, use a table.
