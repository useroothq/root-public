---
name: Win/loss
order: 10
match: [win/loss, win loss, winloss, why we won, why we lost, why we lose, why do we lose, why you won, why you lost, lost deals, loss reasons, won deals, closed lost]
description: Find the real reason each deal was won or lost, from what was said on calls, in emails and in meeting notes, instead of the CRM dropdown a rep picked on the way out. You write it yourself, in your own host: a Win/loss table (one row per closed deal) and the report for the period. One read now, or every quarter on a schedule in your own agent. Use for "why do we lose deals", "win/loss analysis", "why did we lose Acme", "what do our wins have in common", "is the CRM's lost reason right". Do NOT use for open deals (use Pipeline review or Forecast), for the objections buyers raise along the way (use Objections), or to define who to sell to (use ICP review).
---

# Win/loss

The CRM's won/lost reason is a guess made in a hurry. The real reason is in what the buyer said. This job
reads every closed deal's calls and emails, finds the reason with the buyer's words behind it, and keeps it
where the team can learn from it.

## What this skill needs

**Data**

- Closed deals, won and lost: amount, close date, owner, the CRM's won or lost reason, and stage history.
  From Root's synced CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- Calls, emails and meeting notes on those deals. This is where the real reason is.
- The GTM Brain's competitors and objections, to name a competitor or a known objection the same way the
  team does.

**Root tools:** `whoami`, `metrics`, `find`, `sql`, `context`, `conversations`, `search`, `brain`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: read the deals through your own CRM connector and send them once with
  `metrics { kind: "audit", snapshot }` (records and dates only; the metrics tool lists the fields). Root
  keeps that snapshot, and `metrics { kind: "win_loss" }` then reads it: the closed cohort, the win rate
  and the CRM's own lost reasons. Already sent for the audit: nothing to send again unless it is old.
  Neither a CRM in Root nor a connector: stop and ask for one, or a CSV export. There is no win/loss
  without closed deals.
- No calls or emails: say so plainly before you start. Without them the read is thin: you can still give
  the numbers (`metrics { kind: "win_loss" }`: win rate, the closed cohort, cycle times) and the CRM's own
  reasons, but those reasons are a dropdown picked on the way out, so every reason stays a Hunch. Tell
  them to connect a note-taker and email in Root (Settings > Integrations) to find the real reasons.
- No `metrics` tool in your tool list: this is a self-hosted Root, and `metrics` is part of Root Cloud.
  Read the counts with `sql` over the warehouse views instead, say they come from your own queries and
  not from Root's definitions, and never estimate a number you could not query.

## How to think about it

- **What good looks like.** For each closed deal: the main reason (and up to two more), the competitor if
  one won, whether the CRM's reason agrees, Proven or Hunch, and the quote with its source. Across deals:
  why you win, why you lose, where the CRM is wrong, three things to change.
- **Judge evidence strictly.** Proven: the buyer said it, or two sources show it. A rep's note or the CRM
  field alone is a Hunch. No evidence at all: "Not enough evidence", never a guessed reason.
- **Patterns need numbers.** Under five closed deals in a period, there is no pattern: say so and list them.
  `metrics { kind: "win_loss" }` says when it has under 20 closed deals and cannot carry a report: then
  give the deals one by one, not themes.
- **Only closed deals.** No deal marked won or lost: say so, and ask them to mark deals in the CRM. Never
  report on open deals instead.
- **Common mistakes.** Trusting the dropdown. Price as the reason when the buyer never mentioned price.
  One loud deal turned into a theme. Mixing churn with lost deals.

## What you can set up

- **A one-off read of the last 12 months.** Right for a first look: the Win/loss table and the report.
- **A quarterly report.** The same read over the quarter, on a schedule in the person's own agent (for
  example a Claude Code scheduled task on the 1st of each quarter with the prompt "Run the Win/loss skill
  for last quarter"). Each run keeps its table (a dated markdown or CSV file) so the next run adds only
  the deals closed since.
- **One deal.** "Why did we lose Fernpoint": the same read for one closed deal.

## How to build each

You do the work yourself and write the result in your own host (an artifact, a canvas or markdown).
Nothing is saved into Root.

1. Check the CRM first and confirm it with the person: which pipelines, what counts as won and lost, how
   many closed deals and how many have a reason filled. `sql` over `root_sql.deals` answers it (for example
   `select pipeline_id, stage, count(*), count(lost_reason) from deals where stage in ('closed_won', 'closed_lost') group by 1, 2`),
   or your own CRM connector.
2. `metrics { kind: "win_loss", months: 12 }` (or the quarter): the closed cohort, the numbers, the loss
   causes Root already found with their evidence, and who you lose to. Use its numbers as they come; do
   no arithmetic on them.
3. The deals: `find { kind: "deals" }` with `filters: { status: "won" }` and again with `status: "lost"`.
   Skip deals already in your previous table.
4. For each deal, `context { focus: "<deal id>", intent: "account_review" }`, then its calls and emails
   with `conversations { account: "<account id>" }`. Open the last two or three with `ref` and `find` for
   the buyer's exact words. `search` across calls and emails finds a reason said in other words ("went
   with the incumbent", "budget moved").
5. `brain { action: "list", folder: "competitors" }` and `brain { action: "list", folder: "objections" }`,
   so a competitor or an objection carries the team's own name for it.
6. Write the table (Deal, Account, Outcome, Amount, Closed, Main reason, Other reasons, Competitor, CRM
   reason, Agrees, Proven or Hunch, Quote, Source), then the report: why you win, why you lose, where the
   CRM is wrong, three things to change. A reason worth keeping for the team (a new competitor, an
   objection that cost deals) can go into the GTM Brain as a suggestion with `brain { action: "propose" }`.

## What this skill does not do

- Open deals: use Pipeline review or Forecast.
- The objections raised along the way: use Objections.
- Define the ICP from wins and losses: use ICP review.
