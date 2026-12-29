---
name: Score accounts
domain: icp
order: 3
description: Score accounts and people against the workspace's ICP and sort them into tiers, each with the reason. Root's scoring model learns from every won and lost deal; the score is written onto the record in Root, so every agent works the same list in the same order. To change how accounts score, change the ICP in the GTM Brain, never a model of your own. Use when someone asks to score, rescore, tier, rank, grade, qualify, prioritise or triage accounts, leads or a list; "score my accounts", "which accounts fit our ICP", "tier my pipeline", "rank these leads", "who should we go after first", "re-score after the ICP change". Needs an ICP; to define or refresh the ICP itself, use ICP review first.
---

# Score accounts

Put a number and a reason on every account, so the team and every agent work the same list in the same
order. Root's scoring model gives each account an ICP fit from 0 to 100, a tier (Tier 1, 2, 3 or Not a
fit), what's still unknown, and a suggested play. The model retrains on every won and lost deal and
suggests new signals every night, so the score follows what actually closes. It is written onto the
record, so every agent reads the same number.

There is one way to judge fit: Root's model, from the ICP. Never build categories, rules or a fit
number of your own next to it. When the person wants accounts to score differently, the change goes
into the ICP (see "When the scores look wrong").

## What this skill needs

**Data**

- ICP domain memory and method node: `brain { action: "domain", domain: "icp" }` for confirmed ICP decisions and `brain { action: "node", id: "icp/account-scoring" }` for scoring rules and limits.
- The ICP in the GTM Brain (brain/icp/core.md and its segments). Without an ICP, scoring scores against
  nothing.
- The accounts and people to score: from Root's synced CRM, a list the person pastes (domains, emails,
  LinkedIn URLs), or your own CRM connector (HubSpot or Salesforce) when Root has no CRM.

**Root tools:** `whoami`, `brain`, `find`, `brief`, `score`, `record`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected, and whether the workspace is scored by Root's model or by its own scorer.

- No ICP in the brain: stop and offer ICP review.
- No CRM in Root: score a pasted list, or the accounts your own CRM connector returns, with
  `score { leads }` (scored inline, nothing written). Neither: ask for the list, or tell them to connect
  HubSpot in Root (Settings > Integrations).
- No calls or emails: scoring still works; the pain and intent layers come back thinner, with what's
  missing. Say so.

## Core principles

- **Unknown is not zero.** When the data can't say, the answer is "unknown" with what's missing, never a
  low score or a guessed tier. A guessed value looks exactly like a real one and quietly misleads
  everyone downstream.
- **Every score carries its reason.** One line, from the record or a call: "Series B, 140 people, RevOps
  lead on two calls". A score nobody can explain gets ignored.
- **The model is the source of truth for fit.** Don't invent your own fit number, tier or category next
  to Root's. If the person disagrees with scores, the fix is the ICP, not a second score.

## Before you start

1. Read the ICP: `brain { action: "file", path: "brain/icp/core.md" }`, then the segment and persona
   files (`brain { action: "list", folder: "icp" }`, then `personas`): they explain the disqualifiers
   and personas, so your reasons can use the same words.
2. With an external scorer (`whoami` says so), you write scores with `score { scorer, scores }`; never
   switch the scorer yourself, that's an operator's decision.
3. Settle the scope with the person in one question if it isn't clear: all accounts, the open pipeline,
   one owner's book, a stage, or a list they pasted.

## Score against the ICP

1. **Build the list.** `find { kind: "accounts", filters }`, adding `include_all: true` to the filters
   when they mean every account, and page through it all. For a pasted list (domains, emails, LinkedIn
   URLs), use those.
2. **Score in batches.** `score { identifiers }`, up to 100 per call; loop until done. Each result has
   fit, tier, intent, layers (fit, pain, intent, ability) with `missing`, and a play.
   - An identifier that comes back `unknown_identifier` isn't in Root. Collect them; offer to add them
     with `record` and score them after.
   - A cold list that should NOT be written into Root (a prospect list from elsewhere, or accounts from
     your own CRM connector): `score { leads }` with `{ job_title, company_type, industry,
     employee_count, headline, ref }` per row, up to 1,000, scored inline and nothing written. Say
     that's what you did.
3. **Check the result before reporting.** Look at the tier distribution. If nearly everything lands in
   one tier, or well-known customers come out Not a fit, something is off: usually the ICP is too
   narrow or the accounts lack the fields it scores on. Say so, with two or three examples, rather than
   presenting a broken ranking as truth.

## When the scores look wrong

The person says an account should rank higher, wants a segment to count more, or wants a new kind of
account excluded. Don't adjust scores by hand and don't keep a list of your own. Change what the model
scores against:

1. Find the ICP file that covers it (`brain { action: "search" }`, then `brain { action: "file" }`).
2. Suggest the change as a diff with the evidence, the accounts and deals behind it:
   `brain { action: "propose" }`. The person accepts it in the GTM Brain.
3. Once accepted, the scorer follows the new ICP. Rescore the accounts it touches and show what moved.

For more than one or two criteria, or "is our ICP right at all", run ICP review instead.

## Output

Reply with a short summary in your own host, in this order:

1. **The counts**: accounts per tier, with Unknown called out.
2. **The top of the list**: the 10 best-fit accounts, each with score, tier and the one-line reason.
3. **Surprises**: accounts that moved most since the last score, customers scoring low, prospects
   scoring high. These are where the ICP or the data needs attention.
4. **What's missing**: the fields most often in `missing`, and how many accounts each would sharpen.
5. **Next**: offer one of: "Want me to draft first touches for the Tier 1 accounts?", or "Refresh the
   ICP first?" (ICP review) when the surprises suggest it.

For more than about 50 accounts, give the full list as a table or file in your host (an artifact, a
spreadsheet, a CSV) rather than pasting it into the reply.

## What this skill does not do

- Classify accounts with categories, rules or a decision model of its own. Fit is Root's model, from
  the ICP.
- Define or change the ICP wholesale: use ICP review.
- Switch the workspace to its own scorer.
- Write scores or tiers into the CRM, or change deal stages, owners or other CRM fields.
- Draft outreach to the accounts it scored.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. The accounts
by tier as a bar per tier, then a table sorted by score, each row with the reasons behind its tier. Where
your host cannot draw, use a table.
