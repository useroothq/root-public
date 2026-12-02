---
name: Deals going quiet
order: 13
match: [going quiet, gone quiet, went quiet, go quiet, quiet deals, stalled deals, stale deals, deals stalling, no reply, ghosted, ghosting, not responding]
description: Find the open deals where the buyer has gone quiet (no reply or meeting in 14 days by default), each with the last real conversation, the buyer's last words and one suggested next step, in a Quiet deals table you write in your own host. One list now, or every morning on a schedule in your own agent. Nothing is sent unless asked. Use for "which deals went quiet", "who ghosted us", "stalled deals", "deals with no reply", "set up a quiet deals check". Do NOT use for the whole pipeline (use Pipeline review), for the quarter's number (use Forecast), or to write the nudge itself without the list (draft it directly).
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

**Root tools:** `whoami`, `find`, `context`, `conversations`, `sql`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: use your own CRM connector if you have one (open deals with account and owner).
  Neither: stop and tell the person to connect HubSpot or Salesforce in Root (Settings > Integrations) or
  to give you a CRM connector.
- No email or calls: say so before you start. Without them the list is thin: you can only use the CRM's
  last activity date, which counts the rep's own emails and notes as activity and cannot quote the buyer.
  Tell them to connect email and a note-taker in Root (Settings > Integrations) for the buyer's side.

## How to think about it

- **Quiet means the buyer, not the rep.** No reply or meeting from the buyer's side in 14 days (or the
  number the team uses). A rep's three unanswered emails make it quieter, not active.
- **What good looks like.** Per deal: days quiet, what last happened and when, the buyer's last words with
  the source, and one concrete next step that fits that last conversation.
- **Common mistakes.** Counting internal notes as activity. Flagging deals that are paused on purpose (the
  last call said "talk in March"): those get the date, not a nudge. Suggesting "check in" as a next step.

## What you can set up

- **One list now.** Right for "which deals went quiet".
- **Every morning.** The same list on a schedule in the person's own agent (for example a Claude Code
  scheduled task at 08:00 with the prompt "Find the deals going quiet with the Deals going quiet skill").
  Each run keeps its table as a file, so a deal shows once until someone clears it.
- **A nudge draft per deal.** Only when asked. Drafts wait for the owner: never send one yourself.

## How to build each

You do the work yourself and write the Quiet deals table in your own host (an artifact, a canvas or
markdown). Nothing is saved into Root.

1. The open deals: `find { kind: "deals" }` with `filters: { status: "open" }` (or your own CRM connector).
2. The accounts with no recent activity: `find { kind: "accounts" }` with
   `filters: { last_activity_before: "14d", has_open_deal: true }`. This is a first cut; the activity may
   be the rep's.
3. For each candidate, `conversations { account: "<account id>" }`: find the buyer's last reply or meeting,
   and any meeting already booked. Open the last one with `ref` and `find` for the buyer's last words.
   `context { focus: "<deal id>", intent: "follow_up" }` gives the deal's state and what was promised.
4. Read your previous run's table, when you have one, and leave out the deals someone cleared.
5. Write the table: Deal, Account, Owner, Stage, Amount, Days quiet, Last touch, Quote, Source, Next step.
   Only open deals; every row's quiet days come from a real last conversation, quoted. A deal paused on
   purpose gets its date, not a nudge.
6. Nudges only when asked: draft each in the person's voice with `context { focus: "<deal id>", intent: "follow_up" }`,
   and leave it for the owner to send.

## What this skill does not do

- Review the whole pipeline: use Pipeline review.
- Forecast the quarter: use Forecast.
