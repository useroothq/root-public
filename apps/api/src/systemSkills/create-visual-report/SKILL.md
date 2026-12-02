---
name: Create visual report
order: 5
description: Answer one question with a visual report saved under Artifacts, Reports: a headline that states the finding, the three or four numbers behind it, the charts and the table that prove it, and what to do about it. Use when someone asks a question worth keeping ("why did win rate drop?", "where does our pipeline come from?", "how did Q3 go?", "which reps are behind?"), or asks for a report, an analysis, a breakdown, a QBR or board slide's numbers, "chart this", "graph this", "visualize", "show me the data", "put this in a report I can share". For a view someone checks every week, use Create interactive dashboard instead.
---

# Create visual report

A report is a saved answer to one question. It opens with the answer, in one sentence, then shows only
the evidence that supports it. It lives in Artifacts > Reports, where the person can share or download
it. The test of a good report: someone who reads only the headline knows the answer, and someone who
reads to the end trusts it.

## Data integrity

This matters more than anything else in this skill.

**Every number, name and row comes from the workspace at the moment the report opens**, through
`ownable.aggregate` and `ownable.query`. Never type a number, a deal, an account or a total into the
HTML, not even "just a few", not even ones you fetched a minute ago. A typed figure can't be told apart
from a real one, it goes stale, and invented pipeline numbers are the worst thing a report can ship.

The only exception is your **headline and the "what it means" lines**, which you write after looking at
the data. So:

1. **Explore first, with the tools**: `find`, `deals`, `conversations`, `pulse`, `activity`. Work out
   the answer and the numbers that prove it.
2. **Build the report so it computes those same numbers live.** Then the headline and the live numbers
   agree on the day you write it.
3. **Write the headline about the pattern, not a figure that will drift**: "Enterprise deals now drive
   most bookings" holds as numbers update; "Enterprise was 61.3% of bookings" doesn't. Where a figure
   belongs in the headline, compute it live and put it in with a short script, never by hand.
4. **Check before you save**: the counts the report shows match the counts you found while exploring.
   Spot-check three names in any list against `find`. If you cap a list, label it ("Top 20 of 91") with
   the total from the data.
5. **When the data can't answer**, say so in the report ("Loss reasons are recorded on 9 of 40 lost
   deals, so this reads the calls instead") rather than filling the gap.

Updating a report means changing what it computes, never patching a number in it.

## Before you start

1. **Pin down the question.** If the ask is vague ("a report on Q3"), restate it as one question and
   confirm in a line: "I'll answer: what drove Q3 bookings, and what changed from Q2. Good?"
2. **Get the contract**: `dashboards { action: 'runtime' }`. Open `references/artifact-kit.md` for the
   blocks, the bridge and a skeleton.
3. **Read the data model**: `records` with no arguments, for the real object and field keys.
4. **Ask who it's for** if it isn't clear: just them (`private`) or the team (`workspace`).

## Steps

1. **Explore and find the answer** (see Data integrity). Compare, don't just count: this period vs. the
   last, one segment vs. another, won vs. lost. A finding is a difference.
2. **Plan the report in four parts**, in this order:
   - **Headline**: `<h1 class="ownable-headline">`, one sentence stating the finding.
   - **The numbers**: a grid of two to four number tiles that prove the headline, each with the
     comparison on its sub line (`ownable-up` or `ownable-down`).
   - **The evidence**: one to three chart tiles, each showing one part of the argument, then a table of
     the records behind it when it helps (the deals, accounts or reps the finding is about).
   - **What to do**: up to three short lines, concrete actions with owners where they're obvious. This
     is the only prose in the report.
3. **Choose charts for the argument.** A change over time: line. A comparison: bar, sorted. A mix
   shifting over time: stacked bar. Not pie charts. One idea per chart.
4. **Apply the Filter** (`ownable.filters.since`) to time-based numbers unless the question fixes its own
   period (then compute from that period and say it in the tile titles).
5. **Save it**: `dashboards { action: 'create', kind: 'report', title, description, html, data_sources,
   visibility, source }`. Title: the question in a few words ("Q3 bookings", "Where pipeline comes
   from"). Description: the headline.
6. **Reread it once** with `dashboards { action: 'get', id }` against the checklist in Data integrity.

## Output

In the reply, give the answer itself, then where it is:
- The headline and the two or three numbers behind it, in a few lines.
- "The full report is in Artifacts > Reports: <title>", and who can see it.
- What the data couldn't show, if anything, and the fix.
- One follow-up offer: a deeper cut, the same report for another period, or a dashboard if they'll want
  to watch this every week.

## Style

- Numbers first, words second. No introductions, no methodology section, no "insights" paragraphs.
- Counts behind every percentage ("38% · 12 of 32").
- Sample size where it's small ("based on 8 deals").
- Plain words: "won", "lost", "pipeline", not "conversion efficacy".

## What this skill does not do

- Build a view to check every week (Create interactive dashboard)
- Change data in the workspace
- Pull data from outside Root
