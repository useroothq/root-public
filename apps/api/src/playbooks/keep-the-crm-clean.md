---
slug: crm-clean
title: Keep the CRM clean
prompt: Set up my CRM cleanup workflow in Root
outputs: table
sources: hubspot, root
order: 5
match: crm clean, clean the crm, crm hygiene, clean up hubspot, stale fields, missing next steps, close dates in the past
---
# Keep the CRM clean

A review list of CRM fixes for the open pipeline, each with the old value, the new value and the buyer's
words that prove it. Nothing is written to the CRM: a person approves. The method is the system skill
"Keep the CRM clean" (`my_desk { skill: "system:keep-the-crm-clean" }`): follow it.

## Foundation

- `memory {}`: read-only tools over deals, accounts and conversations.
- `agent { prompt, model: "sonnet" }` with the prompt in the shape below. The user's own checks go at the end.
- `save_rows { table: "CRM fixes" }`.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "every Monday" / "weekly": **Every Monday**, 07:00.
- "every day": the same shape on a daily clock.
- A one-off ("clean up my CRM"): the same steps with a `manual` trigger, run once, then press run.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- Slack to the owner or a channel: `slack` after save_rows with how many fixes wait.
- Another check (a missing contact role, no amount on late-stage deals): in the prompt.
- Never a `hubspot` update step: fixes wait for a person, even when asked to write them. Say why.

## Output

- **Table "CRM fixes"**: Fix, Deal, Field, Old value, New value, Quote, Source.

## Quality rules

- No quote, no fix. A gap with no evidence keeps new value empty and asks the owner.
- Don't repeat what CRM hygiene in Settings already proposes (contact fields, enrichment, ICP score).
- Never add a hubspot update step; fixes wait for a person.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "Every Monday, the CRM fixes for
your open deals land in a CRM fixes table, each with the buyer's words that prove it. Nothing changes in
HubSpot until you approve it."

## Verify after setup

`test` then `run`: show the user three fixes with their quotes.

## Shapes

```json
[
  { "name": "Every Monday", "default": true,
    "pick_when": ["monday", "weekly", "every week"],
    "trigger": { "type": "clock", "frequency": "weekly", "day_of_week": "monday", "at": "07:00" },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "check", "type": "agent", "model": "sonnet", "label": "Find CRM fixes", "prompt": "Check every open deal for: a missing next step, a close date in the past, a stage that doesn't match what the buyer said, an empty amount, and an owner who isn't working it. Answer with a JSON list only, one object per fix: { \"name\": deal and field, \"deal\": deal, \"field\": field, \"old_value\": as the CRM has it, \"new_value\": what it should be, or null when the calls don't show it, \"quote\": the words that prove it, \"source\": call or email, date, link }. No quote, no new value. Never invent a value. Empty list when the open deals are clean." },
      { "id": "rows", "type": "save_rows", "table": "CRM fixes" }
    ],
    "required": ["memory", "agent", "save_rows"] }
]
```
