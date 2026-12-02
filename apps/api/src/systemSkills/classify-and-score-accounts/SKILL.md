---
name: Classify and score accounts
order: 3
description: Score accounts and people against the workspace's ICP and sort them into tiers, or classify them with a decision model of the person's own (a segment, a motion, a priority, "worth a founder call"), each with the reason. Scores are written onto the record in Root; a classification is your list, and goes into the CRM only through your own CRM connector when the person asks. Use when someone asks to score, rescore, tier, rank, grade, qualify, prioritise, triage or classify accounts, leads or a list; "score my accounts", "which accounts fit our ICP", "tier my pipeline", "rank these leads", "who should we go after first", "classify these companies by segment", "build a decision model", "re-score after the ICP change". Needs an ICP; to define or refresh the ICP itself, use Build ICP first.
---

# Classify and score accounts

Put a number and a reason on every account, so the team and every agent work the same list in the same
order. Two kinds of job, often together:

- **Score against the ICP.** Root's scoring model gives each account an ICP fit from 0 to 100, a tier
  (Tier 1, 2, 3 or Not a fit), what's still unknown, and a suggested play. The score is written onto the
  record, so every agent reads the same number.
- **Classify with a decision model.** The person's own categories, like segment (SMB, Mid-market,
  Enterprise), motion (Self-serve, Sales-led, Partner), or a yes or no ("worth a founder call"). Each
  account gets a value and a one-line reason.

## What this skill needs

**Data**

- The ICP in the GTM Brain (brain/icp/core.md and its segments). Without an ICP, scoring scores against
  nothing.
- The accounts and people to score: from Root's synced CRM, a list the person pastes (domains, emails,
  LinkedIn URLs), or your own CRM connector (HubSpot or Salesforce) when Root has no CRM.
- For a decision model: the fields its rules read (headcount, industry, region, stage) and, for rules
  about what was said, the calls and emails.

**Root tools:** `whoami`, `brain`, `find`, `context`, `conversations`, `score`, `record`, `sql`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected, and whether the workspace is scored by Root's model or by its own scorer.

- No ICP in the brain: stop and offer Build ICP.
- No CRM in Root: score a pasted list, or the accounts your own CRM connector returns, with
  `score { leads }` (scored inline, nothing written). Neither: ask for the list, or tell them to connect
  HubSpot or Salesforce in Root (Settings > Integrations).
- No calls or emails: scoring and any rule on CRM fields work without them. Rules about what was said
  ("a security review came up", "main pain") can't be decided: each of those comes out Unknown, and say so.

## Core principles

- **Unknown is not zero.** When the data can't say, the answer is "unknown" with what's missing, never a
  low score or a guessed category. A guessed value looks exactly like a real one and quietly misleads
  everyone downstream.
- **Every value carries its reason.** One line, from the record or a call: "Series B, 140 people, RevOps
  lead on two calls". A score nobody can explain gets ignored.
- **The model is the source of truth for fit.** Don't invent your own fit number next to Root's. If
  the person disagrees with scores, the fix is the ICP (Build ICP), not a second score.

## Before you start

1. Read the ICP: `brain { action: "file", path: "brain/icp/core.md" }`, then the segment and persona
   files (`brain { action: "list", folder: "icp" }`, then `personas`): they explain the disqualifiers
   and personas, so your reasons can use the same words.
2. With an external scorer (`whoami` says so), you write scores with `score { scorer, scores }`; never
   switch the scorer yourself, that's an operator's decision.
3. Settle the scope with the person in one question if it isn't clear: all accounts, the open pipeline,
   one owner's book, a stage, or a list they pasted.

## Job 1: Score against the ICP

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

## Job 2: Classify with a decision model

1. **Define the model with the person.** For each category: its name, its values, and the rule that
   decides each value, in plain words. Example:

   | Segment | Rule |
   |---|---|
   | Enterprise | 1,000+ people, or a procurement or security review in calls |
   | Mid-market | 100 to 999 people |
   | SMB | under 100 people |
   | Unknown | headcount missing and nothing in calls |

   Rules must be decidable from data you can read: fields on the record (`context`, or `sql` over
   `root_sql.accounts` and its `properties`) or what was said (`conversations`). Order matters when
   rules overlap: first match wins, and say so. Open `references/decision-models.md` for model
   patterns that work and ones that don't.
2. **Classify.** For each account read what the rules need and decide, with a one-line reason. For many
   accounts, one `sql` query that returns the fields the rules read beats opening each record.
3. **Where it goes.** The classification is your output: a table in your own host (an artifact, a
   canvas or markdown). Root has no field writes from here. When the person wants it in the CRM, write
   it with your own CRM connector, only after they say yes and only into the field they name (propose
   the field, its values and the rule as its description first; adding a field is an admin's call).
   A value that is a fact about the account (a segment, a motion) can also go into Root with
   `record { focus: "<domain>", observations: [{ kind: "state", property: "<model name>", value }] }`,
   so every agent reads it. With an external scorer, a fit number of the person's own goes in with
   `score { scorer, scores }`, never as a second number next to Root's.
4. **Keeping it current.** If they want it rerun as new calls and deals arrive, suggest a schedule in
   their own agent (for example a weekly Claude Code scheduled task: "Rerun the segment model with the
   Classify and score accounts skill"). Keep the model's rules in that prompt or in a skill of their own
   so every run decides the same way.
5. **Spot-check.** Pick five accounts across values and reread them. Wrong ones mean a rule is unclear:
   fix the rule with the person and rerun, don't hand-correct one row.

## Output

Reply with a short summary in your own host, in this order:

1. **The counts**: accounts per tier (or per category value), with Unknown called out.
2. **The top of the list**: the 10 best-fit accounts, each with score, tier and the one-line reason.
3. **Surprises**: accounts that moved most since the last score, customers scoring low, prospects
   scoring high. These are where the ICP or the data needs attention.
4. **What's missing**: the fields most often in `missing`, and how many accounts each would sharpen.
5. **Next**: offer one of: "Want me to draft first touches for the Tier 1 accounts?", or "Refresh the
   ICP first?" (Build ICP) when the surprises suggest it.

For more than about 50 accounts, give the full list as a table or file in your host (an artifact, a
spreadsheet, a CSV) rather than pasting it into the reply.

## What this skill does not do

- Define or change the ICP: use Build ICP.
- Switch the workspace to its own scorer.
- Change deal stages, owners or other CRM fields outside the decision model it was asked to fill.
- Draft outreach to the accounts it scored.
