# Description patterns — the deep library

The `description` is the single highest-leverage line in a skill: it's the only
part the agent sees until it decides to load the skill, so it alone decides
whether the right skill fires. Load this reference when you're writing or fixing a
description and want the patterns, not just the rule.

## The shape that works

```
[what it does] + [when to use it — the real phrases someone types] + [when NOT to use it — the neighbour it must not steal from]
```

Under ~1024 characters. No XML angle brackets. Never the words "claude" or
"anthropic" in the name.

## Good descriptions (and why)

**Specific + actionable + trigger phrases:**
> Analyse outbound campaign performance and produce an optimization brief — which
> sequence is underperforming, who to reach, what to say. Use for "optimize my
> campaign", "analyse last week's outbound", "which sequences reply best", "what
> objections keep coming back". For deal-by-deal pipeline shape use pipeline-review;
> for where deals die use loss-analysis.

Why it works: it names the outcome, lists the *actual phrases* a user types, and —
critically — draws the border with its two neighbours so it doesn't steal their
requests.

**Clear value + a "do NOT" clause:**
> End-to-end customer onboarding for PayFlow. Handles account creation, payment
> setup, subscription. Use when the user says "onboard new customer", "set up a
> subscription". Do NOT use for general billing questions — use billing-help.

Why it works: the negative trigger is explicit. Over-triggering is the most common
failure, and a "do NOT … use X instead" clause is the cure.

## Bad descriptions (and the fix)

**Too vague** — will never trigger reliably:
> ❌ Helps with projects.
> ✅ Plans a sprint from current Linear status — pulls open issues, estimates
>    capacity, drafts the sprint. Use for "plan my sprint", "what should we take on".

**Missing triggers** — the model can't tell when to load it:
> ❌ Creates sophisticated multi-page documentation systems.
> ✅ …Use when the user says "write the docs for X", "generate API reference",
>    "document this module".

**Too technical, no user language** — describes the implementation, not the ask:
> ❌ Implements the project entity model with hierarchical relationships.
> ✅ …Use when the user asks to "set up a project", "create a workspace".

## Diagnosing a misfire from the symptom

- **Under-triggers** (never loads when it should) → the description is missing the
  words the user actually types, or is too abstract. Add the real phrases and any
  domain keywords (technical terms especially).
- **Over-triggers** (loads for the wrong thing) → add an explicit negative trigger
  and make the description narrower. "Processes documents" → "Processes PDF legal
  documents for contract review — not general document questions."
- **Loads but does the wrong job** → that's a body problem, not a description
  problem; the description was right to fire.

## A fast test before you ship a description

Write ~6 phrases — some that should load the skill, some that belong to a
neighbour — and, reading only the description, judge each. A should-fire that
misses needs a phrase added; a should-not that fires needs a sharper "not for Y"
clause. Two minutes here saves a skill that quietly never triggers in the wild.
