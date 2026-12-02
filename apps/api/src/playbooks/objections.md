---
slug: objections
title: Objections
prompt: Set up my objection workflow in Root
outputs: brain, dashboard
sources: root, granola, gmail
order: 9
match: objection, objections, pushback, push back, objection playbook, objection handbook, how to answer, likely objections
---
# Objections

What buyers push back on, from memory: the GTM Brain's Objections section kept current each month, a
live Objections dashboard, and likely objections in the pre-meeting brief. The GTM Brain's Objections
section is the one source for each objection and the answer that works: the workflow writes there, never
to a page of its own. How to think about the job is the skill "Objections"
(`my_desk { skill: "system:objections" }`).

## Foundation

Objections are already in Root memory (facts from every call and email, grouped by Pulse topic). No
table and no new data: every setup reads memory.

- The monthly update: `memory { objections: { since: "quarter" }, brain: ["objections"] }`, then
  `agent { prompt, brain: "objections", model: "sonnet", effort: "high" }`. The `brain` setting sends the
  AI step's answer to the GTM Brain's Objections section: a workflow an admin owns updates the items
  (each change a version), anyone else's writes suggested updates someone accepts in the GTM Brain. Never
  give it a `page` instead: that would file a page next to the brain and the two would drift.
- Workflows set up before (with `page: { key: "objection-playbook" }` and `pages: ["objection-playbook"]`)
  keep working: those settings now read and write the GTM Brain the same way. No need to recreate them.
- The dashboard: `save_dashboard { template: "objections" }`. Made once; it reads memory live after that.
- In the brief: `agent { action: "premeeting_brief" }` adds "Likely objections" by itself.

## Variants

Internal. Pick ONE by the user's words.

- Nothing specific, "a playbook", "a handbook", "how to answer", "every month": **Objections in the GTM
  Brain, monthly**, on the 1st at 08:00. Run it once after creating it, so the section has this quarter's
  objections today.
- "a dashboard", "track", "see them", "live": **Live dashboard**, run once. Create it, then press run.
- "in my briefs", "before meetings", "prep": **Before every meeting**, the pre-meeting brief with its
  likely objections, 60 minutes before.
- A one-off question ("what are buyers pushing back on"): no workflow. Answer it from memory (see the skill).

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- Post what changed to Slack: `slack { channel, text: "{{steps.playbook.output}}" }` after the AI step.
- Email it to the team: `gmail { to, subject: "Objections this month", body: "{{steps.playbook.output}}" }`.
- Another period ("the last 6 months"): `objections.since` in the memory step.

## Output

- **The GTM Brain's Objections section**, kept current: one item per objection with its Response (Proven
  or Hunch), how often it was raised and its trend, What buyers say, Proof to use, What not to say, and
  the buyers' quotes as evidence. An admin's workflow updates the items; anyone else's suggests updates.
- **Dashboard "Objections"** in Artifacts: top objections, rising and new, accounts per objection, the
  two best quotes each with their source, deals stuck on each.
- **"Likely objections"** at the end of each pre-meeting brief, when memory has any.

## Quality rules

- Quotes are the buyer's exact words with who, when and where. No words, no quote.
- An answer is Proven only when what happened next shows it worked (a next step agreed, the objection
  never came back, the deal moved). Otherwise it is a Hunch, and the brain says so.
- Never invent an answer the team didn't give. None found: "No answer has worked yet".
- An objection nothing new was said about stays in the brain as it is; the workflow leaves it out.
- No Slack or email step unless the user asks.

## Never say to the user

"Playbook", "shape", "template" or "foundation" (the workflow may be called the Objection playbook; that
name is fine). Say what you set up: "I set up your monthly objections update. On the 1st of each month it
rereads what buyers pushed back on and updates the Objections in your GTM Brain with the answer that
worked for each." For a member's workflow add: "Each change waits in the GTM Brain for someone to accept it."

## Verify after setup

`test` it, then `run` it: the memory step says what it found ("31 objections"), the AI step says what it
did to the GTM Brain ("Suggested 4 updates to Objections in the GTM Brain"). A test writes nothing. Open
the GTM Brain's Objections (`brain { action: "read" }`, then `brain { action: "list", folder: "objections" }`) and show the user the
first objection.

## Shapes

```json
[
  { "name": "Objections in the GTM Brain, monthly", "default": true,
    "pick_when": ["playbook", "handbook", "how to answer", "answers", "every month", "monthly", "page"],
    "trigger": { "type": "clock", "frequency": "monthly", "at": "08:00", "day_of_month": 1 },
    "steps": [
      { "id": "memory", "type": "memory", "objections": { "since": "quarter" }, "brain": ["objections"] },
      { "id": "playbook", "type": "agent", "model": "sonnet", "effort": "high", "label": "Update Objections in the GTM Brain",
        "brain": "objections",
        "prompt": "Update the GTM Brain's Objections from the objections in memory and what the brain already holds. One entry per objection raised this period, biggest first, using the brain's title when it is the same objection. For each: the response that worked (Proven or Hunch: Proven only when what happened next shows it worked, a next step agreed on the call, the objection never came back, or the deal moved; read the conversations after the objection to judge), what buyers say with two exact quotes (who said it, the date and the source), proof to use (a customer, a document or a number the team already used), what not to say, how many accounts raised it and whether it is new, rising, steady or falling. Never invent an answer or a quote; when no answer has worked, say No answer has worked yet. Say you, not we." }
    ],
    "required": ["memory", "agent"] },
  { "name": "Live dashboard",
    "pick_when": ["dashboard", "track", "live", "chart", "see them", "trend", "rising"],
    "trigger": { "type": "manual" },
    "steps": [
      { "id": "dashboard", "type": "save_dashboard", "template": "objections" }
    ],
    "required": ["save_dashboard"] },
  { "name": "Before every meeting",
    "pick_when": ["brief", "briefs", "before a meeting", "before meetings", "before every meeting", "pre-meeting", "prep", "likely objections"],
    "trigger": { "type": "before_meeting", "offset": 60 },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "brief", "type": "agent", "action": "premeeting_brief" }
    ],
    "required": ["agent:premeeting_brief"] }
]
```
