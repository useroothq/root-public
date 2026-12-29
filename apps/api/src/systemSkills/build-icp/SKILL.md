---
name: ICP review
domain: icp
order: 2
match: [icp, ideal customer, ideal customer profile, who should we sell to, best customers, who are we winning with, anti-icp, disqualifiers, bad fit, is our icp right, review the icp, refresh the icp, icp drift, buyer personas]
description: Review the Ideal Customer Profile against what actually closed. Root drafts the ICP when the GTM Brain is set up, retrains the scorer on every won and lost deal and suggests new signals every night; this review is the judgement on top. It checks the written ICP against the audit's ICP numbers and the learned signals, then proposes one clean ICP in the GTM Brain: every criterion marked Must have, Nice to have or Exclude with its evidence, and a bad-fit tier. Use for "is our ICP right", "review the ICP", "refresh the ICP", "who should we sell to", "who should we stop selling to", "define a bad fit", or once a quarter. It defines the ICP; to score or explain accounts against it, use Score accounts.
---

# ICP review

Root keeps the ICP alive on its own: it drafts brain/icp/core.md from the website when the GTM Brain is
set up, retrains the ICP scorer on every won and lost deal after each CRM sync, and every night suggests
the signals closed deals taught it that the written ICP does not say yet. What it does not do is decide.
This review does: it reads what Root already learned, checks the written ICP against what closed, and
proposes one clean version the team accepts.

## What this skill needs

**Data**

- Closed deals, won and lost, from Root's synced CRM. The audit's ICP checks and the scorer only run on
  deals Root holds.
- ICP domain memory and method nodes: `brain { action: "domain", domain: "icp" }` reads where the team stands (`brain/domains/icp/state.md`), confirmed ICP decisions (`brain/domains/icp/decisions.md`), buyer evidence themes (`brain/domains/icp/hearing.md`), and the list of ICP method nodes in one call. Open any node with `brain { action: "node", id: "icp/icp-definition" }` or `brain { action: "node", id: "icp/icp-drift" }`, and propose updated baselines/decisions back after the review.
- The GTM Brain: the current ICP (brain/icp/core.md), its segments, the personas, and the open ICP
  suggestions.
- Calls and emails on won and lost deals, for the why behind a criterion.
- Company size: each account's `headcount` (a number, or a range when that is what was said), from what
  calls and emails stated and the CRM's employee count. It is on every `find { kind: "accounts" }` row
  with `headcount_sources`, and in the `sql` accounts view as `headcount`, `headcount_min`,
  `headcount_max` and `headcount_source`.

**Root tools:** `whoami`, `metrics`, `brain`, `sql`, `find`, `brief`, `conversations`, `search`.

**Check before you run.** Call `whoami` first. It says whether Root has a CRM, an email account and a
note-taker connected.

- No CRM in Root: the ICP numbers cannot run. With your own CRM connector, send the deals to Root first
  through the GTM audit skill (`metrics { kind: "audit" }` with a `snapshot`), then come back. Neither:
  stop and tell the person to connect HubSpot in Root (Settings > Integrations).
- Fewer than about 10 won and 10 lost deals: say the ICP is early. Review the wording and the bad-fit
  tier, mark every criterion as a hypothesis, and change no score.
- No calls or emails: say so before you start. Without them the numbers still work, but each
  criterion's why rests on the CRM only. Tell them to connect a note-taker and email in Root (Settings >
  Integrations) for the buyers' own words.

## How to think about it

- **Start from what Root learned, not from scratch.** Never mine every deal by hand: the scorer has
  already learned from them, and the audit returns its verdict on every criterion. Your job is to read its results, test the written ICP against them and
  write the decision down.
- **One line per criterion.** Each criterion in the ICP is Must have, Nice to have or Exclude, with its
  evidence as `metrics` returns it ("B2B SaaS: Must have, won 41 of 52 decided deals, 79% win rate, 82%
  of won revenue"). A criterion with no evidence either way is a hypothesis and says so.
- **A bad-fit tier, always.** The Exclude criteria are the bad-fit tier: the companies the team should
  stop working, each with the evidence (more losses, lower win rate, churn). The audit's ICP-01 fails
  without it.
- **Drift is the finding.** Won revenue moving outside the written ICP (ICP-02), last quarter's wins
  moving outside it against the 18 months before (ICP-07), a win rate that is no better inside than
  outside (ICP-03), customers inside the ICP churning as much as the rest (ICP-04), open pipeline in
  bad-fit companies (ICP-06): each says the written ICP and the market disagree. Say which one moved,
  and change the ICP or the targeting, not both.
- **Segment by retention, not only by win rate.** Where renewals, churn or subscriptions exist, ICP-04
  says whether the ICP keeps and grows its customers. A segment that wins but churns is not a Must have.
- **Keep what still holds.** A criterion the data still supports stays as written. Say what changed and
  why; a review that rewrites everything is a new hypothesis, not a review.
- **Common mistakes.** Doing arithmetic yourself, or counting deals with `sql` when `metrics` has the number. Building from open deals. A criterion backed by one
  deal. A long narrative nobody scores against.

## What you can set up

- **One review now.** Right for "is our ICP right" or "refresh the ICP".
- **Every quarter.** The same review on a schedule in the person's own agent (for example a Claude Code
  scheduled task with the prompt "Review our ICP with the ICP review skill"). Each accepted run is a new
  version in the GTM Brain, so the next one compares with it.

## How to build each

You do the work yourself. The new ICP goes into the GTM Brain as a suggested change the person accepts;
the readout is yours to write in your own host (an artifact, a canvas or markdown).

1. **The ICP as written.** `brain { action: "file", path: "brain/icp/core.md" }`, the segments with
   `brain { action: "list", folder: "icp" }`, and the open suggestions with
   `brain { action: "proposals", folder: "icp" }`. The `<!-- root:icp start -->` block in core.md is what
   Root learned from closed deals; the suggestions are signals it learned since.
2. **The ICP numbers.** `metrics { kind: "audit", area: "icp" }`: whether a written ICP with a bad-fit
   tier exists (ICP-01), won deals outside the ICP (ICP-02), win rate inside against outside (ICP-03),
   retention and expansion inside against outside (ICP-04), companies with an open deal and no score
   (ICP-05), open deals outside the ICP (ICP-06) and the drift of last quarter's wins (ICP-07), each with
   its rate or comparison, colour, samples and definition. A check marked `not_assessed` was not
   checked: say so and why (ICP-04 says plainly when there are no renewals, churn or billing to read).
3. **Evidence per criterion.** The same read returns `icp_criteria`: every criterion as the scorer reads
   it, judged by the decided deals it fired on, with its evidence (deals, won, lost, `win_rate_pct`,
   `won_usd`, `won_revenue_share_pct`), its lift, a `verdict` (confirmed, holds, contradicted, new,
   too_few), a `call` (must_have, nice_to_have, exclude, drop, hypothesis) and a `change` (raise_weight,
   lower_weight, drop, add, add_disqualifier, make_disqualifier, keep). Read its `definition` and
   `definitions` before you explain a number, and use the numbers as they come: never count or divide
   them yourself. `new` rows are what Root learned that the ICP does not say yet. The nightly ICP
   suggestion in the Brain ("What closed deals say") is built from the same rows. A criterion the ICP
   names that the list does not have was never turned into a scoring rule: mark it a hypothesis and say
   so, rather than counting it yourself. When `icp_criteria` says `not_assessed` (no scoring model yet),
   say so: every criterion is a hypothesis until the ICP is set and deals close against it.
   **The written ICP against the wins.** The same read returns `icp_written`: the criteria the written ICP
   states (company size, Customer Success team, funding stage, onboarding length), each against every
   won deal, with `meets`, `misses` (`below`, `above`) and `unknown` that add up to the wins, the range
   the wins fall in, and each deal with its value. Lead with its `summary` lines, and name where and when
   the ICP was written (`source`, `written_at`; when only `reached_brain_at` is set, say the file carries
   no date of its own). Quote the wins' CS team sizes from its deals list; never say a win meets a
   criterion that the list marks unknown. Funding and onboarding are named but not checkable yet: say so.
   **Company size.** When the ICP names a size ("50 to 500 people") and `icp_criteria` has no rule for
   it, check who actually buys by size: one `sql` query that joins the deals view to the accounts view on
   `account_entity_id` and counts won and lost deals per headcount band, then quote the counts it returns.
   Say how many decided deals had no headcount on file; a band with only a few deals is a hypothesis.
4. **The why, only where a criterion changes.** For a criterion you add, drop or move to Exclude, read
   two or three of the deals behind it: `brief { focus: "<account id>", intent: "account_review" }` and
   `conversations { account: "<account id>" }`. `search` finds a pattern across calls ("too small",
   "no RevOps team").
5. **Propose the ICP.** One proposal into brain/icp/core.md:
   `brain { action: "propose", path: "brain/icp/core.md", text, evidence, reason }`. Keep the layout the
   current ICP already has: its headings and weight tables are what the scorer reads. A Must have becomes
   a weight in its table, a Nice to have a smaller one, an Exclude a line under its hard disqualifiers (or
   Who is NOT a fit); put the evidence and the call in `evidence` and in the readout. With no ICP yet, use
   the layout in `references/icp-layout.md` (open it with
   `skills { skill: "system:build-icp", reference: "<name>" }`). Keep any `<!-- root:icp start -->`
   block as it is. A segment or persona the review changes gets its own
   proposal on its existing file (search first with `brain { action: "search", q }`); a new one goes in
   brain/icp/ or brain/personas/. Open ICP suggestions you folded in: say so in `reason`.
6. **Write the readout** in your own host, from `references/page-templates.md`: the verdict, the
   criteria table, the bad-fit tier, what changed, and the gaps. Tell the person the ICP waits for them
   in the GTM Brain, and that once accepted the scorer follows it.

## What this skill does not do

- Score or explain accounts: use Score accounts.
- Write an ICP score into the CRM.
- Interview the person for missing data: gaps become follow-ups in the readout.
