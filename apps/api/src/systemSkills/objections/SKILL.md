---
name: Objections
domain: win-loss
order: 8
match: [objection, objections, pushback, push back, pushed back, concern, concerns, hesitation, too expensive, price objection, security objection, privacy objection, handle objections, objection handling, objection playbook, objection handbook, what buyers worry about, why buyers say no]
description: Help a team see and answer what buyers push back on, from what was actually said on calls and in emails. Covers a one-off answer to "what are buyers pushing back on", an objections view you write in your own host (top objections, what is new or rising, accounts, the best quotes, deals stuck on each), the GTM Brain's Objections kept current (what buyers say, the answer that worked, proof, what not to say), and Likely objections for the next meeting. Needs recorded calls or emails. Use for "help me with objections", "what objections do we get", "how should we answer the security pushback", "build an objection handbook", "why do buyers hesitate", "track objections", or any question about pushback. Do NOT use for why deals were won or lost overall (use Win/loss) or to coach one rep from their calls (use Coach reps from their calls).
---

# Objections

What buyers push back on, how often, and the answer that actually moved the deal. Objections are already
in Root memory: every call and email read files each pushback as a fact (with the buyer's words and
where it was said), grouped by topic (Security, Pricing, Timing). Nothing new has to be collected. The
work is reading them well and putting the answers where reps use them.

## What this skill needs

**Data**

- Recorded calls and emails with prospects and customers: the buyer's own words. This skill is nothing
  without them.
- CRM deals and their stages, to see what happened after an answer (did the deal move). From Root's
  synced CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- Win/loss domain memory and method nodes: `brain { action: "domain", domain: "win-loss" }` reads the domain baseline, decisions, recurring buyer themes and method nodes in one call; open `brain { action: "node", id: "win-loss/buyer-objections" }` for how objections are counted and graded.
- The GTM Brain's Objections (brain/objections/) and BRAIN.md, the one place answers are kept.

**Root tools:** `whoami`, `search`, `conversations`, `find`, `brief`, `brain`, `sql`.

**Check before you run.** Call `whoami` first. It says whether Root has a note-taker, an email account
and a CRM connected.

- No note-taker and no email: stop. Tell the person objections come only from what buyers said, so
  there is nothing to read yet, and to connect a note-taker and email in Root (Settings > Integrations).
  Without them you can only read what the GTM Brain already holds in brain/objections/ and show it.
- Calls but no email (or the other way): say which half is missing and go on; counts will be low.
- No CRM in Root and no CRM connector of your own: you can still list objections and quotes, but not
  judge which answer worked by what the deal did next. Say so, and mark every answer Hunch.

## The GTM Brain holds the answers

The GTM Brain's objection files are the team's one source of truth for each objection and the response
that works: one markdown file per objection in brain/objections/. Read `brain { action: "read" }` first
(brain/BRAIN.md: how the brain is organised and the rules for the team), then `brain { action: "list", folder: "objections" }`
and open the files you need (`brain { action: "file", path: "<path>" }`), following their links to the
personas who raise each objection and the competitors behind it. A new or rising objection, or an answer
that moved a deal, goes in as a suggested diff with the buyer's words and the source label
(`brain { action: "propose", section: "objections", title, fields, links, evidence }`); the user accepts it.
Search first (`brain { action: "search", q: "<their words>" }` or the folder's list): when a file already
covers the same worry in other words, propose to that file (`path`), with the buyer's words as a quote
and the new phrasing under `fields.phrasings`, not a new file. The brain checks by meaning too and adds
a lookalike to the existing file. When the folder already has near-duplicates,
`brain { action: "tidy", folder: "objections" }` suggests merging each group into one file named by its
theme; the user accepts each merge. The brief's Likely objections and the call coaching read there.
There is no separate objection page: never write objections to a page or a document of your own as the
source, or the page and the brain drift apart. A view you write in your own host is a read of the brain
and of memory, not a second copy to keep.

## How to think about it

- **An objection is a buyer's.** A prospect or a customer pushing back on buying from you. A co-founder
  disagreeing about equity, a partner's view of a product name or an advisor's opinion is not one, however
  it was worded. Keep to calls and emails with prospects and customers (`relationship: "prospect"` or
  `"customer"`), so every count agrees.
- **An objection is a topic, said in many words.** "Our data can't leave the EU", "who hosts this?" and
  "legal will ask about SOC 2" are one objection: data and security. Count accounts, not mentions: one
  account raising it five times is one account with a big worry, not five objections.
- **Counts come from `sql` over `root_sql.facts`.** One row per fact, with its account, deal and when it was
  said: `select label, count(distinct account_id) from facts where category = 'objection' and side = 'them' and said_at >= date_trunc('quarter', now()) group by 1`.
  When the facts view has `theme_name`, group by it instead of `label`: facts that say the same thing in
  different words share a theme.
- **Count first, read after.** For "what do buyers object to most" or "what do customers complain about
  most", count first: `metrics { kind: "complaints" }` for complaints, the count above for objections.
  Read transcripts only to pick the quote, never to do the counting.
- **One file per objection, named by its theme.** Title a file by the underlying theme in the buyer's
  terms ("Price", "Data privacy", "No proof yet", "Unclear outcome", "We can do this with tools we
  have"), never by one buyer's sentence. "Why not just point Claude at our files" and "Copilot already
  searches our files" are one file: the same answer handles both. Their words go inside, as quotes under
  What they say.
- **What good looks like.** For each objection: what buyers say (their words), the answer that worked,
  the proof to use (a customer, a document, a number), and what not to say. Short enough to read in the
  minute before a call.
- **Judge an answer by what happened next, never by how it sounded.** Proven: after the answer the buyer
  agreed to a next step on the call, the objection never came back on a later call, or the deal moved
  forward. Hunch: it sounded good, or a rep says it works, but the evidence doesn't show it yet. Say which.
  An answer that was given and the deal still stalled is a lesson, not a best practice.
- **Rising and new matter more than big.** The biggest objection is usually known. One that is new this
  quarter, or doubled, is the signal: a competitor's pitch, a market change, a product gap.
- **Common mistakes.** Treating the CRM's lost reason as the objection (it's a dropdown picked on the way
  out). Inventing an answer the team never gave. Mixing what buyers said with what reps said about them.
  One quote turned into a pattern. Answers nobody updates, so reps stop trusting them.
- **Quotes are exact.** A quote is the buyer's words from the transcript or email, with who said it,
  when and where. No words found: drop the quote, never paraphrase into quote marks.

## What you can set up

- **A one-off answer.** "What did buyers push back on this quarter?" Right when they want to know now,
  or before deciding on anything else.
- **An objections view.** Written by you in your own host (an artifact, a canvas or markdown): top
  objections, what is rising or new, accounts per objection, the two best quotes each, deals stuck on each.
  Right when a leader wants to see objections move. Rebuild it from memory each time it is asked for;
  it is never saved into Root.
- **The GTM Brain's Objections, kept current.** Reread the quarter's objections and propose updates to
  each file: the response that worked (proven or hunch), what buyers say, proof, what not to say. Right
  when reps need answers, and it is the handbook the call coaching compares reps with. An admin accepts
  the suggestions in the GTM Brain. To do it monthly, the person schedules it in their own agent (for
  example a Claude Code scheduled task with the prompt "Update our objections in the GTM Brain with the
  Objections skill").
- **Likely objections for the next meeting.** What this account raised before (with the date and the
  quote) and what similar accounts raise, each with the GTM Brain's answer. The Pre-meeting brief skill
  adds this section to every brief.

Start with the GTM Brain's Objections when nothing exists yet: the view and the brief get better once
answers exist.

When the person is exploring, read their objections first (`search { q: "objection" }` and
`conversations { tags: ["signal:objection"] }`), then suggest two or three of these, each tied to
what you found: "You had 14 privacy objections this quarter, up from 5. I can propose the answer that
worked for each into your GTM Brain, and add likely objections to your pre-meeting briefs."

## How to build each

You do the work yourself and write the result in your own host. What the team should know for good goes
to the GTM Brain as suggestions a person accepts; the board itself can be kept as a report with
`brain { action: "report", kind: "objections", title, text }`.

### A one-off answer

1. `search { q: "<topic or objection>" }`: the facts and passages where buyers pushed back, by topic,
   with who it came from. Plain words ("security", "too expensive").
2. `conversations { tags: ["signal:objection"], relationship: "prospect", since: "<date>" }` (and again
   with `relationship: "customer"`): the calls and emails where buyers pushed back. Leave out internal,
   partner and network calls. Open the two or three that matter with
   `conversations { ref: "<source ref>", find: "<their words>" }` for exact quotes.
3. For what happened next, `find { kind: "deals" }` with `filters: { account: "<domain>" }` and the next
   conversation on the account, or `brief { focus: "<deal id>", intent: "account_review" }`.
4. Answer in a few lines: the top three objections with accounts per objection, one quote each with its
   source, and the one that is new or rising. Offer one of the setups above that fits.

### An objections view

- Read the same way as the one-off answer, over the period they name (a quarter by default), and the
  GTM Brain's answer for each objection from brain/objections/.
- Lay it out: top objections by accounts, rising and new (against the period before), accounts per
  objection, the two best quotes each with sources, and the open deals stuck on each.
- Write it as an artifact, canvas or markdown in your own host. Each time they ask again, read memory
  again; never keep a stale copy as the truth.

### The GTM Brain's Objections, kept current

1. `brain { action: "read" }`, then `brain { action: "list", folder: "objections" }` and the files.
2. Read the quarter's objections as in the one-off answer, and what happened next on each deal.
3. For each objection, `brain { action: "search", q: "<their words>" }` first. Then
   `brain { action: "propose", section: "objections", title, fields, links, evidence }` for a new one, or
   with `path` to update an existing file: the response that worked (Proven or Hunch, and the evidence),
   how often it was raised and its trend, what buyers say with two quotes and their sources, proof to
   use, what not to say.
4. Quality: answers come only from what reps actually said and what happened next; none found means
   "No answer has worked yet", never an invented one. An objection that went quiet stays in the brain.
5. Tell the person what you proposed and that an admin accepts it in the GTM Brain.

### Likely objections for the next meeting

- The Pre-meeting brief skill ends each brief with a short "Likely objections" section when memory has
  objections for the meeting's account or similar accounts, each with the GTM Brain's answer when it
  has one. No objections: no section.
- For one account now: `conversations { account: "<account id>", tags: ["signal:objection"] }`, then the
  matching files in brain/objections/.

## What this skill does not do

- Explain why deals were won or lost overall: use Win/loss.
- Count what existing customers complain about (slow setup, a bug): `metrics { kind: "complaints" }` gives each
  complaint theme with how many distinct customers raised it this quarter.
- Coach one rep on how they handled objections on their calls: use Coach reps from their calls (it reads
  the GTM Brain's Objections to compare).
- Add a new database or table for objections: memory already holds them.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. The
objections ranked as bars by how often they came up, each with the answer that worked and a buyer quote;
a line over time only when the counts are from metrics. Where your host cannot draw, use a table.
