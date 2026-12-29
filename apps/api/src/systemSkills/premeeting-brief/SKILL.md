---
name: Pre-meeting brief
domain: pipeline
order: 9
match: [pre-meeting brief, premeeting brief, meeting brief, meeting prep, prep for my meeting, prep me, before my meeting, before the call, call prep, brief me, who am i meeting]
description: Prepare a rep for a meeting from what memory holds about the account: who is attending and what each cares about, where the deal stands, what is still open from earlier conversations, the questions worth asking, and the objections they will likely raise with the answer that worked. One brief for one meeting now, or a brief for each of the day's external meetings from a morning run scheduled in your own agent. Use for "prep me for my call with Harborline", "brief me before tomorrow's meeting", "meeting prep", "what should I know before I talk to them", "set up briefs before my meetings". Do NOT use for the objections themselves across the book (use Objections) or for a review of the whole pipeline (use Pipeline review).
---

# Pre-meeting brief

The minute before a call is when a rep reads anything. A brief that fits on one screen and says who is in
the room, where the deal stands, what is still open and what they will push back on is worth more than a
perfect account plan nobody opens.

## What this skill needs

**Data**

- The meeting: when, who is invited. From the calendar the account is on: your own calendar connector
  (Google Calendar or Outlook), or the person tells you.
- The account, its people and its deal: from Root's synced CRM, or from your own CRM connector (HubSpot
  or Salesforce) when Root has none.
- Earlier calls and emails with the account: what was said, what is still open, what they pushed back on.
- The GTM Brain: personas, objections, competitors, proof points, voice, and Pipeline domain memory (`brain { action: "domain", domain: "pipeline" }`) for current pipeline decisions and themes.

**Root tools:** `whoami`, `brief`, `conversations`, `search`, `find`, `brain`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected. Then check you have a calendar connector of your own.

- No calendar connector: ask the person which meeting and who is coming. For briefs every morning you
  need one; tell them to add a calendar connector to their agent.
- No calls and no email in Root: say so. Without them the brief has the people, the deal and the GTM
  Brain's answers, but no "Open from earlier" and no account-specific Likely objections. Tell them to
  connect a note-taker and email in Root (Settings > Integrations).
- No CRM in Root and no CRM connector of your own: the brief has no deal stage or amount. Say so and
  write the rest.
- An account Root has never seen: say it is a first meeting and brief from the GTM Brain (the persona
  each attendee matches) and what the attendees' emails and company domain tell you.

## The GTM Brain

Read the GTM Brain before writing: `brain { action: "read" }` gives brain/BRAIN.md first (the rules and the map),
then follow its links (`brain { action: "file", path: "<path>" }`) to the persona each attendee matches, the
response that works for each likely objection (brain/objections/), and how we win against a competitor
they named (brain/competitors/), with the proof points in brain/VALUE-PROP.md and the voice in
brain/VOICE.md. Each file links to the files related to it. The brain is the source for those answers.

## How to think about it

- **What good looks like.** Short and scannable: the people (name, role, what each cares about), where
  the deal stands in one line, what is open from earlier conversations (promises, questions, a pending
  document), two or three questions worth asking, and Likely objections. Under a page.
- **Read before you write.** Every line comes from memory: the account, its deals, its last calls and
  emails. A brief that guesses ("they probably care about ROI") is worse than none.
- **Likely objections are the most useful part.** What this account raised before (date and the buyer's
  words) and what similar accounts raise, each with the answer that worked from the GTM Brain's
  Objections. No objections in memory: leave the section out, never fill it.
- **Where the deal stands, plainly, and what the CRM still says.** Say the verdict as strong as the
  evidence: a buyer's stated reason plus a hard signal (a cancel, a pushed date) is "effectively lost to
  X" or "probably not renewing", not "at risk". Then the CRM line from `brief`'s WHERE THE CRM DIFFERS: a
  departed contact still on the deal, a stage, amount or close date the conversations contradict, each
  with where the truth lives ("the pricing call on 28 Aug", "the order form attached on 3 Sep").
- **Open promises, logged or not.** For each promise, discount or commitment from earlier conversations,
  say whether it is in the CRM and whether the people who must deliver it know.
- **Common mistakes.** Restating the whole account history. Listing everyone at the company instead of
  who is in the meeting. Questions the rep could have asked last time. Stale facts presented as current.

## What you can set up

- **One brief now.** "Prep me for my call with Harborline": right for the next meeting.
- **A brief for each of the day's meetings.** A run scheduled in the rep's own agent each morning (for
  example a Claude Code scheduled task with the prompt "Brief me for today's external meetings with the
  Pre-meeting brief skill"). It reads the day from the rep's calendar connector and writes one brief per
  external meeting. Right when the rep has more than a couple of meetings a week.
- **Likely objections in it.** Always on in the brief when memory has them. It gets better once the
  GTM Brain's Objections have responses (see the Objections skill), because each objection then carries
  its answer.

## How to build each

You do the work yourself and write the brief in your own host (chat, an artifact or markdown). Nothing
is saved into Root; a brief is for this one meeting.

### One brief now

1. `brief { focus: "<account domain or attendee email>", intent: "meeting_prep" }` for the account, its
   people and deal.
2. `conversations { account: "<account id>", since: "<90 days ago>" }`, then the last one or two calls with
   `conversations { ref: "<source ref>" }`.
3. `search { q: "<account name>", account: "<account domain>" }` for what memory knows by topic, and
   `conversations { account: "<account id>", tags: ["signal:objection"] }` for what they pushed back on.
4. `brain { action: "read" }` and the linked objection, persona and competitor files
   (`brain { action: "file", path: "<path>" }`) for the answer to each objection, the persona each
   attendee matches and how we win against a competitor they named.
5. Write the brief: Purpose and objective, Who is attending, Where the deal stands, Open from earlier,
   Questions to ask, Likely objections (only when there are any).

### A brief for each of the day's meetings

- Each morning, read today's meetings from the rep's calendar connector. Keep the external ones: at
  least one attendee outside the rep's own email domain. Skip internal and personal meetings.
- For each, run One brief now with the attendees' emails as the focus. One brief per meeting, in the
  order of the day.
- The rep's own focus ("always include the champion's last email") goes in the scheduled prompt.
- Send it by email or Slack only when the rep asks, through their own connectors.

## What this skill does not do

- A full account plan: read the account with `brief { focus: "<account>", intent: "account_review" }`
  and write the plan directly.
- A summary or follow-up after the call: read the call with `conversations { ref: "<source ref>" }` and
  write it directly.
- The objections across the whole book: use Objections.
