---
name: Keep the CRM clean
domain: crm-data
order: 7
match: [crm clean, clean the crm, clean up the crm, crm hygiene, clean up hubspot, stale fields, missing next steps, close dates in the past, duplicate accounts, crm data]
description: Scan the open deals and accounts for stale or missing fields, then propose each fix as old value to new value with the quote from a call or email that proves it. Covers missing next steps, close dates in the past, a stage that doesn't match what the buyer said, empty amounts and suspected duplicates. The structural checks run on CRM data alone; the proposed values need calls or emails. Nothing is written until a person approves, and then only through your own CRM connector. Use for "clean up the CRM", "CRM hygiene", "which deals have no next step", "fix my close dates", "is my pipeline data right", "update stages from the calls", "find duplicate accounts", or as a weekly run scheduled in your own agent. Do NOT use for job titles, phones or ICP scores on contacts (the CRM hygiene run already proposes those), for scoring accounts (use Score accounts), or for a pipeline review or forecast.
---

# Keep the CRM clean

A review list of fixes for the open pipeline, each one with the evidence behind it: the field, its old
value, the new value, and the buyer's words that justify the change. Forecasts, reports and every agent
read these fields, so a past close date or a stage nobody updated quietly misleads all of them.

## What this skill needs

**Data**

- CRM deals and accounts: stage, amount, close date, owner, next step, and stage history. From Root's
  synced CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- Calls and emails on those deals: the buyer's words that prove each new value.
- A CRM connector of your own with write access, only if the person wants approved fixes written. Root
  never writes to the CRM for this skill.
- Data and CRM domain memory and method nodes: `brain { action: "domain", domain: "crm-data" }` reads where the team stands (`brain/domains/crm-data/state.md`), confirmed hygiene rules (`brain/domains/crm-data/decisions.md`), recurring CRM issues (`brain/domains/crm-data/hearing.md`), and the list of Data and CRM method nodes in one call. Open any node with `brain { action: "node", id: "crm-data/evidence-backed-cleanup" }` for the cleanup rules.
- The GTM Brain's HOW-WE-SELL.md, for the team's own rules (which fixes may go through, what a next
  step must look like).

**Root tools:** `whoami`, `metrics`, `find`, `brief`, `conversations`, `sql`,
`brain`, `record`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected. Then check whether you have a CRM connector of your own, and whether it can write.

- No CRM in Root and no CRM connector: stop. Tell the person to connect HubSpot in Root
  (Settings > Integrations) or to give you a CRM connector. There is nothing to clean.
- No calls and no email: say so, then go on. The structural checks work on CRM data alone (past close
  dates, missing next steps, empty amounts, duplicates, stages that skipped steps), but without the
  buyer's words every item is a question for the owner, never a proposed value. Tell them to connect a
  note-taker and email in Root (Settings > Integrations) to get fixes with evidence.
- No CRM connector that can write: the review list is the result. The owner makes each change in the
  CRM.

## How to think about it

No quote, no fix. Every proposed value comes from something a buyer or rep said or wrote, quoted and
dated. When the calls don't show the right value, the item says what's wrong and asks the owner; it
never fills in a guess, because a guessed value in the CRM looks exactly like a real one.

- **What good looks like.** A short list of fixes, each with the field, the old value, the new value and
  the buyer's words that prove it. A person approves before anything changes.
- **Common mistakes.** Filling a guess. Proposing what the CRM hygiene run already proposes. Writing to
  the CRM without approval of each item because the user said "just fix it".

## What you can set up

- **A cleanup now.** Right for "clean up my CRM" before a forecast or a board meeting.
- **Every Monday.** The same review list, from a run scheduled in the person's own agent (for example a
  Claude Code scheduled task with the prompt "Clean up the CRM with the Keep the CRM clean skill"). It
  waits for approval.
- **Never a silent write.** Fixes wait for a person, even on a schedule.

## How to build each

### A cleanup now

#### Before you start

- **Know what the CRM hygiene run already covers, and leave it to it.** Root's CRM hygiene run
  (Settings, CRM sync, daily or weekly) already compares contact fields with what was learned (job
  title, company, phone, and fills seniority, industry, employee count and LinkedIn when empty), enriches
  and scores contacts nobody created in Root, and proposes writing the ICP score back. Those proposals
  wait in its own review. Don't propose them again here: two proposals for one field get approved twice
  or contradict each other.
- **Read the team's rules.** `skills` guidelines and `brain { action: "search", q: "next step" }` say
  what a good next step is and which fix kinds the team lets through without asking each time (for
  example "fill missing next steps from the last call"). Even those you write only with a quote, and only
  through your own CRM connector. No such rule means every fix waits for approval.
- **Settle the scope.** All open deals by default; one owner's book, one pipeline or one stage when the
  person says so. `whoami` says whose book you can see.

#### Steps

0. **Read Data and CRM domain memory.** `brain { action: "domain", domain: "crm-data" }` to see the last hygiene baseline, confirmed cleanup decisions and method nodes. After presenting the cleanup list, propose updates with `evidence: { note: "<cleanup date or confirmed by person>" }` to `brain/domains/crm-data/state.md` (new counts and what improved) and `brain/domains/crm-data/decisions.md` (only rules the person confirmed). When cleanup also confirms account ownership or routing rules for unowned records, propose them to `brain/domains/ownership/state.md` and `brain/domains/ownership/decisions.md`.
1. **Run the structural checks.** `metrics { kind: "audit", area: "data_hygiene" }` and
   `metrics { kind: "audit", area: "pipeline" }`: each check with how many records fail, a red, yellow
   or green, and sample records, all computed in code. Use those numbers; don't count again. Checks that
   say not_assessed could not run: say so, never fill them in. When the audit asks interview questions
   (`interview.questions`), ask the person and send their answers with `metrics { kind: "audit", answers }`.
   `metrics { kind: "crm_coverage" }` adds what the CRM never heard: unlogged calls, open commitments,
   close dates moved twice, deals gone quiet.
2. **Build the list.** `find { kind: "deals" }` with `filters: { status: "open" }` and `sort: "close_date"`,
   with `owner` or `pipeline` when scoped, paged through to the end (or your own CRM connector).
   `brief { focus: "<deal id>" }` for each deal gives its stage, amount, close date, owner and people.
   For counts across the whole CRM, `sql` over root_sql.deals and root_sql.deal_stage_history.
3. **Check each deal for the five gaps.**
   - **Missing next step**: no next step on the deal in the CRM and none on the latest call card
     (`conversations { account: "<account id>", limit: 3 }`).
   - **Close date in the past**: the deal is open but its close date has gone by.
   - **Stage against what the buyer said**: `conversations { account: "<account id>", since: "<date>" }` and
     `conversations { search: "<timing words>" }` for timing, budget and decision words ("next quarter", "signed", "on hold", "went with").
     A deal in negotiation whose buyer said "not this year" is wrong; so is one in discovery that already
     has a signed order form.
   - **Empty amount**: no amount, or a number the buyer has since changed on a call.
   - **Suspected duplicates**: two accounts with the same domain or near-identical names
     (`find { kind: "accounts" }` with a name `search`), or two open deals on one account for the same
     thing. Flag them; merging is a person's call in the CRM.
4. **Find the evidence for each gap.** Read the exact words with
   `conversations { ref: "<source ref>", find: "<their words>" }`. The
   newest statement wins: a buyer who said "end of March" in January and "June" last week means June.
   Keep the quote short, with who said it and when. No quote found: the item becomes a question for the
   deal owner, not a fix.
5. **Write the review list** (format below), most important first: past close dates and wrong stages on
   the largest deals lead, because those distort the forecast most.
6. **Write what is approved.** When the person approves items (all, some, or "only the close dates"),
   write each through your own CRM connector, if it can write. Fix kinds the team's rules let through go
   the same way, and are listed as done. No connector that can write: hand the approved list to the
   owners to change in the CRM. Then `record` the quote as a fact on the account (for example a moved
   date as `{ kind: "state", property: "deal.close_date" }` with the quote), so the evidence stays with
   the account. A missing next step that the calls don't answer becomes a question for the owner, not an
   invented step.

#### Output

A review list, in your own host (chat, an artifact or markdown): the top ten in full, then the rest as
one line each. Over about 30 items, say so and offer to split it by owner, so each owner gets only their
own deals.

```
CRM review: <scope>, <date> · <n> fixes proposed · <n> questions for owners · <n> applied automatically

| Deal (owner) | Field | Old → New | Evidence |
| Harborline, Platform renewal (Dana) | Close date | 2026-10-31 → 2026-12-15 | "We won't get budget sign-off before mid-December." Priya, CFO, call 2026-11-12 |
| Fernpoint, Pilot (Tom) | Next step | empty → ask Tom | No next step on the last two calls (2026-11-03, 2026-11-10) |
| Lumen Labs and Lumen Labs Inc | Duplicate | two accounts, lumenlabs.example | Same domain, both with open deals |
```

Then one line: "Approve all, approve by number, or tell me which kinds to skip." Items already handled
by the CRM hygiene run don't appear; say how many it has waiting if the person asks.

#### After the run

Say what was written and where, what was left as a question for an owner, and what couldn't be
written. Offer one next move: a weekly run scheduled in their own agent, or, when missing next steps were
the biggest gap, a rule that every meeting ends with a dated next step, proposed into the GTM Brain's
HOW-WE-SELL.md (`brain { action: "propose", section: "how-we-sell", title, body, evidence }`) for an
admin to accept.

### Every Monday

The same steps as A cleanup now, run from a scheduled task in the person's own agent. Keep each week's
list (a dated file) and open last week's at the start: say which items were fixed, which are still open,
and what is new. The audit's `since_last_reading` says what improved and slipped in the checks. The
scheduled run never writes to the CRM: fixes wait for a person.

## What this skill does not do

- Write anything without approval, beyond the fix kinds the team's rules allow.
- Propose contact job titles, companies, phones or ICP scores: the CRM hygiene run does.
- Merge duplicates: it flags them; a person merges in the CRM.
- Score or tier accounts: use Score accounts.
- Review or forecast the pipeline: this fixes the data a review reads.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. Each problem
as a tile with how many records it touches, worst first; the top ten as rows with what to change and the
evidence behind it. Where your host cannot draw, use a table.
