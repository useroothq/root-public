---
name: skill-creator
description: Help the operator build a new Root skill — a written procedure the agent follows to do a repeatable job well. Walks them from a rough idea to a finished, well-formed SKILL.md: captures the job, interviews for the detail, writes the skill to the standard, dry-run tests the triggers, and files it for them to save. Use for "create a skill", "build a skill", "make a skill for X", "turn this into a skill", "I do X every week, can Root learn it", "help me write a SKILL.md", "improve this skill". Also use when the operator describes a repeatable workflow they wish the agent just knew. For running an existing skill, load that skill instead; this one is for authoring.
summary: Turns a repeatable workflow into a proper Root skill — interview, write, test, save.
category: Setup
allowed-tools: [get_foundation, propose_vault_file, ask_user, test_skill_triggers]
---

# Skill creator

A skill is a procedure written in prose that the agent loads and follows when a
request matches it — so a job we've worked out how to do properly gets done the
same good way every time, instead of being improvised from scratch. This skill is
how the operator turns one of their own repeatable workflows into a real Root
skill. You are the author working alongside them: you interview, you write, you
test, you hand back something clean.

## When to use / When NOT to use

**Use this** when the operator wants to create, build, or improve a skill, or
describes a repeatable workflow ("every Monday I…", "whenever a deal stalls I…")
they wish the agent just knew.

**Do NOT use this** to *run* an existing skill — load that skill and follow it.
And don't invent a skill for a one-off task; a skill earns its place only when the
job repeats. If the operator asks for something that one of the existing skills
already covers, point them there instead of building a duplicate.

## The one idea that makes a skill good

**Progressive disclosure.** The agent carries every skill's one-line
`description` on every turn, and loads the full `body` only when the description
matches the request. So the description is the whole ballgame for *triggering*,
and the body is the whole ballgame for *doing the job well*. Get the description
wrong and a perfect body never loads. Write both deliberately.

## Step 1 — Capture the job

Before writing anything, get these from the operator (ask, don't assume):

1. **What job does this do?** In one sentence, the outcome — not the steps.
2. **When should it fire?** The exact phrases they'd type, and the situations.
3. **When should it NOT fire?** The neighbouring request it must not steal.
4. **What does "done well" look like?** The shape of a great result.
5. **What does it need?** Which Root tools, which integrations (if any), and
   whether any step costs real money (an enrichment, a scrape).

If they're vague ("help with accounts"), that's a signal to interview harder, not
to start writing — a vague job produces a vague description that mis-triggers.

**Use the answer-button card for the choice-shaped questions.** When a question
has a small, known set of answers, put it to them with `ask_user` (2-4 buttons)
instead of open prose — it's faster for them and the answer is unambiguous. Good
fits: the output shape ("Ranked list · A brief · A draft to approve · A saved
note"), the category ("AEs · GTM · RevOps · Setup"), and whether any step spends
real money ("Free · Costs money — needs a confirm"). Keep the open-ended questions
(what the job is, the judgement a novice would miss) conversational — those don't
fit four buttons, and forcing them into a card loses the detail that makes the
skill good.

## Step 2 — Interview for the detail

A sophisticated skill is specific. Push on the parts that make results consistent:

- **Edge cases** — what happens when there's no data, the account is ambiguous, a
  required integration isn't connected? A skill that dies halfway is worse than one
  that says "connect X first, here's what I can still do."
- **Format** — do they want a ranked list, a brief, a saved note, a draft to
  approve? Pin the output shape now; it becomes the template in the body.
- **The judgement** — the part they do in their head that a novice would miss.
  That's the real value of the skill. Get them to say it out loud.

Call `get_foundation` if the skill touches the ICP, positioning, or pricing, so
the skill can reference our actual foundation instead of a guess.

## Step 3 — Write the SKILL.md to the standard

Every skill is a Markdown file with YAML frontmatter, then the procedure.

### The frontmatter (this is what decides *whether* the skill loads)

```
---
name: kebab-case-handle
description: [what it does] + [when to use it, with the phrases users say] + [when NOT to use it / which neighbour to use instead].
summary: One human-readable line for the skill card.
category: AEs | GTM | RevOps | Setup | …
allowed-tools: [tool_a, tool_b]
requires-providers: [instantly]     # only if it needs an integration
est-cost-usd: 0.05                   # only if a step spends real money
---
```

Rules that are not optional:

- **`name`** is kebab-case, lowercase, matches the handle the operator will call
  (`/the-name`). No spaces, no capitals, and never the words "claude" or
  "anthropic" (reserved). It's also the folder/handle, so keep it stable.
- **`description`** carries three jobs in under ~1024 characters: *what it does*,
  *when to use it* (the real phrases someone would type — include several), and
  *when not to* (name the neighbouring skill it must not steal from). This is the
  single highest-leverage thing you write. A description that's just "helps with
  X" will never trigger reliably; one full of specific trigger phrases and a
  "for Y use Z instead" clause triggers right and stops stealing. For the deep
  library — worked good/bad examples and how to diagnose a misfire from its symptom
  — load the `description-patterns` reference (`read_skill_reference`) when you're
  actually writing or fixing a description.
- **`summary`** is for the *human* reading the card; `description` is for the
  *model* choosing the skill. Don't shorten the description to make the card tidy —
  that quietly makes the agent worse at choosing. Two fields, two jobs.
- **`requires-providers`** lists any integration the skill needs, so the agent can
  say "connect Instantly in Integrations" up front instead of failing mid-way.
- **`est-cost-usd`** is set only when a step spends real money; a costed skill
  tells the operator the price and waits for a go before it runs.

### The body (this is what makes the job get done *well*)

Structure it so the most important instruction is impossible to miss:

- Open with a one-paragraph statement of the job and what a good result is.
- Put anything critical near the **top**, under a plain heading — the model reads
  top-down.
- Number the steps. Each step says what to do and **which tool** does it.
- **Show, don't just tell.** Include a worked `## Example` — "operator says X →
  the skill produces Y" — and a `## Troubleshooting` block for the predictable
  failures (no data, missing integration, ambiguous account).
- **Explain the reasoning, don't shout it.** Prefer "the stage field lies, so
  confirm movement from activity" over "ALWAYS check activity." All-caps ALWAYS /
  NEVER is a yellow flag: if the model understands *why*, it generalises; if it's
  just obeying a rule, it breaks on the first case you didn't foresee. Reserve
  emphasis for the one or two things that are genuinely load-bearing.
- End with the output template — the exact shape of the deliverable — so every run
  produces the same clean thing.

Keep the whole body focused and under ~5,000 words. Depth that isn't needed on
every run is depth that belongs in a follow-up, not in the always-loaded procedure.

## Step 4 — Test the triggers (for real)

A description only helps if it fires at the right times, so don't ship it on a
guess — test it. Two ways, depending on where you are:

**Before it's saved**, reason it through: write ~6 phrases, some that *should* load
the skill and some that should *not* (the neighbouring jobs), and judge each against
the description. This catches the obvious misses fast.

**Once it's saved**, run it for real: call `test_skill_triggers` with the skill
name. It generates realistic should-load / should-not-load messages, routes each
against the WHOLE library (so it catches a phrase a neighbour steals), and returns
the accuracy plus exactly which phrases mis-fired. You can also pass a candidate
`description` to test a new wording without saving it.

Read the misses and fix the description — not the body:
- a **should-load that missed** → the description is missing the words the user
  actually types; add them.
- a **should-NOT that fired** → the description is too greedy; add a sharper
  "for Y use Z instead" clause.

Then re-test. Two or three passes usually gets it clean. Fix the description, not
the test — over-fitting the wording to the exact phrases just moves the problem.

## Step 5 — Hand it back to save

Show the operator the finished `SKILL.md` — frontmatter and body — and file it to
their vault as a draft with `propose_vault_file` (name it "Skill — <name>.md")
so they have it. Then tell them plainly how to make it live:

> Paste this into the skill editor at **Connect → Skills → New skill**. It starts
> private to you; publish it to the workspace when you're happy with it. You can
> also drop the same `skills/<name>/SKILL.md` into your connected GitHub repo and
> it will sync in.

## Iterating on a skill that already exists

Skills are living documents. If the operator says a skill mis-fires or gives
inconsistent results, diagnose from the symptom:

- **Under-triggers** (never loads when it should) → the description is too vague or
  missing the words they actually use. Add detail and the real trigger phrases.
- **Over-triggers** (loads for the wrong thing) → add an explicit negative trigger
  ("not for Y — use Z") and make the description more specific.
- **Loads but the result is inconsistent** → the body is too vague, or the critical
  step is buried. Move the key instruction to the top, tighten the steps, add the
  worked example, and explain the *why* behind the load-bearing rule.

## Example

**Operator:** "Every Monday I pull the accounts that replied last week and haven't
been followed up, and I draft a note to each. Can Root just do this?"

**You:** Interview briefly — what counts as "replied", what the note should sound
like, what to do when there's no reply that week. Then write a `weekly-reply-sweep`
skill: description with the trigger phrases ("my weekly reply sweep", "who replied
that I haven't followed up") and a "not for cold re-engagement — use re-engage"
clause; a body that pulls the replies, ranks by fit, and hands each to
`draft-outreach`; a troubleshooting note for "no replies this week." Dry-run the
triggers, file the draft to their vault, and point them to the editor to save it.

## Troubleshooting

- **The job is really a one-off** → don't build a skill; just do the task. Skills
  are for work that repeats.
- **An existing skill already covers it** → point them to it and, if it mis-fires
  for them, iterate that skill's description instead of forking a near-duplicate.
- **It needs code/execution** → Root skills are prose procedures over Root's tools,
  not code sandboxes. If a job genuinely needs a script, capture the *procedure* and
  note the manual step; don't pretend the agent can run code it can't.
