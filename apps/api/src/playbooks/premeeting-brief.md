---
slug: premeeting-brief
title: Pre-meeting brief
prompt: Set up my pre-meeting brief workflow in Root
outputs: page
sources: hubspot, root, gmail
order: 8
match: pre-meeting brief, premeeting brief, meeting brief, meeting prep, before my meetings, before every meeting, call prep
---
# Pre-meeting brief

Before every external meeting, a short brief: who is attending and what each cares about, where the deal
stands, what is open, the questions to ask, and the objections they will likely raise with the answer
that worked. How to think about the job is the skill "Pre-meeting brief"
(`my_desk { skill: "system:premeeting-brief" }`).

## Foundation

- Trigger `before_meeting { offset: 60 }`: 60 minutes before each external meeting on the calendar.
- `memory {}`: the meeting's account in Root memory, with read-only tools.
- `agent { action: "premeeting_brief" }`: the built-in job. Never a free prompt for this: the job fixes the
  sections and adds "Likely objections" from memory (what this account raised before, what similar
  accounts raise, the GTM Brain's answer). The user's own words go in `instructions`.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "before every meeting": **Before every meeting**, 60 minutes before.
- Another lead time ("the evening before", "a day before"): the same shape with `offset` (15, 30, 60, 180,
  720 or 1440 minutes).
- A one-off ("prep me for my call with Acme"): no workflow. Write that one brief (see the skill).

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- A Slack DM to the rep: `slack { action: "dm", ... }` after the brief.
- An email to the rep: `gmail { to, subject: "Brief: {{meeting.title}}", body: "{{steps.brief.output}}" }`.
- Something to always include: in `instructions`.

## Output

- **Page** per meeting in Artifacts (a meeting brief on the account): Purpose and objective, Who is
  attending, Where the deal stands, Open from earlier, Questions to ask, Likely objections (only when memory
  has any).

## Quality rules

- Every line comes from memory; nothing guessed about the people or the deal.
- Likely objections: dated, with the buyer's words, and the answer only when the GTM Brain has one.
  None in memory: the section is left out.
- Internal meetings (only your own team) are skipped.
- No Slack or email step unless the user asks.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "An hour before each external
meeting you get a one-page brief: who's in the room, where the deal stands, what's open, and the
objections they'll likely raise with the answer that worked."

## Verify after setup

`test` it on the next meeting and show the user the brief's first lines.

## Shapes

```json
[
  { "name": "Before every meeting", "default": true,
    "pick_when": ["before every meeting", "before meetings", "before my meetings", "every meeting", "each meeting"],
    "trigger": { "type": "before_meeting", "offset": 60 },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "brief", "type": "agent", "action": "premeeting_brief" }
    ],
    "required": ["agent:premeeting_brief"] }
]
```
