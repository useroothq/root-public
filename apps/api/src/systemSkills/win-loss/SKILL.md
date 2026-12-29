---
name: Win/loss
domain: win-loss
order: 10
match: [win/loss, win loss, winloss, why we won, why we lost, why we lose, why do we lose, why did we lose, why you won, why you lost, lost deals, loss reasons, won deals, closed lost, who do we lose to, who are we losing to, lose to, losses by competitor, no decision]
description: Find the real reason each deal was won or lost, from what was said on calls, in emails and in meeting notes, instead of the CRM dropdown a rep picked on the way out. You write it yourself, in your own host: a Win/loss table (one row per closed deal) and the report for the period. One read now, or every quarter on a schedule in your own agent. Use for "why did we lose our last 5 deals", "who are we really losing to", "why do we lose deals", "win/loss analysis", "why did we lose Acme", "what do our wins have in common", "is the CRM's lost reason right". Do NOT use for open deals (use Pipeline review or Forecast), for the objections buyers raise along the way (use Objections), or to define who to sell to (use ICP review).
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
- Win/loss domain memory and method nodes: `brain { action: "domain", domain: "win-loss" }` reads where the team stands (`brain/domains/win-loss/state.md`), confirmed decisions (`brain/domains/win-loss/decisions.md`), recurring buyer themes (`brain/domains/win-loss/hearing.md`), and the list of Win/loss method nodes in one call. Open any node with `brain { action: "node", id: "win-loss/primary-loss-reasons" }` for the method and limits.
- The GTM Brain's competitors and objections, to name a competitor or a known objection the same way the
  team does.

**Root tools:** `whoami`, `metrics`, `find`, `sql`, `brief`, `conversations`, `search`, `brain`.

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

## Start here: the questions Root already answers

- **"Why did we lose our last 5 deals?"** `metrics { kind: "win_loss" }`, then its deals list: every deal that
  did not close, newest close first, each with ONE `primary_reason` (what the buyer said nearest the close,
  with the quote and its `source_ref`, and the CRM's reason beside it as agrees or contradicts). Take the
  first five. Each reason is a fact on the deal (`deal.primary_reason`, with `reason_kind`, `competitor`,
  `quote`, `source_ref`, `crm_reason` and `crm_agrees`), so `sql` can group it too. Read its `evidence`:
  `stated` is what the buyer said; `inferred` was judged from the buyer's own hints across the deal, and it
  is still the reason: write "likely <reason>, from what they said" and quote the hint, never "a hunch";
  `silence` is no decision (it went quiet); `background` is only an earlier mention, so say it is weaker.
  A deal the CRM marks lost is lost: never suggest it may still be alive because its reason was inferred.
- **"Why do we lose?"** `primary_reasons.reasons`: one reason per deal, so the counts add up to the lost
  total. Lead with these. `taxonomy.causes` are mention flags that overlap (most deals carry several):
  background only, never the headline.
- **No period asked means all of it.** For "who are we losing to" or "why do we lose deals" with no period named, call `metrics { kind: "win_loss", months: 36 }` so the oldest losses count too, and say the window you read. A period named ("this quarter", "last 5 deals") is read as named.
- **"Who are we really losing to?"** Answer with `primary_reasons.split`, line by line with every count:
  each reason (no decision, budget, timing, status quo, security, champion left) and each competitor by
  name, biggest first. "No decision 18, Halvara 7, budget 5" is the answer; "31 with no competitor" is not,
  because no decision, budget and timing are different problems with different fixes.
- **"Who do we lose to?"** `competitors.losses_by_competitor`: the deals whose main reason was each
  competitor, by name, beside how often it was mentioned on lost and won deals and what its Brain file
  counts. The most mentioned competitor is often not the one you lose to. Where a row carries a
  `brain_note`, propose an update to that competitor's Brain file with the loss count and the quotes
  (`brain { action: "propose" }`).
- **No decision.** `headline.no_decision` is only what the CRM marked. The `no_decision` main reason also
  counts lost deals that stalled, went quiet, or where the buyer chose not to decide. Give its count from
  `primary_reasons.split`.
- **"What do customers complain about, or object to, most?"** Not a loss read. Count first:
  `metrics { kind: "complaints" }` gives each complaint theme with how many distinct customers raised it,
  or count by theme in `root_sql.facts` with `sql` (`count(distinct account_id)`, grouped by `theme_name`
  when the facts view has it). Read transcripts only to quote.

## How to think about it

- **What good looks like.** For each closed deal: the main reason (and up to two more), the competitor if
  one won, whether the CRM's reason agrees, Proven, Likely or Hunch, and the quote with its source. Across deals:
  why you win, why you lose, where the CRM is wrong, three things to change.
- **Judge evidence strictly.** Proven: the buyer said it, or two sources show it. Likely: Root inferred it
  from the buyer's own words across the deal (`evidence: inferred`). A rep's note or the CRM field alone is
  a Hunch. No evidence at all: "Not enough evidence", never a guessed reason.
- **No record, no reason.** `taxonomy.no_evidence` counts the deals with no conversation or fact on
  record: no cause can be read for them, not even a missing decision-maker. Say how many, and that calls
  and email on those accounts would show why. Never spread them across the causes.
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
Then keep it as a report: `brain { action: "report", kind: "win-loss", title, text }`, and propose updates to Win/loss domain memory: `brain { action: "propose", path: "brain/domains/win-loss/state.md" }` for the new win/loss baseline, `brain/domains/win-loss/decisions.md` only for decisions the person confirmed, and `brain/domains/win-loss/hearing.md` for recurring buyer loss themes.

0. Domain memory: `brain { action: "domain", domain: "win-loss" }` to read the last baseline, open decisions and method nodes before pulling closed deals.
1. Check the CRM first and confirm it with the person: which pipelines, what counts as won and lost, how
   many closed deals and how many have a reason filled. `sql` over `root_sql.deals` answers it (for example
   `select pipeline_id, stage, count(*), count(lost_reason) from deals where stage in ('closed_won', 'closed_lost') group by 1, 2`),
   or your own CRM connector.
2. `metrics { kind: "win_loss", months: 12 }` (or the quarter): the closed cohort, the numbers, each
   deal's main reason (the deals list and `primary_reasons`) and who you lose to by name
   (`competitors.losses_by_competitor`). Start your table from that deals list: the main reason, quote, source and
   CRM verdict are already there. Use its numbers as they come; do no arithmetic on them.
   To count or link anything else buyers said across deals, `sql` over `root_sql.facts` (one row per fact with its deal and
   `deal_outcome`), for example `select category, count(distinct deal_id) from facts where deal_outcome = 'lost' and side = 'them' group by 1`.
3. The deals: `find { kind: "deals" }` with `filters: { status: "won" }` and again with `status: "lost"`.
   Skip deals already in your previous table.
4. For each deal, `brief { focus: "<deal id>", intent: "account_review" }`, then its calls and emails
   with `conversations { account: "<account id>" }`. Open the last two or three with `ref` and `find` for
   the buyer's exact words. `search` across calls and emails finds a reason said in other words ("went
   with the incumbent", "budget moved").
5. `brain { action: "list", folder: "competitors" }` and `brain { action: "list", folder: "objections" }`,
   so a competitor or an objection carries the team's own name for it.
6. Write the table (Deal, Account, Outcome, Amount, Closed, Main reason, Other reasons, Competitor, CRM
   reason, Agrees, Proven, Likely or Hunch, Quote, Source), then the report: why you win, why you lose, where the
   CRM is wrong, three things to change. A reason worth keeping for the team (a new competitor, an
   objection that cost deals) can go into the GTM Brain as a suggestion with `brain { action: "propose" }`.

## What this skill does not do

- Open deals: use Pipeline review or Forecast.
- The objections raised along the way: use Objections.
- Define the ICP from wins and losses: use ICP review.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. Win rate by
segment or source as bars (name which win rate); the reasons won and lost as two ranked lists with how
many deals each; a quote from a buyer next to each top reason. Where your host cannot draw, use a table.
