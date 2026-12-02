---
slug: pipeline-review
title: Weekly pipeline review
prompt: Set up my pipeline review workflow in Root
outputs: page, dashboard
sources: hubspot, root
order: 2
match: pipeline review, review my pipeline, pipeline digest, weekly pipeline, monday pipeline, what moved in the pipeline
---
# Weekly pipeline review

A short page on the open pipeline: what moved, what slipped, what is at risk and the deals worth working
this week, each with the evidence. Plus a live pipeline dashboard.

## Foundation

- `memory {}`: Root memory with read-only tools (deals, accounts, conversations, Pulse).
- `agent { prompt, model: "sonnet" }` with the prompt in the shape below. The user's own words go at the
  end of the prompt (a segment, a team, an amount threshold); never drop the sections or the evidence rule.
- `save_dashboard { template: "pipeline" }`.

## Variants

Internal. Pick ONE by the user's words.

- Nothing about timing, or "every Monday" / "weekly": **Every Monday**, 07:30 in the user's time zone.
- Another day or time ("Friday afternoon"): the same shape with the trigger changed.
- A one-off ("review my pipeline", "how does my pipeline look"): the same steps with a `manual` trigger,
  run once. Create it, then press run. Never write the review yourself with save_page instead.

## Add-ons

Only when the user asks. Pass each send step's type in `asked`.

- Slack: `slack { channel, text: "{{steps.review.output}}" }` after the review.
- Email: `gmail { to, subject: "Pipeline review", body: "{{steps.review.output}}" }` after the review.
- A section of their own (renewals, a region): add it to the prompt's sections.

## Output

- **Page** in Artifacts: Summary, Moved forward, Slipped, At risk, Work these this week.
- **Dashboard "Pipeline"** in Artifacts: deals, pipeline value, by stage, new deals by month, closing soonest.

## Quality rules

- Every deal named comes from the deals tool; every risk has a quote or a link.
- "Against last week" comes from last week's review page; the first run says it is the first and compares nothing.
- Under five open deals: say so, list them, no trends.
- No Slack or email step unless the user asks for one.

## Never say to the user

"Playbook", "shape", "template" or "foundation". Say what you set up: "I set up a pipeline review for
Monday mornings: a page on what moved, what slipped and the five deals to work, and a live dashboard."

## Verify after setup

`test` it (a clock workflow runs now, sends held) and `run` it: the page should name real deals. Show the
user the first three lines.

## Shapes

```json
[
  { "name": "Every Monday", "default": true,
    "pick_when": ["monday", "weekly", "every week"],
    "trigger": { "type": "clock", "frequency": "weekly", "day_of_week": "monday", "at": "07:30" },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "review", "type": "agent", "model": "sonnet", "label": "Review the pipeline", "prompt": "Review the open pipeline. Use the deals tool for every open deal, then conversations and Pulse for the ones that moved, slipped or went quiet in the last 7 days. Read last week's pipeline review page if there is one, to compare; if there is none, say this is the first review. Sections: Summary (totals, and how they moved against last week), Moved forward, Slipped (close date pushed, stage back, no reply in 14 days), At risk (objections, a competitor, the champion gone quiet), Work these this week (five deals, each with the one next step). Every claim names the deal and quotes or links its source. Numbers exactly as the tools give them. Under five open deals: say so, list them, no trends. Say you, not we. No preamble." },
      { "id": "dashboard", "type": "save_dashboard", "template": "pipeline" }
    ],
    "required": ["memory", "agent", "save_dashboard"] }
]
```
