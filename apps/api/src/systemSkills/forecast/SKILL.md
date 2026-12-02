---
name: Forecast
order: 12
match: [forecast, commit, best case, quarter number, will we hit, hit the number, landing the quarter, call the quarter, forecast call]
description: Forecast the quarter from what buyers said, not from the stage a rep set: Commit, Best case and Pipeline, each deal placed by the evidence, the deals that decide the quarter, and what moved since last week. You write it yourself, in your own host. One forecast now, or every Monday on a schedule in your own agent. Use for "forecast this quarter", "will we hit the number", "what's our commit", "prep my forecast call", "set up a weekly forecast". Do NOT use for a weekly review of what moved (use Pipeline review) or for deals where the buyer went silent (use Deals going quiet).
---

# Forecast

A forecast is a bet on what buyers will do, so it should rest on what they said. This job places every
deal closing this quarter by the evidence, and says which five deals decide the number.

## What this skill needs

**Data**

- CRM deals closing this quarter: amount, close date, stage, owner, and stage history. From Root's synced
  CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- Calls and emails on those deals: what the buyer said about budget, timing and the signer. This is what
  turns a stage into Commit.
- The GTM Brain's HOW-WE-SELL.md, for the team's own Commit rule, when it has one.

**Root tools:** `whoami`, `metrics`, `find`, `context`, `conversations`, `brain`, `sql`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: use your own CRM connector if you have one (list open deals closing this quarter with
  amount, close date, stage and owner). Neither: stop and tell the person to connect HubSpot or Salesforce
  in Root (Settings > Integrations) or to give you a CRM connector. There is no forecast without deals.
- No calls or emails: say so before you start. Without them you can still give the numbers (`metrics`
  works on CRM data alone: expected revenue, the band, what moved), but every deal stays in Best case or
  Pipeline, since nothing the buyer said confirms Commit. Tell them to connect a note-taker and email in
  Root (Settings > Integrations) to get a real Commit.
- No `metrics` in whoami's tools: this is a self-hosted Root, and `metrics` is part of Root Cloud.
  Read the counts with `sql` over the warehouse views instead, say they come from your own queries and
  not from Root's definitions, and never estimate a number you could not query.

## How to think about it

- **Commit means the buyer confirmed it.** Budget, timing and the signer, in the buyer's words. The CRM
  stage alone never makes Commit. Best case: real intent, one gap open. Pipeline: no evidence it closes this quarter.
- **The deals that decide the quarter.** Usually five: the biggest Commit and Best case deals. Each with
  the quote behind its place and the gap still open.
- **Our number next to theirs.** Read `metrics { kind: "forecast", period: "quarter" }` first: the model's
  expected revenue with its p10 to p90 band, the deals that carry it, and `basis` (how much rests on
  priors rather than this team's own history). Put it beside the evidence-based Commit and Best case, and
  say the band and the basis, never only the expected number. Its `missing_amount_count` deals have no
  amount: name them, never count them as 0.
- **Compare with last week.** `since_last_snapshot` on that read is what moved since Monday's snapshot:
  the change, the deals added, dropped and moved, and stage changes. When you keep your own previous
  forecast (a file you wrote last week), compare with that too. Neither: say this is the first forecast.
- **Common mistakes.** Rolling up rep calls without checking. Amounts that differ from the CRM. Totals by
  category with under five deals closing.

## What you can set up

- **One forecast now.** Right before a forecast call.
- **Every Monday.** The same forecast on a schedule in the person's own agent (for example a Claude Code
  scheduled task with the prompt "Forecast this quarter with the Forecast skill"). Each run keeps its
  output (a dated markdown file) so the next run can compare with it.

## How to build each

You do the work yourself and write the forecast in your own host (an artifact, a canvas or markdown).
Nothing is saved into Root.

1. `metrics { kind: "forecast", period: "quarter" }`: the expected number, the band, the basis, the
   deals that carry it and `since_last_snapshot`.
2. `find { kind: "deals" }` with `filters: { status: "open", closing_within_days: <days left in the quarter> }`
   for the full list (or your own CRM connector). Amounts exactly as the CRM gives them.
3. For each deal, `context { focus: "<deal id>", intent: "account_review" }`, then its last two
   conversations with `conversations { account: "<account id>" }`. Open one with `ref` and `find` when
   you need the buyer's exact words on budget, timing or the signer.
4. `brain { action: "read" }` for the team's own Commit rule, when HOW-WE-SELL.md has one. A quota the
   person gives you goes at the top.
5. Place each deal in Commit, Best case or Pipeline, every placement with its quote and source.
6. Write it: Summary (the three totals, the model's number with its band and basis, and against last
   week), Deals that decide the quarter (five, each with the quote behind its place), Moved since last
   week, Gaps to close. Under five deals closing: say so, list them, no totals by category.

## What this skill does not do

- A weekly review of what moved and slipped: use Pipeline review.
- Deals where the buyer went silent: use Deals going quiet.
