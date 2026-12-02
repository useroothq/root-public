---
slug: coach-reps
title: Coach reps from calls
prompt: Set up my call coaching workflow in Root
outputs: table, page
sources: granola, root
order: 4
match: coach, coaching, call review, review my calls, rep feedback, call feedback
---
# Coach reps from calls

After every external call, two things the rep did well and one to change, each with a quote from the
call, saved as a row. The method is the system skill "Coach reps from their calls"
(`my_desk { skill: "system:coach-reps-from-calls" }`): follow it.

## Foundation

- `memory { brain: ["objections"] }`: the call's account, with read-only tools, and the GTM Brain's
  Objections (kept current by the objections workflow) to compare each objection's answer with.
- `agent { prompt, model: "sonnet" }` with the prompt in the shape below. Coach against the team's call
  rubric when the wiki has one; the user's own focus (discovery, pricing talk) goes at the end of the prompt.
- `save_rows { table: "Call coaching" }`.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "after every call": **After every call** (every notetaker unless they name one).
- "a weekly roundup", "every Friday", "a page per rep": **Every Friday**, a page per rep from the week's
  rows. It reads the Call coaching table, so if no after-call workflow is running, set up After every
  call instead and tell the user the weekly page can follow once the table has rows.
- A one-off ("coach me on my last call"): After every call's steps with a `manual` trigger, run once.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- A DM to the rep: `slack { action: "dm", ... }` after save_rows. Never a channel.
- An extra point to coach on (talk time, next step set): in the prompt, and a field on save_rows.

## Output

- **Table "Call coaching"**: Call, Rep, Account, Did well, Change, Objections, Source.
- **Page** each Friday (Every Friday only): one section per rep.

## Quality rules

- No quote, no point. Coach against the team's rubric when it exists, in its words.
- An objection's answer is compared with the GTM Brain's Objections when it has that objection.
- Internal calls (only your own team on it) are skipped.
- Never post coaching to a channel; a DM to the rep at most, and only when asked.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "After every call, your rep gets
two things they did well and one to change, each with a quote, in the Call coaching table."

## Verify after setup

`test` it on the latest call and show the user the row it would save.

## Shapes

```json
[
  { "name": "After every call", "default": true,
    "pick_when": ["after every call", "each call", "every call", "after calls", "after each call"],
    "trigger": { "type": "call_ended" },
    "steps": [
      { "id": "memory", "type": "memory", "brain": ["objections"] },
      { "id": "coach", "type": "agent", "model": "sonnet", "label": "Coach the rep", "prompt": "Coach the rep on this call, following the team's call rubric if the wiki has one. Compare each objection's answer with the GTM Brain's Objections when memory has it, and say when a better answer is already written down. Skip an internal call (only your own team on it): answer []. Otherwise answer with a JSON list holding one object: { \"name\": call title and date, \"rep\": who ran it, \"account\": account, \"did_well\": two strengths, each with a quote, \"change\": one thing to change, with a quote and what to say instead, \"objections\": each objection, how it was answered and whether it worked, \"source\": the call's link }. Every point needs the rep's own words; never invent one." },
      { "id": "rows", "type": "save_rows", "table": "Call coaching" }
    ],
    "required": ["memory", "agent", "save_rows"] },
  { "name": "Every Friday",
    "pick_when": ["every friday", "weekly roundup", "weekly summary", "page per rep", "per rep", "each rep"],
    "trigger": { "type": "clock", "frequency": "weekly", "day_of_week": "friday", "at": "15:00" },
    "steps": [
      { "id": "table", "type": "memory", "table": { "name": "Call coaching", "since": "week" } },
      { "id": "page", "type": "agent", "model": "sonnet", "label": "Coaching per rep", "prompt": "One short section per rep from these rows: two strengths to keep, one change to make, objections met. Quotes as given, with their source. A rep with under two calls: say it's too thin to coach. No rows this week: say so in one line." }
    ],
    "required": ["memory", "agent"] }
]
```
