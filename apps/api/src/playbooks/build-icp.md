---
slug: icp
title: Define the ICP
prompt: Set up my ICP workflow in Root
outputs: page
sources: hubspot, root
order: 7
match: icp, ideal customer, ideal customer profile, who should we sell to, best customers
---
# Define the ICP

The evidence for the Ideal Customer Profile, from the won and lost deals of the last 12 months and what
was said on their calls. The method is the system skill "ICP review" (`my_desk { skill: "system:build-icp" }`).
For the ICP itself (the definition scores use), run that skill with the user; this workflow writes the
evidence page that feeds it.

## Foundation

- `memory { deals: { since: "365d", limit: 20 } }`: the 20 most recent closed deals with their accounts.
- `agent { prompt, model: "sonnet", effort: "high" }` with the prompt in the shape below. The user's own
  hypotheses ("we think mid-market fintech") go at the end, to test, not to assume.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, "now", or "define my ICP": **Run once**. Create it, then press run.
- "every quarter", "keep it current": **Every quarter**, on the 1st.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- Email or Slack the page: `gmail` or `slack` after the ICP step, `{{steps.icp.output}}`.
- Another lens (by region, by product): in the prompt's sections.

## Output

- **Page "ICP evidence"** in Artifacts: Who wins, Who loses or stalls, Signals that predict a win,
  Disqualifiers, Data gaps.

## Quality rules

- Patterns need counts and quotes; a single deal is an anecdote, not a pattern.
- Structured fields like loss reason are often sparse: read the calls.
- It reads up to 20 closed deals a run and says how many it read.
- No closed deals: say so plainly and tell the user to mark their deals won or lost in the CRM first.
  Never build an ICP from open deals.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "I set up an ICP evidence page from
your closed deals of the last 12 months: who wins, who stalls, and the signals that predict a win."

## Verify after setup

The user presses Run now; show them the Who wins section.

## Shapes

```json
[
  { "name": "Run once", "default": true,
    "pick_when": ["run once", "one-off", "just once"],
    "trigger": { "type": "manual" },
    "steps": [
      { "id": "memory", "type": "memory", "deals": { "since": "365d", "limit": 20 } },
      { "id": "icp", "type": "agent", "model": "sonnet", "effort": "high", "label": "Find the ICP", "prompt": "From these closed deals and their calls, find who buys and who doesn't. Say how many deals you read. No closed deals: say so in one line, tell the user to mark their deals won or lost in the CRM, and stop; never use open deals. Sections: Who wins (industry, size, the buyer's role, the trigger that made them buy, each with counts and two quotes), Who loses or stalls (the same), Signals that predict a win, Disqualifiers, Data gaps. Counts as the deals show them. Under 10 won and 10 lost: say the ICP is early and mark thin findings. Say you, not we." }
    ],
    "required": ["memory", "agent"] },
  { "name": "Every quarter",
    "pick_when": ["quarter", "quarterly", "keep it current", "keep it updated", "up to date"],
    "trigger": { "type": "clock", "frequency": "quarterly", "at": "08:00", "day_of_month": 1 },
    "steps": [
      { "id": "memory", "type": "memory", "deals": { "since": "365d", "limit": 20 } },
      { "id": "icp", "type": "agent", "model": "sonnet", "effort": "high", "label": "Find the ICP", "prompt": "From these closed deals and their calls, find who buys and who doesn't. Say how many deals you read. No closed deals: say so in one line, tell the user to mark their deals won or lost in the CRM, and stop; never use open deals. Sections: Who wins (industry, size, the buyer's role, the trigger that made them buy, each with counts and two quotes), Who loses or stalls (the same), Signals that predict a win, Disqualifiers, Data gaps. Counts as the deals show them. Under 10 won and 10 lost: say the ICP is early and mark thin findings. Say you, not we." }
    ],
    "required": ["memory", "agent"] }
]
```
