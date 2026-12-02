---
slug: forecast
title: Forecast the quarter
prompt: Set up my forecast workflow in Root
outputs: page, dashboard
sources: hubspot, root
order: 6
match: forecast, commit, quarter number, will we hit, landing the quarter
---
# Forecast the quarter

The quarter's forecast from the evidence, not the rep's stage: commit, best case and pipeline, each deal
placed by what the buyer said, with the deals that decide the quarter. Plus the live pipeline dashboard.

## Foundation

- `memory {}`: read-only tools over deals, accounts, conversations and Pulse.
- `agent { prompt, model: "sonnet", effort: "high" }` with the prompt in the shape below. The user's own
  rules (a quota, what counts as commit for them) go at the end of the prompt.
- `save_dashboard { template: "pipeline" }`.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "every Monday" / "weekly": **Every Monday**, 07:00.
- Another day ("Friday before the forecast call"): the same shape with the trigger changed.
- A one-off ("forecast this quarter", "will we hit the number"): the same steps with a `manual` trigger,
  run once, then press run. Never write the forecast yourself with save_page instead.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- Slack or email of the Summary: `slack` or `gmail` after the forecast step, `{{steps.forecast.output}}`.
- A quota to measure against: in the prompt ("Quota this quarter: 400k").

## Output

- **Page** each run in Artifacts: Summary, Deals that decide the quarter, Moved since last week, Gaps to close.
- **Dashboard "Pipeline"** in Artifacts.

## Quality rules

- A deal is Commit only on the buyer's words; the CRM stage alone never makes Commit.
- Amounts exactly as the deals tool gives them.
- "Moved since last week" comes from last week's forecast page; the first run says it is the first.
- Under five deals closing this quarter: say so, list them, no totals by category.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "Every Monday you get this
quarter's forecast from what buyers actually said: commit, best case and pipeline, and the five deals
that decide it."

## Verify after setup

`test` then `run`, and show the user the Summary.

## Shapes

```json
[
  { "name": "Every Monday", "default": true,
    "pick_when": ["monday", "weekly", "every week"],
    "trigger": { "type": "clock", "frequency": "weekly", "day_of_week": "monday", "at": "07:00" },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "forecast", "type": "agent", "model": "sonnet", "effort": "high", "label": "Forecast the quarter", "prompt": "Forecast this quarter. For every open deal closing this quarter, read its last two conversations and place it in Commit (buyer confirmed budget, timing and the signer), Best case (real intent, one gap open) or Pipeline (no evidence it closes this quarter). The CRM stage alone never makes Commit. Read last week's forecast page if there is one; if not, say this is the first forecast. Sections: Summary (the three totals, and against last week), Deals that decide the quarter (five, each with the quote behind its place), Moved since last week, Gaps to close. Every placement quotes its source. Amounts exactly as the deals tool gives them. Under five deals closing: say so, list them, no totals by category. Say you, not we. No preamble." },
      { "id": "dashboard", "type": "save_dashboard", "template": "pipeline" }
    ],
    "required": ["memory", "agent", "save_dashboard"] }
]
```
