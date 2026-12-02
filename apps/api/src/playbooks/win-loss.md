---
slug: win-loss
title: Win/loss
prompt: Set up my win/loss workflow in Root
outputs: table, page, dashboard
sources: hubspot, root, gmail
order: 1
match: win/loss, win loss, winloss, why we won, why we lost, why you won, why you lost, lost deals, loss reasons
---
# Win/loss

The CRM's won/lost reason is a dropdown a rep picked on the way out. This workflow finds the real reason
for every closed deal from what was said on calls, in emails and in meeting notes, keeps it in a table the
whole team can read, and writes the report from that table.

## Foundation

Check the CRM profile first. Before the first win/loss workflow, call `plays` with action `crm_profile`
(add `refresh: true` when HubSpot was connected minutes ago). It says which deal pipelines count, which stages
are won and lost, and which deal properties hold the lost reason, the won reason, the competitor and the churn
reason, custom ones included. Show it to the user in two or three lines and ask once: "Is this how you use
HubSpot?" Then confirm it (`confirm: true`), or send their changes in `profile`. Until it is confirmed the
standard HubSpot fields and every pipeline are used.

Every win/loss workflow has these steps, in this order. Keep them whatever the user adds.

- `memory`: Root memory. Calls, emails, meetings and note-taker notes are already there; the AI step
  after it gets read-only tools and looks up what it needs. The run's deal: `{}`. A period:
  `{ deals: { since: "365d" or "quarter", skip_table: "Win/loss" } }` (only deals with no row yet).
- `agent { action: "win_loss_reason" }`: the built-in job. Never a free prompt for this: the job fixes the
  reason lists, the quote rule and the output. The user's own words go in `instructions`.
- `save_rows { table: "Win/loss", upsert_on: "deal_id" }`: one row per deal. The table is living: a later run
  updates the deal's row in place (when the deal closed again or new calls or emails came in) and stamps
  Updated; a value someone edited by hand is kept. To correct a row, use the `records` tool (object `win_loss`).
- For a report: `agent { action: "win_loss_report", since }` (it reads the table's rows of the period itself),
  then `save_dashboard { template: "win_loss" }`.
- Models: the reasons run on Sonnet, the report on Opus at high effort. Leave `model` out unless the user asks.
- History: a deal whose account has less history in memory than the deal's life waits while that history is
  read, and shows "Reading history". The next run judges it. Tell the user when this happens.

## Variants

Internal. Pick ONE by the user's words; the shapes below hold the exact steps.

- "every quarter", "quarterly", or nothing about timing (the default, also after a one-off report when the
  user says "make this a workflow"): **Quarterly report**. On the 1st of each quarter it fills the rows for
  the quarter's closed deals, then writes the report page and keeps the dashboard.
- "when a deal closes", "each deal", "after every won or lost deal": **Each closed deal**. A row per deal
  as it closes; no report.
- "now", "once", "the last year", "my history", or a one-off request ("build my win/loss analysis"):
  **Last 12 months**, run once. Create it, then press run for the user. It reads 20 deals a run; when it
  says more are left, run it again. Never write the analysis yourself with save_page instead.
- Another period ("every month", "the last 6 months"): the closest shape with its trigger or `since` changed.

## Add-ons

Added on top of the foundation only when the user asks. Pass each send step's type in `asked`.

- Email the report: `gmail { to, subject, body: "{{steps.report.output}}" }` after the report step
  (a draft the owner sends), or `email` for a direct send.
- Post to Slack: `slack { channel, text: "{{steps.report.output}}" }` after the report step.
- Extra columns: say what in the reason step's `instructions`, and add the fields to `save_rows`.
- A filter (one segment, one team, deals over an amount): in `instructions`.

## Output

- **Table "Win/loss"**: Deal, Won/lost, Amount, Main reason, Secondary, Competitor, CRM reason, Agrees
  with CRM, Confidence (Proven or Hunch), Quotes, Closed, Evidence, HubSpot link, Updated.
- **Page "Win/loss report · <quarter>"** in Artifacts: Summary, Why you win, Why you lose, Competitors,
  Where the CRM is wrong, Proven and hunch, Three things to change.
- **Dashboard "Win/loss"** in Artifacts.

## Quality rules

- Every reason has a quote and where it was said (call, email, note), with its link when there is one.
  A reason without one is left out; a deal with no evidence is filed as "Not enough evidence".
- Proven means the buyer said it, or two sources show it. The CRM field or a rep's note alone is a hunch.
- Only closed deals. No closed deals in the period: say so plainly, and tell the user to mark their deals
  won or lost in the CRM (HubSpot: stage Closed won or Closed lost), then run it again. Never report on
  open deals instead.
- Fewer than 5 closed deals: the report says so and names no pattern.
- No email or Slack step unless the user asked for one.

## Never say to the user

"Playbook", "shape", "template", "foundation", the names of the variants, or that Root has several
win/loss setups. Don't offer the variants as a choice. Say what you set up as your own work: "I set up a
quarterly win/loss workflow. On the 1st of each quarter it reads every deal that closed, finds the real
reason from calls and emails, adds a row to your Win/loss table and writes the report."

## Verify after setup

`test` it: it runs on the latest closed deal (or the period) with every send held. `run` it: the memory
step says what it found ("38 calls, 112 emails"), the reason step "Found the reason for 1 deal", and
save_rows "Would save to Win/loss: 1 new". Show the user that row.

## Shapes

```json
[
  { "name": "Quarterly report", "template": "win_loss_quarterly", "default": true,
    "pick_when": ["quarter", "quarterly", "every three months"],
    "trigger": { "type": "clock", "frequency": "quarterly", "at": "08:00", "day_of_month": 1 },
    "steps": [
      { "id": "memory", "type": "memory", "deals": { "since": "quarter", "skip_table": "Win/loss" } },
      { "id": "why", "type": "agent", "action": "win_loss_reason" },
      { "id": "rows", "type": "save_rows", "table": "Win/loss", "upsert_on": "deal_id" },
      { "id": "report", "type": "agent", "action": "win_loss_report", "since": "quarter" },
      { "id": "dashboard", "type": "save_dashboard", "template": "win_loss" }
    ],
    "required": ["memory", "agent:win_loss_reason", "save_rows", "agent:win_loss_report"] },
  { "name": "Each closed deal", "template": "win_loss_each_deal",
    "pick_when": ["when a deal closes", "deal closes", "each deal", "every deal", "each closed deal", "every closed deal", "after a deal", "deal is won", "deal is lost", "won or lost deal"],
    "trigger": { "type": "deal_closed_won", "also": [{ "kind": "deal_closed_lost" }] },
    "steps": [
      { "id": "memory", "type": "memory" },
      { "id": "why", "type": "agent", "action": "win_loss_reason" },
      { "id": "rows", "type": "save_rows", "table": "Win/loss", "upsert_on": "deal_id" }
    ],
    "required": ["memory", "agent:win_loss_reason", "save_rows"] },
  { "name": "Last 12 months", "template": "win_loss_last_12_months",
    "pick_when": ["last 12 months", "past 12 months", "last year", "past year", "last twelve months", "backfill", "history", "run once", "one-off", "one off", "just once", "right now"],
    "trigger": { "type": "manual" },
    "steps": [
      { "id": "memory", "type": "memory", "deals": { "since": "365d", "skip_table": "Win/loss" } },
      { "id": "why", "type": "agent", "action": "win_loss_reason" },
      { "id": "rows", "type": "save_rows", "table": "Win/loss", "upsert_on": "deal_id" },
      { "id": "report", "type": "agent", "action": "win_loss_report", "since": "365d" },
      { "id": "dashboard", "type": "save_dashboard", "template": "win_loss" }
    ],
    "required": ["memory", "agent:win_loss_reason", "save_rows", "agent:win_loss_report"] }
]
```
