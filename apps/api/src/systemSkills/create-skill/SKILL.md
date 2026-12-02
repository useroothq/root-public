---
name: Create skill
order: 1
description: Create new skills, change and improve existing ones, and test that they work. Skills run in the person's own agent on Root's small, fixed tool set; a skill never needs a tool of its own. Use when someone wants to make a skill from scratch, edit or tighten a skill, run test cases on one, or iterate on how well it performs. Also use when they say "save this prompt", "turn this into a skill", "automate this workflow", "I do this every week, can Root learn it", "make this repeatable", "write a playbook for the agent", or "share this with the team". Also use when the person corrects, disputes or pushes back on a result you produced by following a workspace or personal skill, even if they don't mention the skill.
---

# Create skill

A skill for making new skills and improving them until they do the job well.

A skill is a written procedure the agent opens and follows when a request matches it. It turns a job the
team has worked out how to do properly into something every agent does the same way, every time. A good
skill saves a person from explaining the same thing twice; a bad one makes every run worse in the same way.

The process, at a high level:

- Decide what the skill should do and roughly how
- Write a draft
- Write two or three test prompts and run them to check the skill works
- Show the person the results and ask for feedback
- Rewrite the skill from their feedback
- Repeat until they're happy
- Tune the description so the skill gets picked up for the right requests

Your job is to work out where the person is in that process and help them move forward. Maybe they say
"I want a skill for X": help narrow what they mean, write the draft and the test cases, run them, and
iterate. Maybe they already have a draft: go straight to testing. Maybe they say "skip the tests, just
write it with me": do that. Be flexible; the steps serve the person, not the other way round.

## What this skill needs

**Data:** whatever the new skill will read. Look before you write: a skill about deals needs CRM deals,
a skill about calls needs calls, a skill about positioning needs the GTM Brain.

**Root tools:** `whoami`, `my_desk`, and the tools the new skill will call (see references/tool-map.md).

**Check before you run.** Call `whoami` first. It says who the person is (an operator or a member),
and whether Root has a CRM, an email account and a note-taker connected. Tell the person when the skill
they want depends on data that isn't there ("this one reads your calls, and no note-taker is connected
yet: connect one in Root, Settings > Integrations"). Without that data you can still write and save the
skill; the test runs will only be as good as what it can read, so say which tests you could not run.

## How skills work in Root

Skills live in Root, not in local files, so every agent always gets the current version. They run in
the person's own agent (Claude Code, Claude, ChatGPT): the agent reads Root through a small, fixed set of
tools and writes the result where it works (an artifact, a canvas, a markdown file). A skill never needs
a tool of its own, and never saves pages or dashboards into Root. There are three groups, the same ones
the person sees on the Skills page in Root:

- **System**: ship with Root and every workspace has them (this skill is one). Read-only. A person can
  copy one into the workspace and change the copy; a workspace skill with the same name then takes over.
- **Workspace**: written by an operator (an owner or admin) for everyone, or for one GTM role such as
  `sdr` or `account_executive`. An operator shares it from the Skills page in Root; every change is
  logged and can be undone (`my_desk { changes: true }`, `my_desk { rollback }`).
- **Personal**: a skill a person keeps for themselves. Saved with `my_desk { save_title, save_body }`.
  Only they and their operators see it.

Every agent reads its skills through `my_desk`: no arguments lists them, `my_desk { skill: "<id>" }`
opens one, and `my_desk { skill: "<id>", reference: "<name>" }` opens one of a skill's reference files.
A skill also shows up as a slash command in clients that list them (Claude Code, Codex).

The tools a skill can call are these, and only these: `whoami`, `brain`, `metrics`, `audit_answers`,
`context`, `conversations`, `search`, `find`, `score`, `record`, `sql` and `my_desk`. Plus the person's
own connectors in their agent (their CRM, email, calendar) when Root doesn't hold the data. Read
`references/tool-map.md` when a skill needs data and you are not sure which tool holds it. A new job is a
new skill on top of these tools, never a new tool. A recurring run is a schedule in the person's own
agent (for example a Claude Code scheduled task), not something Root runs.

## Talking to the person

People who use this range from founders who write code to account executives who have never seen a
config file. Read the cues. "Workflow", "template" and "test case" are fine for most people. For
"frontmatter" or "YAML", say "the header at the top of the skill" unless they're clearly technical. If a
skill uses a tool, say what it does in plain words ("it pulls your lost deals"), not the call.

## Creating a skill

### Capture intent

Start from what's already in the conversation. If they said "turn this into a skill" after a piece of
work, the workflow is right there: the tools you used, the order, the corrections they made, what the
output looked like. Pull those out first, then fill the gaps with them. Confirm before moving on.

Settle four things:

1. What should this skill let the agent do?
2. When should it kick in? The phrases and situations.
3. What does a good result look like? A message, a table, a document in their host, a fact recorded
   in Root, a suggested change to the GTM Brain, a draft email?
4. Should we set up test cases? Skills with checkable output (facts recorded, a document with fixed
   sections, a score) benefit from them. Skills with subjective output (writing style, tone) often don't.
   Suggest the default that fits, and let them decide.

### Interview and research

Ask about edge cases, input formats, example outputs, what success means and what it depends on. Hold off
on test prompts until this is settled.

Look before you ask. If the skill is about deals, run `find { kind: 'deals' }` and see what fields and
stages the workspace really has. If it is about calls, list a few `conversations` cards. If it touches
custom fields, look at them with `sql` (the `properties` column of `root_sql.accounts`, `root_sql.people`
and `root_sql.deals`). A question you can answer yourself is a question you shouldn't ask.

### Write the skill

Fill these in from the conversation:

- **Name**: sentence case, a short verb phrase: "Prep for discovery call", "Weekly pipeline review",
  not "Discovery-Call-Prep" or "Pipeline Review Skill".
- **Description**: when it kicks in and what it does. This is the main thing that decides whether the
  agent opens the skill, so give it real care (see Description below).
- **Body**: the procedure.

Use the layout in `references/skill-anatomy.md`. In short:

```
---
name: Prep for discovery call
description: <what it does and when to use it, with the phrases people say>
---

# Prep for discovery call

<One paragraph: what this produces and why it matters.>

## What this skill needs
<The data it reads, the Root tools it calls, and the check before it runs: call whoami, say what is
missing and how to connect it, and what the skill can still do without it.>

## Before you start
<What to read first.>

## Steps
<Numbered, each with the tool and what to look for.>

## Output
<Exactly what the person gets: sections, length, written in the agent's own host.>

## What this skill does not do
<The near-misses, so the agent doesn't stretch it.>
```

### Writing style

Explain why, rather than stacking MUSTs. Today's models are capable; when they understand why a step
matters they handle the cases you didn't list. If you catch yourself writing ALWAYS or NEVER in capitals,
that's a sign to explain the reason instead. Keep the skill general, not tied to the one example in front
of you. Write a draft, then reread it as a stranger would and tighten it.

Keep the skill itself lean, under about 500 lines. Detail the agent only needs sometimes (a long
template, a field glossary, a scoring rubric) goes in a reference file the skill points to, so it loads
only when needed. Say in the skill when to open each one.

### Test cases

After the draft, write two or three realistic test prompts: what a real person would type, with real
names, numbers and a bit of mess. Not "do the task", but "can you prep me for the call with Dana at
Fernpoint tomorrow, they're the ones who went quiet after pricing". Share them: "Here are the test cases
I'd like to run. Do these look right, or should we add one?"

## Running and judging test cases

One continuous sequence; don't stop halfway.

1. **Run each test.** Open the draft as if you'd never seen it and follow it exactly on the test prompt,
   one test at a time. You wrote it, so you'll fill gaps without noticing; watch for the moments you
   used knowledge the skill doesn't give. Those are gaps to write in.
2. **Show the results.** Put each output in front of the person, as it would really look. Ask: "How does
   this look? Anything you'd change?"
3. **Note what happened.** For each test, keep a line: the prompt, what came out, what they said. Focus
   the next draft on the tests they had specific complaints about. No comment means it was fine.

When the output is checkable (facts recorded, a document with set sections, every account scored), check
it directly with the tools rather than eyeballing it.

## Improving the skill

This is the heart of it.

1. **Generalize from the feedback.** The skill will run thousands of times on prompts you'll never see.
   You're iterating on three examples because it's fast, but a fix that only works for those three is
   worthless. Rather than a narrow patch or a rigid rule, look for the general reason, and if something
   stubborn keeps failing, try a different framing or a different way of working.
2. **Keep it lean.** Read the runs, not just the outputs. If the skill sends the agent down an
   unproductive path (fetching data it never uses, asking questions it could answer), cut the part that
   causes it.
3. **Explain the why.** Even when feedback is terse or frustrated, work out what the person actually
   needs and write that understanding into the skill.
4. **Spot repeated work.** If every test made the agent do the same multi-step lookup, write that
   sequence into the skill once so future runs don't reinvent it.

Then rerun every test on the new version, show the results, and repeat until the person is happy, the
feedback is all positive, or you're no longer making progress.

## Description

The description is what the agent reads to decide whether to open a skill. Agents only reach for a skill
when a task is more than a quick lookup, so a perfect description can still be skipped for a one-step
request. Multi-step, specialised requests reliably pick it up when the description matches.

When you raise this with the person, frame it as matching: their own words help the skill get picked up
for the requests it's meant for.

Good descriptions:

1. **Cover the phrasings.** The verbs (prep, draft, review, build, score, summarise) and the nouns (call
   prep, QBR, pipeline review, account plan), and the casual versions.
2. **Name the records.** Accounts, people, deals, calls, emails, if the skill works with them.
3. **Think of the forgetful person.** What would they type if they'd forgotten the skill exists? "Help me
   get ready for Thursday with Acme" should open a call prep skill.
4. **Name the near-misses.** "Use for X. For Y, use the Z skill instead." Stops two skills fighting.

Test it: suggest the person try the exact phrase they'd use, a casual short version, and a related
request that should also trigger it, in a fresh session. If it doesn't trigger, widen the description.
If it triggers when it shouldn't, narrow it. `references/description-patterns.md` has worked examples.

## Managing skills

### Listing

`my_desk` lists every skill that reaches this person, with ids. Present them in the three groups:
System (read-only), Workspace, Personal.

### Editing

1. Find the skill and open it with `my_desk { skill }`.
2. Summarise what it does now in two or three lines.
3. Ask what to change.
4. Make the change and show the before and after of the part you changed.
5. Save it: a personal skill with `my_desk { skill, save_title, save_body }`. A workspace skill is
   changed by an operator on the Skills page in Root; give them the new text. Workspace changes are
   logged and can be undone (`my_desk { rollback }`).
6. Offer to rerun the test cases.

A System skill can't be edited. Offer to copy it into the workspace or into their personal skills under
the same name (the copy then takes over for them), and change the copy.

### Fixing a skill after it caused a mistake

When someone corrects a result you produced by following a skill, the next run repeats the mistake
unless the skill changes.

1. Fix the result first: record the right fact, redo the step, in this turn.
2. Find the instruction that caused it, or the check that's missing. If the skill was right and you just
   didn't follow it, say so and stop there.
3. Propose the smallest general change as before and after text ("check upcoming meetings, not only past
   emails", not "check Dana's Friday meeting"). Ask before saving. Leave sections that name an owner to
   that person.
4. If you had to guess what a custom field means, look at its values with `sql`, ask the person, and
   write the meaning into the skill so the next run doesn't guess.
5. Once saved, say it applies from the next run. Skip the test loop unless they ask for it.

A System skill can't be changed: say what went wrong, fix the result, and offer to make a workspace copy
with the fix.

### Removing

Confirm the name and group first. An operator removes a workspace skill on the Skills page in Root (it
can be restored with `my_desk { rollback }`). A System skill can't be removed.

### Sharing a personal skill with the team

Only an operator can, from the Skills page in Root: for everyone or for a role. Then offer to remove the
personal copy so there aren't two versions drifting apart. If the person isn't an operator, tell them an
owner or admin can share it there.

## Saving

Before saving, show the final text and get a yes. Then:

- **Personal**: `my_desk { save_title: "<name>", save_body: "<whole skill, header included>" }`
- **Workspace** (operators): save it as personal first, then share it from the Skills page in Root,
  for everyone or for one role.

Afterwards, say where it is ("It's on the Skills page in Root, under Personal") and that agents get it
on their next run. If it should run on a schedule, help them set that up in their own agent.

## What this skill does not do

- Run a skill on real work. Open that skill instead; this one is for writing skills.
- Write guidelines (standing instructions like an email voice or a discount rule). When what the person
  describes is a rule for the whole team, not a procedure, propose it into the GTM Brain
  (`brain { action: "propose", path: "brain/BRAIN.md", text, evidence, reason }`); a rule only for them
  goes in their own instructions file (brain/people/), which they can write.
