---
slug: quiet-deals
title: Deals going quiet
prompt: Set up my quiet deals workflow in Root
outputs: table
sources: hubspot, gmail, root
order: 3
match: going quiet, gone quiet, went quiet, go quiet, quiet deals, stalled deals, stale deals, deals stalling, no reply, ghosted
---
# Deals going quiet

Every morning, the open deals where the buyer has gone quiet, in a table with the last real conversation
and one suggested next step. Nothing is sent.

## Foundation

- `memory {}`: Root memory with read-only tools.
- `agent { prompt, model: "sonnet" }` with the prompt in the shape below. Quiet means no reply or meeting
  from the buyer in 14 days unless the user gives another number; put theirs in the prompt.
- `save_rows { table: "Quiet deals" }`. Rows dedupe on the deal name: a deal shows once until someone clears it.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "every morning" / "daily": **Every morning**, 08:00 in the user's time zone.
- "every Monday" / "weekly": the same shape on a weekly clock.
- A one-off ("which deals went quiet"): the same steps with a `manual` trigger, run once, then press run.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- A nudge email per deal: `approval`, then `gmail` after save_rows (drafts wait for the owner).
- Slack: `slack { channel, text: "{{steps.find.output}}" }` after save_rows.
- Another threshold or a filter (one owner, over an amount): in the prompt.

## Output

- **Table "Quiet deals"**: Deal, Account, Owner, Stage, Amount, Days quiet, Last touch, Quote, Source, Next step.

## Quality rules

- Every row's quiet days come from a real last conversation, quoted with its source.
- Only open deals the deals tool shows. None quiet: an empty list, and the run says so.
- No drafted email unless the user asks.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "Every morning at 8, open deals
with no reply in 14 days land in your Quiet deals table with the last conversation and a next step."

## Verify after setup

`test` then `run`: save_rows says "Would save N rows to Quiet deals". Show two of them.

## Shapes

```json
[
  { "name": "Every morning", "default": true,
    "pick_when": ["every morning", "daily", "every day"],
    "trigger": { "type": "clock", "frequency": "daily", "at": "08:00" },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "find", "type": "agent", "model": "sonnet", "label": "Find quiet deals", "prompt": "List the open deals where the buyer has not replied or met with you in 14 days. Use the deals tool, then conversations for each. Answer with a JSON list only: [{ \"name\": deal name, \"account\": account, \"owner\": owner, \"stage\": stage, \"amount\": number, \"days_quiet\": number, \"last_touch\": what last happened and when, \"quote\": the buyer's last words, \"source\": where (call or email, date, link), \"next_step\": one concrete next step }]. Only open deals the tools show; never a closed one. Never invent a quote or a date. Empty list when none." },
      { "id": "rows", "type": "save_rows", "table": "Quiet deals" }
    ],
    "required": ["memory", "agent", "save_rows"] }
]
```
