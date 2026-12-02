---
name: Build ICP
order: 2
match: [icp, ideal customer, ideal customer profile, who should we sell to, best customers, who are we winning with, anti-icp, disqualifiers, buyer personas]
description: Build the Ideal Customer Profile (ICP) from real data, the won, lost and churned deals, the accounts behind them and what was said on their calls, then put it in the GTM Brain as the ICP every score is measured against, with its segments and personas, and write the evidence as four short documents in your own host. Use when someone asks to build, refresh, update or rebuild the ICP, define the ideal customer, work out who to target or who to stop selling to, compare best and worst customers, create buyer personas, define an anti-ICP or disqualifiers, or says "build my ICP", "who should we sell to", "refresh the ICP", "who are we winning with", "why do we lose", "what does our ideal customer look like". Works from deals and calls; never starts by interviewing the person. It defines the ICP; to score accounts against it, use Classify and score accounts.
---

# Build ICP

Build an Ideal Customer Profile by mining what actually happened: which deals were won, which were lost,
what those companies and buyers looked like, and what was said on the calls. The result is the
workspace's ICP in the GTM Brain (brain/icp/core.md, the definition every score in Root is measured
against), its segments and personas, plus four short evidence documents you write in your own host.

**Who reads this.** The ICP feeds the scoring model, and Classify and score accounts reads the brain's ICP
files to explain scores. So write for a scorer: clear patterns, ranked signals, concrete thresholds. Not
narrative, not long justifications.

## What this skill needs

**Data**

- Closed CRM deals, won and lost (and churned accounts if the CRM tracks churn): amount, stage history,
  created and close dates, source, loss reason, owner. From Root's synced CRM, or from your own CRM
  connector (HubSpot or Salesforce) when Root has none.
- The accounts and people behind those deals: industry, headcount, funding, region, titles.
- Calls and emails on lost and won deals: why they really bought or walked away.
- The GTM Brain: the current ICP (brain/icp/core.md), its segments and the personas.

**Root tools:** `whoami`, `brain`, `find`, `context`, `conversations`, `search`, `sql`, `metrics`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: use your own CRM connector if you have one (closed deals for the last 12 months with
  their accounts). Neither: stop and tell the person to connect HubSpot or Salesforce in Root (Settings >
  Integrations) or to give you a CRM connector. There is no ICP without closed deals.
- No calls or emails: say so before you start. Without them the structured analysis (step 1) still
  works on CRM data alone: firmographics, deal size, cycle length, where deals die. The lost-deal
  deep-dive (step 2) can't run, so loss reasons rest on the CRM field and are marked thin. Tell them to
  connect a note-taker and email in Root (Settings > Integrations) to read the real reasons.
- No `metrics` in whoami's tools: this is a self-hosted Root, and `metrics` is part of Root Cloud.
  Read the counts with `sql` over the warehouse views instead, say they come from your own queries and
  not from Root's definitions, and never estimate a number you could not query.

## The GTM Brain

The ICP lives in the GTM Brain as brain/icp/core.md. Read `brain { action: "read" }` first (brain/BRAIN.md),
then `brain { action: "file", path: "brain/icp/core.md" }`: it is the ICP the scorer reads, so keep what is
still true. A segment is its own file in brain/icp/ that links the personas it buys through. Buyer
personas are files in brain/personas/, suggested with evidence
(`brain { action: "propose", section: "personas", title, fields, links, evidence }`).

## How to think about it

Don't interview the person. Their deals and calls have the answers. Pull the won and lost deals, look at
the companies and people behind them, read what was said, and let the data tell the story. When the data
genuinely can't answer something, write it under **Data gaps** in the Win-loss document and raise it as
a follow-up after the run. Don't pad the other documents with gap notes.

**A reality check on structured fields.** Loss reason, competitor and similar fields are usually sparse
or unevenly filled. Read alone, they produce confident nonsense. Treat a low fill rate as a warning, not
as truth. That's why step 2, reading the actual calls of lost deals, is required when calls exist.

- **What good looks like.** Patterns with counts and quotes, ranked signals and concrete thresholds a
  scorer can use. A single deal is an anecdote, not a pattern.
- **Common mistakes.** Interviewing the person instead of reading the deals. Trusting sparse CRM fields.
  Building from open deals. A long narrative nobody scores against.

## What you can set up

- **Build or refresh the ICP now.** Right for "build my ICP": the ICP, its segments and personas in the
  GTM Brain, and four evidence documents in your own host.
- **Refresh it every quarter.** The same run on a schedule in the person's own agent (for example a
  Claude Code scheduled task with the prompt "Refresh our ICP with the Build ICP skill"). Each run
  proposes a new version of the ICP; the brain keeps the earlier ones.

## How to build each

You do the work yourself. The ICP, its segments and the personas go into the GTM Brain as suggested
changes the person accepts. The evidence documents and the summary of the run are yours to write in your
own host (an artifact, a canvas or markdown). Nothing else is saved into Root.

### Build or refresh the ICP now

#### Before you start

1. Read the current ICP: `brain { action: "file", path: "brain/icp/core.md" }`, and the segments with
   `brain { action: "list", folder: "icp" }`. If there is one, this run refreshes it: keep what the data
   still supports, change what it doesn't, and say what changed at the end.
2. See what fields the workspace has on companies, people and deals, including its own (industry,
   headcount, funding, source, competitor, loss reason, plan, region, anything custom): `sql` over
   `root_sql.accounts`, `root_sql.people` and `root_sql.deals` (the `properties` column holds the CRM record as sent), or
   your own CRM connector's field list.
3. Check there's enough to learn from: `find { kind: "deals" }` with `filters: { status: "won" }` and
   `{ status: "lost" }`, or one `sql` count by stage. Rough guide: 10+ won and 10+ lost gives real
   patterns. With fewer, still run, but say plainly the ICP is early, lean more on the calls, and mark
   thin findings as such. With no closed deals at all, stop: say so, and offer to draft a starting ICP
   from the company's website and the calls so far, clearly marked as a hypothesis to refresh once
   deals close.

#### Step 1: Structured analysis

Pull the cohorts with `find { kind: "deals" }` and `filters: { status: "won" }` or `{ status: "lost" }`,
page through them all, and open accounts with `context { focus: "<account id>", intent: "account_review" }`
where you need their fields. For counts and distributions across many deals, one `sql` query beats
paging (win rate by industry band, median cycle, loss rate by stage from `deal_stage_history`). Churned
accounts are `find { kind: "accounts" }` with `filters: { stage: "churned" }`. Skip any dimension whose
field is missing or mostly empty; note it for Data gaps.

**Company patterns** (from accounts):
- Industry: usually noisy free text. Consolidate into a handful of higher-level buckets before counting.
- Headcount and revenue bands
- Funding stage, company age
- Geography
- Any workspace field that looks like it separates wins from losses

**Deal patterns:**
- Win, loss and churn counts and rates
- Deal size distribution
- Sales cycle length (created to close)
- Source or channel
- Stage where losses happen (stage-by-stage loss rate)

**Buyer patterns** (people on won deals: `find { kind: "people" }` with `filters: { account }`, or the
people in `context`):
- Titles, normalised into role buckets (Founder/CEO, Sales leadership, RevOps, Marketing, Eng/Product,
  Sales IC, Finance, Other). Adjust buckets to the customer base.
- Seniority and department if present
- Who was the champion and who signed, by company size

**Anti-ICP baseline** (structured only, a starting point for step 2):
- Top loss reasons where the field is filled
- Industries and sizes that over-represent in losses
- Competitors named in any competitor field

#### Step 2: Lost-deal deep-dive (required when calls exist)

Structured numbers underfit the lost cohort. Read what actually happened.

**Pick the sample.** Lost deals (and churned accounts) with no loss reason, most recent activity first,
because recent ones have usable calls and emails. Aim for 20 to 30, spread across lost, churned and
disqualified. Skip deals with no conversations.

**For each, read the conversations.** `conversations { account }` lists the cards. Open the last one or
two with `conversations { ref }` (use `find: "price"`, `"competitor"`, `"decided"` and the like to read
only the passages that matter). `conversations { search: "why we went with", account }` and
`search { q: "chose another vendor" }` help too.

Record one row per deal with the same six answers:

1. **Primary reason**, from a closed list: `missing-feature`, `chose-competitor`, `went-silent`,
   `price`, `trial-never-engaged`, `champion-left`, `onboarding-problem`, `scope-too-big`,
   `wrong-use-case`, `compliance-or-security`, `timing-not-ready`, `no-budget`, `other`.
   Adjust the list to the product before you start and keep it fixed for the whole sample.
2. **Feature gaps** they named
3. **Competitor** they chose, if any
4. **Company traits** that predicted the loss
5. **Warning signs** before the loss
6. **Recoverable** later, or **permanent**

Keep this table in your working notes. It's the evidence for the Anti-ICP and Win-loss documents; its
rows are not published.

Also read three to five won deals the same way (`conversations { account, tags: ["section:objections"] }`
is a good start): what triggered the purchase, what they were using before, what they say they care
about. That's the win side of Win-loss.

#### Step 3: Synthesis

From steps 1 and 2, work out:

- **Real loss reasons**, distributed, from the deep-dive (not the structured field)
- **Feature gaps**, ranked by how many lost deals cited each
- **Who beats us**: competitors, structured and deep-dive, saying which source each came from. The
  deep-dive usually surfaces several times more than the field.
- **Persona mistakes that predicted losses**: the wrong person on the demo, the wrong buyer type
- **Warning signs before silent losses**
- **Acquisition channel mix** for wins (check every refresh; it shifts)
- **What they replaced**: prior tools or incumbents on wins
- **Buying triggers**: the trigger × prior-tool situation behind wins
- **The sweet spot**: the firmographic band with the best win rate and enough volume to matter

#### Output

**1. The ICP itself.** Propose it into brain/icp/core.md in the workspace's ICP layout:
`brain { action: "propose", path: "brain/icp/core.md", text, evidence, reason }`. Open
`references/icp-layout.md` for the exact sections. They are what the scoring model reads: The buyer, Who
is a fit (segments with a 0 to 100 anchor score, best first), Who is NOT a fit (hard disqualifiers),
Trigger signals, Anchors. Keep the `<!-- root:icp start -->` block if the current ICP has one; Root
writes what it learned from closed deals there. When the person accepts it (or an admin asks you to
write it directly with `brain { action: "write" }`), the scorecard is rebuilt from it.

**2. Segments and personas.** Each fit segment in the ICP with real volume gets its own file in
brain/icp/ (`brain { action: "propose", section: "icp", title: "<segment>", body, links, evidence }`):
every file in that folder other than core.md is read as a segment and scored on its own, so put nothing
else there. Each buyer persona goes into brain/personas/ (`brain { action: "propose", section: "personas",
title, fields, links, evidence }`). Search first (`brain { action: "search", q }`): a segment or persona
that already exists gets its file updated (propose with its `path`), not a second file.

**3. Four evidence documents.** Write them in your own host, not in Root. Open
`references/page-templates.md` for what each holds:

- **ICP**: sweet spot, segments, sizes, funding, incumbents, triggers
- **Buyer persona**: who buys and who champions, by company size
- **Anti-ICP**: disqualifiers, real loss reasons, gaps, competitors, warning signs
- **Win-loss**: conversion patterns, prior-tool and persona indexes, data gaps

Each opens with `## Summary`: two or three sentences, the single most important takeaway for scoring.

#### Writing style

- Back every claim with a count: "12 of 34 won deals", never "most".
- Don't name accounts as evidence. Describe the pattern: "mid-contract with an enterprise incumbent:
  near-impossible to switch". Names live in Anchors only.
- Tables for distributions.
- Each document under about 150 lines.
- Clear thresholds over hedges: "headcount over 500 AND an enterprise CRM contract".
- Data gaps go only in Win-loss.

#### After the run

Tell the person, briefly, in your own host:

- The ICP, segments and personas are suggested in the GTM Brain, waiting for them to accept
  (`brain { action: "proposals", folder: "icp" }` lists them). Once accepted, the scoring model follows.
- The four evidence documents, in your host.
- If this was a refresh, the two or three biggest changes.
- Which parts were limited by thin or missing data.
- Two or three concrete fixes that would make the next refresh better ("fill Loss reason on lost deals",
  "add Industry to companies", "add a Competitor field"), as optional next steps.
- The natural next move: "Want me to score your accounts against it?" (Classify and score accounts).

#### Versions

Each accepted run is a new version of the ICP; the brain keeps the earlier ones. Keep the evidence
documents dated in your own host, so the next refresh can compare with them.

### Refresh it every quarter

The same run as above, on a schedule in the person's own agent, not in Root. Suggest a quarterly
scheduled task in their agent with a one-line prompt ("Refresh our ICP from the last 12 months of closed
deals with the Build ICP skill"). Each run reads the accepted ICP first, so it says what changed since
the last one.

## What this skill does not do

- Score accounts: use Classify and score accounts.
- Interview the person for missing data; gaps become follow-ups.
- Draft outreach, build lists, or change deal stages or CRM fields.
