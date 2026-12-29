---
name: Coach reps from their calls
domain: pipeline
order: 6
match: [coach, coaching, coach my reps, call review, review my calls, rep feedback, call feedback, how did the team sell, how are my reps]
description: Coach each rep from their own recorded calls over a period, usually the past week. Finds two things they did well and one thing to change, each with a short quote and a link to the call, and lists the objections they met, how they answered and whether it worked. One short readout per rep, or one team readout with a section per rep, written in your own host. Use for "coach my reps", "weekly coaching for Dana", "how did the team sell this week", "what should Tom work on", "review my calls from last week", "coaching report", "how are my reps handling pricing objections". Needs recorded calls: without them it cannot run. Do NOT use for preparing answers to an objection before a meeting (use Objections or Pre-meeting brief) or for why deals were won or lost (use Win/loss).
---

# Coach reps from their calls

A short coaching readout for each rep, built only from what they actually said on their calls this period:
two strengths to keep, one change to make, and how their objection handling went. Reps improve fastest
from their own words, one thing at a time, and managers rarely have the hours to listen to every call.

## What this skill needs

**Data**

- Recorded calls (transcripts from a note-taker) for each rep in the period. This is the coaching
  material. Emails, notes and CRM fields are not.
- The reps' accounts and deals (owner, stage), to find their calls and see what happened after an
  answer. From Root's synced CRM, or from your own CRM connector (HubSpot or Salesforce) when Root has none.
- The GTM Brain: the team's call rubric, its Objections (brain/objections/), and Pipeline domain memory (`brain { action: "domain", domain: "pipeline" }`) for recurring themes and decisions.

**Root tools:** `whoami`, `find`, `conversations`, `brief`, `search`, `brain`, `skills`.

**Check before you run.** Call `whoami` first. It says whose book you can see and whether Root has a
note-taker, an email account and a CRM connected.

- No note-taker: stop. Tell the person this skill coaches only from what reps said on recorded calls,
  so it cannot run yet, and to connect a note-taker in Root (Settings > Integrations). Without calls
  there is nothing honest to coach from; do not coach from emails or CRM notes instead.
- A member key: you see only your own book. Coaching a team needs a manager or admin key. Say so.
- No CRM in Root: find each rep's calls by the people on them, or use your own CRM connector for the
  owner of each account. Without any CRM, "worked?" on an objection can only be judged from later calls.

## How to think about it

Every point stands on a real moment. A strength or a change without a quote from the rep's own call is an
opinion, and reps rightly ignore opinions. If the calls don't show it, it doesn't go in the readout.

- **What good looks like.** Two strengths to keep and one change to make, each on a real moment, and how
  the rep's objection handling went. Short enough to read in two minutes.
- **Judge answers by what happened next.** An objection answer "worked" when the buyer agreed to a next
  step, the objection never came back, or the deal moved. Compare with the GTM Brain's Objections
  when it has that objection: when a better answer is already written down, say so.
- **Common mistakes.** Five changes at once. Coaching from a single lucky line. Scoring calls again with a
  scale of your own when Root already scored them. Posting coaching in a channel.

## What you can set up

- **Coaching now.** One rep or the team, for the last week: right for "coach Dana" or "how did the team sell".
- **Every Friday.** The same coaching, on a schedule in the manager's own agent (for example a Claude
  Code scheduled task with the prompt "Coach my reps on this week's calls with the Coach reps skill").
  Each run keeps its readout, so the next can say whether last week's change stuck.

## How to build each

### Coaching now, for one rep or the team

#### Before you start

- **Settle who and when.** The rep (or reps) and the period. Default to the last 7 days when nothing is
  said, and to every rep with calls in that period for a team request. A scheduled run passes both.
- **Know who the reps are.** `whoami` says whose book you can see. A member key sees only its own book:
  coaching a team needs a manager or admin key. If you can't see a rep's calls, say so instead of
  coaching from half of them.
- **Read the team's standard.** `skills` for guidelines, and `brain { action: "search", q: "coaching" }` for the
  team's call rubric. For the objection handbook, read the GTM Brain's Objections:
  `brain { action: "read" }`, then `brain { action: "list", folder: "objections" }`. It is kept current each month; when it is empty,
  try the Brain's objections folder (`brain { action: "list", folder: "objections" }`). When the team has written down how a good call goes or how to answer
  an objection, coach against that, in its words, not against your own idea of it.

#### Steps

1. **Find the rep's calls.** `find { kind: "deals" }` with `filters: { owner: "<rep email>", status: "open" }`
   and `find { kind: "accounts" }` with `filters: { owner: "<rep email>", last_activity_after: "7d" }`
   give the accounts they work. Then `conversations { account, since, until }` for each account, keeping
   calls only (not email threads) and skipping internal ones (`call_type` internal). Two to ten calls is
   a normal week; fewer than two is too thin to coach from, so say that and stop for this rep.
2. **Read Root's call reviews first.** `brief { focus: "<account id>", intent: "account_review" }` shows the latest call's scorecard: a score per
   dimension with the exact moment behind it. Root already scored the call against the team's rubric,
   so use those scores and moments; don't score the call again with a scale of your own.
3. **Read the calls themselves.** `conversations { ref }` for each call's words, with `find` to jump to
   the moments that matter (the opening, the questions asked, pricing, next step, any pushback). You can
   read a rep's own words only when you were on the call or the rep turned on **Share meetings**
   (Settings > Profile > Permissions): then every business meeting of theirs opens to the team and its
   agents. A call that comes back locked was not shared with you: use its card only and quote nothing
   from it. For a rep with Share meetings off, coach from shared memory (`search`, `brief`: what the
   buyers said, each point with at most one short quote) and say so at the top: "Coached from shared
   memory: <rep> hasn't turned on Share meetings, so their own words weren't read." Never coach from a
   personal or internal call. How much is enough: every call in the period, skimmed; the strongest and weakest two read
   closely.
4. **Pick two strengths and one change.** Look for patterns across calls, not one lucky line: a habit
   that shows up two or three times is worth naming. The change is the single thing that would most
   move this rep's deals, often a missing next step, talking over the buyer, or skipping discovery
   before the demo. One change, because a rep handed five changes makes none of them. For each, take
   one short quote (one or two sentences, the rep's or the buyer's exact words) and the call it came
   from.
5. **List the objections.** `conversations { account, tags: ['signal:objection'], since }` finds the
   calls where buyers pushed back; read around each with `ref` and `find`. For each objection: what the
   buyer said, how the rep answered, and whether it worked. "Worked" comes from what happened next, not
   from how the answer sounded: the buyer agreed to a next step on the call, the objection never came
   back on a later call, or the deal moved (`find { kind: "deals" }` with `filters: { account: "<domain>" }`,
   then `brief { focus: "<deal id>" }`). When
   nothing has happened yet, write "too early to tell". Compare the answer with the GTM Brain's
   Objections when it has that objection, and say when a better answer is already written down.
6. **Hand it over.** One readout per rep, or one with a section per rep when the manager asked for the
   team, written in your own host (an artifact or markdown). Coaching is personal: never post it where
   the whole team reads it. When they want it every week, the manager schedules it in their own agent
   and sends each rep only their own section.

#### Output

One readout per rep, short enough to read in two minutes:

```
# Coaching: <rep>, <period>
<n> calls reviewed · <n> objections met

## Keep doing
1. <strength in one line>. "<quote>" (<account>, <date>, <call link>)
2. <strength in one line>. "<quote>" (<account>, <date>, <call link>)

## Change one thing
<the change in one line, and what to do instead next time>. "<quote>" (<account>, <date>, <call link>)

## Objections
| Objection | How it was handled | Worked? |
| <buyer's words, short> (<account>) | <rep's answer, short> | Yes: <what followed> / No: <what followed> / Too early to tell |
```

The call link is the call's page in Root when the card or scorecard has one, otherwise its source
ref. A team readout puts a two-line summary at the top (the pattern across reps, the objection that came up
most) and then one section per rep in the format above.

#### After the run

Tell the person which reps were skipped and why (no calls,
too few calls, calls locked), and offer one next move: suggest a better answer in the GTM Brain's Objections
(`brain { action: "propose", section: "objections" }`) when several reps fumbled the same objection, or a weekly run scheduled in their own agent if there isn't one.

#### Honest limits

- It needs recorded calls. Emails, notes and CRM fields are not coaching material for this skill.
- It never invents or tidies a quote. A quote is the exact words from the transcript; when you can't
  find the words, drop the point.
- A locked call is coached from its card only, and the readout says so.

### Every Friday

The same steps as Coaching now, for the last 7 days, run from a scheduled task in the manager's own
agent. Read the GTM Brain's Objections each run, so each objection is compared with the answer the team
already wrote down. Keep each week's readout (a dated file) and open last week's at the start: say
whether the one change from last week shows up in this week's calls.

## What this skill does not do

- Review one call right after it ends: read it directly with `conversations { ref: "<source ref>" }`.
- Prepare a rep for an objection before a meeting: use Objections, or Pre-meeting brief for one meeting.
- Explain why deals were won or lost: use Win/loss.
- Score calls or change the rubric: Root scores every call; the rubric is the team's.
- Rank or rate reps against each other: the readout coaches one person, it is not a performance review.

## Show it

Draw the result in your host (an artifact or canvas) when it can, from Root's numbers only. Per rep, the
scored moments as a row of red, yellow and green marks with one example quote each; the team's pattern as
a short ranked list. Keep each rep's view to that rep. Where your host cannot draw, use a table.
