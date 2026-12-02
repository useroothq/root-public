# Decision models

Open this when defining a classification with the person. A decision model is a category with a small set
of values and a rule for each, decided from data you can read (Root's record, the calls, or your own CRM
connector).

## Patterns that work

**Banded on one number.** Segment by headcount, revenue or deal size. Clear, cheap, rarely wrong.

| Value | Rule |
|---|---|
| Enterprise | 1,000+ employees |
| Mid-market | 100 to 999 |
| SMB | under 100 |
| Unknown | no headcount |

**First match wins.** Several conditions in priority order; the first that's true decides.

| Priority | Value | Rule |
|---|---|---|
| 1 | Not now | an active contract with a competitor ending more than 6 months out (from calls) |
| 2 | Founder call | Tier 1 and an open deal over 50k |
| 3 | AE | Tier 1 or 2 |
| 4 | Nurture | everything else |

**Yes, no or unknown.** One question answered per account, with the evidence. "Has a RevOps owner",
"uses Salesforce", "raised in the last 12 months". Always keep Unknown.

**Derived from calls.** "Main pain", "buying trigger", "competitor in the deal". These come from what was
said, so read the calls (`conversations`) with a precise rule, and test it on three accounts before
running it on everything.

## Patterns that fail

- **Values that overlap with no order.** "Strategic" and "High value" both match the same account. Order
  them or merge them.
- **Rules nobody can check.** "Good culture fit", "likely to expand". Turn them into something observable
  ("mentioned a second team on a call") or drop them.
- **Too many values.** Past six or seven, people stop using the field. Merge the tail into Other.
- **No Unknown.** Without it, missing data gets forced into a real value and the counts lie.
- **Rebuilding the fit score.** A model that weighs firmographics into a 0 to 100 number duplicates the
  ICP. Use the ICP score and classify on top of it (tier plus something else), or change the ICP.

## The rule, written down

When the model goes into the CRM as a field, write the rule into the field's description, short: "Segment by headcount: Enterprise 1,000+,
Mid-market 100 to 999, SMB under 100, Unknown when missing." Anyone opening the field later, person or
agent, then knows exactly what a value means. Kept in your host only, put the same line above the table.
