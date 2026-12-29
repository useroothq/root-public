---
name: Deals going quiet
domain: pipeline
order: 13
match: [going quiet, gone quiet, went quiet, go quiet, quiet deals, stalled deals, stale deals, deals stalling, no reply, ghosted, ghosting, not responding]
description: Find the open deals that have gone quiet (nothing on the deal for longer than the team's quiet threshold, 21 days unless the team set another), each with the last real conversation, the buyer's last words and one suggested next step, in a Quiet deals table you write in your own host. One list now, or every morning on a schedule in your own agent. Nothing is sent unless asked. Use for "which deals went quiet", "who ghosted us", "stalled deals", "deals with no reply", "set up a quiet deals check". Do NOT use for the whole pipeline (use Pipeline review), for the quarter's number (use Forecast), or to write the nudge itself without the list (draft it directly).
---

# Deals going quiet

A deal rarely dies on a no. It dies in silence. This job finds the open deals where the buyer stopped
answering, while there is still time to do something.

## What this skill needs

**Data**

- Open CRM deals: account, owner, stage, amount. From Root's synced CRM, or from your own CRM connector
  (HubSpot or Salesforce) when Root has none.
- Emails, calls and meetings on those deals, with who sent what. Quiet is about the buyer's side, so this
  is the core of the job.
- Calendar, so a meeting already booked does not count as quiet.
- Pipeline domain memory and method node: `brain { action: "domain", domain: "pipeline" }` for the team's baseline and decisions, and `brain { action: "node", id: "pipeline/quiet-deals" }` for the quiet-deal method and limits.
- The reps' notes on the deal (HubSpot notes, when Root reads the CRM's activity), where a paused deal's
  plan is often written ("budget frozen until April, call booked for 3 April").

**Root tools:** `whoami`, `find`, `brief`, `conversations`, `sql`, `brain`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: use your own CRM connector if you have one (open deals with account and owner).
  Neither: stop and tell the person to connect HubSpot in Root (Settings > Integrations) or
  to give you a CRM connector.
- No email or calls: say so before you start. Without them the list is thin: you can only use the CRM's
  last activity date, which counts the rep's own emails and notes as activity and cannot quote the buyer.
  Tell them to connect email and a note-taker in Root (Settings > Integrations) for the buyer's side.

## How to think about it

- **One number for quiet.** An open deal is quiet when nothing has happened on it for longer than the
  team's `quiet_after_days` (21 by default, set in `brain/METRICS.md`). A deal never touched counts from
  the day it opened. `find` marks every open deal with `quiet` and `days_quiet` on that rule, and
  `metrics` serves the definition. Never use another number of days: the audit, the reports and this
  list must agree.
- **Then read the buyer's side.** A rep's three unanswered emails keep a deal off the quiet list, but the
  buyer is still silent. Name those deals too, as "rep chasing, no reply", with the date of the buyer's
  last word. That is a note on the row, not a second threshold.
- **What good looks like.** Per deal: days quiet, what last happened and when, the buyer's last words with
  the source, and one concrete next step that fits that last conversation.
- **A plan is any agreed next step dated ahead.** A meeting on the calendar, a next step agreed in a
  call or an email with a due date, or a dated step in a rep's note on the deal ("reconnect in April;
  call booked for 3 April"). A deliberate pause with a date is a plan, not silence. `find` gives every
  open deal its `plan` (`{ text, date, source, source_ref }`, the soonest one ahead, `source` meeting,
  step or note); trust it. Never call a deal "no plan" or "none on record" while `plan` is set: name
  the plan and its date instead. When the person asks for deals quiet AND with no plan, leave the ones
  with a `plan` out of that list (mention them below it as "paused, with a date", if useful).
- **A CRM next step alone is not a plan.** The `next_step` field a rep typed in the CRM does not take a
  quiet deal off the list, least of all one set before the deal went quiet (`next_step_at` older than
  the last activity, or no date): quote it on the row. A dated step in the rep's note on the deal is
  different: that is the `plan`, already read for you. Before you write "no plan", read the deal's
  notes and last conversations (`conversations`, `brief`) for a dated step `plan` may have missed.
- **Two deals at one account keep their own clocks.** When an account has several open deals with
  different buying teams, a person's activity counts for the deal they are on (`last_activity_basis:
  "deal"`); `find` already splits it. Never call one deal quiet because the account's other deal is
  where the talking happens, or busy because of it.
- **Common mistakes.** Counting internal notes as activity. Listing deals that are paused on purpose (a
  `plan` ahead, or the last call said "talk in March"): those get the date, not a nudge. Suggesting
  "check in" as a next step.

## What you can set up

- **One list now.** Right for "which deals went quiet".
- **Every morning.** The same list on a schedule in the person's own agent (for example a Claude Code
  scheduled task at 08:00 with the prompt "Find the deals going quiet with the Deals going quiet skill").
  Each run keeps its table as a file, so a deal shows once until someone clears it.
- **A nudge draft per deal.** Only when asked. Drafts wait for the owner: never send one yourself.

## How to build each

You do the work yourself and write the Quiet deals table in your own host (an artifact, a canvas or
markdown). Then keep it as a report: `brain { action: "report", kind: "pipeline-risk", title, text }`.

1. The open deals: `find { kind: "deals" }` with `filters: { status: "open" }`. Each carries `quiet`,
   `days_quiet`, `last_activity_at` (with `last_activity_basis`: the deal's own activity, its people's,
   or its account's) and `plan`. The ones with `quiet: true` are the list; those with a `plan` are
   paused, with the plan's date. With your own CRM connector instead, use its
   last activity date against the same `quiet_after_days`.
2. The deals not quiet whose recent activity may be only ours: the ones with the fewest days quiet are
   not the concern; look at those close to the threshold, and check their last conversation in step 3.
3. For each candidate, `conversations { account: "<account id>" }`: find the buyer's last reply or meeting,
   and any meeting already booked. Open the last one with `ref` and `find` for the buyer's last words.
   `brief { focus: "<deal id>", intent: "follow_up" }` gives the deal's state and what was promised.
4. Read your previous run's table, when you have one, and leave out the deals someone cleared.
5. Write the table: Deal, Account, Owner, Stage, Amount, Days quiet, Last touch, Quote, Source, Plan,
   Next step. Only open deals. Days quiet is the `days_quiet` Root gave; the quote is the buyer's last
   words. A deal never touched says so instead of a quote. Plan is the `plan`'s date and text with its
   source, or "none" only when `plan` is null and the deal's notes and conversations hold no dated step.
   A deal paused on purpose gets its date, not a nudge.
6. Nudges only when asked: draft each in the person's voice with `brief { focus: "<deal id>", intent: "follow_up" }`,
   and leave it for the owner to send.

## What this skill does not do

- Review the whole pipeline: use Pipeline review.
- Forecast the quarter: use Forecast.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. A table of
the quiet deals, longest silence first, with days quiet as a bar in each row, the amount, the last
conversation and the next step. Where your host cannot draw, use a table.
