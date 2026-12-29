---
name: GTM audit
domain: operating-model
order: 14
match: [gtm audit, revops audit, crm audit, audit my pipeline, audit our go-to-market, scorecard, roadmap, what to fix first, readout, leadership deck, health check, how healthy is our revenue]
description: Run the full GTM audit: every area of the revenue system scored red, yellow or green, a ranked roadmap with effort and owner and one fix per area in full, and a one-page readout drawn as a leadership deck, an interactive view or a written summary. Every number is computed by Root; you ask the interview questions and draw the readout. Use for "audit our GTM", "what should we fix first", "give me a readout for the leadership team", "re-run the audit". Do NOT use for one pipeline review (use Pipeline review), the quarter's number (use Forecast) or cleaning records one by one (use Keep the CRM clean).
---

# GTM audit

The audit a RevOps consultant would run, in an afternoon instead of weeks: what is wrong, what to fix
first, and one page the leadership team can read in five minutes. Root computes every number from the
CRM and the Context Graph and keeps each run, so the next one shows what moved.

## What this skill needs

**Data**

- CRM deals with stage, amount, close date, owner and company, the stage history if there is one, and
  the companies. From Root's synced CRM, or read through your own CRM connector and sent to Root.
- Emails, calls and meetings on the deals (the Context Graph), so a quiet deal can be told from an
  unlogged one. Without them the activity checks say not assessed.
- Operating model domain memory and method nodes: `brain { action: "domain", domain: "operating-model" }` reads the last audit baseline, confirmed roadmap decisions and method nodes in one call; open `brain { action: "node", id: "operating-model/gtm-audit-and-roadmap" }` for the audit and roadmap method, and propose the updated baseline into `brain/domains/operating-model/state.md` (with `evidence: { note: "GTM audit readout <date>" }`) after the readout.
- The GTM Brain, when it is set up (the ICP above all): the ICP checks read it. The roadmap does not need
  it, nor a CRM synced to Root: it is built on the audit.
- People to answer the interview: the head of sales, whoever builds the forecast, the revenue leader.

**Root tools:** `whoami`, `metrics`, `brain`.

**Check before you run.** Call `whoami` first.

- No CRM synced to Root: read the deals and companies through your own CRM connector and send them with
  `metrics { kind: "audit", snapshot }`, up to 5,000 deals (the fields are below). No CRM connector
  either: stop and ask for one, or a CSV export.
- A big CRM (more than a few thousand deals): don't page the records through. Use count mode:
  `metrics { kind: "audit", mode: "counts", crm }` gives the queries, you run them through your connector
  and send only the totals and sample ids as `metrics { kind: "audit", counts }`. Say which checks
  count mode could not assess (the plan's `not_countable`) and what would.
- No email, calendar or note-taker connected: the audit, the roadmap and the readout all run on the CRM
  alone. The activity checks say not assessed; say so, and offer the connect steps from whoami's
  `next_steps` as optional.

## How to think about it

- **Root counts, you never do.** Every rate, colour and record comes from `metrics`. Do no arithmetic and
  fill in nothing a check marked not assessed or not checked.
- **Ask before you judge.** The data cannot show written exit criteria, where the forecast lives or who
  owns a handoff. Ask exactly the `interview.questions`, in the people's words, and send their answers.
  "I don't know" is a fine answer: it becomes something to find out, with who should know.
- **The three traps are never findings.** A real large deal, a queue kept apart on purpose, a pipeline
  excluded on purpose. Each is a question first.
- **What good looks like.** Every area in its colour with one line of evidence. A short roadmap in order,
  each fix with an owner, its effort and a test of done. One page leadership can act on.
- **Common mistakes.** Reordering the roadmap or adding fixes of your own. Calling a not-checked area
  green. Turning an unknown cause into a bulk change: that is `investigate_first`.

## What you can set up

- **The audit now.** The scorecard, the interview, then the roadmap and the readout.
- **The report.** Built without asking, straight after the roadmap: the interactive view, as a real
  artifact or document in your host, never only chat text. Then offer a leadership deck or a written
  summary of the same readout.
- **A monthly re-run.** The same audit on a schedule in the person's own agent (for example a Claude
  Code scheduled task on the first Monday with the prompt "Re-run the GTM audit and give me the
  readout"). Each run is kept; the readout says what moved since last time.

## How to build each

1. **Score it.** `metrics { kind: "audit" }` (or with `snapshot` when you read the CRM yourself). Show the
   scorecard: every area, its colour and its headline. Not-checked areas in grey, said so.
2. **Interview.** Ask the people `interview.questions`, map each answer to one of its `choices` (keep their
   words in `text`, who said it in `by`) and send them with `metrics { kind: "audit", answers }`. At most three rounds. Answers
   colour the areas only people can answer, such as Reporting and forecast. Then present
   `interview.findings` (the register), `working` (what is good: say it) and `unknowns` (open questions with
   who should answer, never findings).
3. **Roadmap.** `metrics { kind: "roadmap" }`. If it answers `ready: false`, do the `missing` steps first.
   Present it as Root ordered it: now, next, later. Each fix with its owner, effort (one to three dots) and
   `order_reason`; each area's lead fix (`lead: true`) in full with `what_changes` and `done_when`. Then
   `investigate_first`, with who to ask. Ask the user who the owner is by name; never guess.
4. **Readout: the report.** `readout` is the audit report and the roadmap report on one page: what you
   hand the person at the end of every audit. Do not ask first: as soon as the roadmap is shown, build
   the interactive view (`readout.formats.default`) as an artifact, canvas or document in your host, a
   deliverable they keep and share, not a reply in the chat. Then offer the other formats:
   - **Leadership deck:** five slides. Where we stand, Scorecard, Roadmap, Start here, What we need from you.
   - **Interactive view:** one artifact with three tabs, Scorecard, Roadmap and Readout.
   - **Written summary:** under 400 words in five short sections.
   Use only what the readout holds: its headline, bands, areas, roadmap, fixes in full, open questions and
   since last time. Draw it the way `readout.formats.visuals` says (below).
5. **It lands in the GTM Brain.** A kept run is written into the Brain by Root as `brain/audits/<day>.md`
   (the scorecard, the roadmap, each area's first fix, open questions, since last time). The roadmap's
   `kept.brain` says where, or why it was not. Tell the person in one line, with the path. Never write
   the audit into the Brain yourself; what the interview taught about the team (a rule, how they sell)
   still goes in as a suggested update with `brain { action: "propose" }`. After the readout, propose
   domain memory updates with `evidence: { note: "<audit date or confirmed by person>" }`:
   `brain/domains/operating-model/state.md` for the new scorecard baseline,
   `brain/domains/operating-model/decisions.md` for roadmap owners and check-back dates the team confirmed,
   `brain/domains/operating-model/hearing.md` for recurring internal process themes from the interview,
   and when the audit or interview covers renewals/handoffs, lead routing, shared metric definitions or
   quota capacity, propose those confirmed baselines or decisions into `brain/domains/lifecycle/state.md`,
   `brain/domains/ownership/state.md`, `brain/domains/metrics/state.md` or `brain/domains/capacity/state.md`
   (and their `decisions.md` files for confirmed choices).

## Show it

Draw the results; do not only list them. In your host's artifact or canvas, from the readout only:

- **Scorecard:** a grid of area tiles in red, yellow or green (grey when not checked), each with its one
  line. A tile opens to the findings behind it and its first fix.
- **Roadmap timeline:** now, next and later as three lanes, each fix a card with owner and effort dots.
- **Before and after** for each first fix that changes a process: today from the findings it closes,
  after from `what_changes`, ending in `done_when`. Leave a step out rather than invent one.
- **Charts** only for numbers Root returned, each labelled with its unit.

Where your host cannot draw, use a table with the colour as a word, then the lanes as lists.

## The snapshot: what to read from your own CRM

Records and dates only, never notes, emails or transcripts. From HubSpot:

- Deals: `id`, `name`, `amount`, `currency`, `stage` (the dealstage id), `stage_label`, `is_closed` and
  `is_won` (the stage's closed and won flags), `stage_probability` (the stage's pipeline probability),
  `pipeline_id`, `close_date` (closedate), `opened_at` (createdate), `owner_id` (hubspot_owner_id),
  `account_id` (the associated company id), `lost_reason` (closed_lost_reason), `forecast_category`,
  `next_step`, `next_step_at` (hs_next_step_updated_at), and `last_touch_at` (notes_last_contacted, optional).
- `stage_history` (`deal_id`, `stage`, `stage_label`, `changed_at`) and `close_date_history` (`deal_id`,
  `close_date`, `changed_at`), from property history when your connector reads it.
- Companies (`accounts` in the snapshot): `id`, `name`, `domain`, `owner_id`.

Count mode, for a CRM too big to send: `metrics { kind: "audit", mode: "counts", crm: "hubspot" }` (or
`"salesforce"`) returns two queries per check (eligible and affected) and `how` to run them. Run each and send
only the totals and up to 5 sample ids as `metrics { kind: "audit", counts: { crm, as_of, checks: { "<rule_id>":
{ eligible, affected, sample_ids } } } }`, never the records. What a count cannot answer (stage history,
checks across records) comes back not assessed, listed in the plan's `not_countable`.
