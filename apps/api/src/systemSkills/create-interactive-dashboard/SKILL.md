---
name: Create interactive dashboard
order: 4
description: Build a live, interactive dashboard under Artifacts, Dashboards: a grid of number tiles, charts and lists that reads the workspace's data every time it opens and follows the period Filter. Use when someone asks for a dashboard, a scorecard, a KPI view, a pipeline or revenue view, "something I can check every Monday", "track X over time", "a board for the team", "show me my numbers", or wants to change a dashboard that exists. For a one-off answer to a single question ("why did win rate drop in Q3?"), use Create visual report instead.
---

# Create interactive dashboard

A dashboard is a live view someone comes back to: the same tiles, fresh numbers every time it opens. It
lives in Artifacts > Dashboards, full width in the app, with the period Filter above it. Done well, it
replaces a weekly spreadsheet; done badly, it's twelve tiles nobody reads.

## Core principles

- **Numbers are live, never typed.** Every number, chart and list loads from the workspace through
  `ownable.aggregate` and `ownable.query` when someone opens it. Never write a number, a name or a row
  into the HTML: it would be stale tomorrow, and a typed number looks exactly like a real one. This is
  the most serious mistake this skill can make.
- **The server counts.** Totals, sums, averages and every chart come from `ownable.aggregate`, which
  counts every record. Never load records into the browser to count them; it breaks past a few hundred.
- **Decisions, not data.** Each tile answers a question someone acts on. If nobody would act on it,
  leave it out.
- **The house look.** The built-in tile kit, monochrome, one short title per tile. No headings, intros,
  insight paragraphs, icons or footers: the app already names the dashboard.

## Before you start

1. **Ask what it's for**, in one message, unless the request already says: what decisions it should help
   with, who looks at it, and whether it's just for them or for the whole team. Offer a default:
   "I'd suggest pipeline, win rate, new deals by month and the deals closing this month. For you or the
   team?" Visibility is `private` (only them) or `workspace` (everyone); only its maker can change it.
2. **Get the contract**: `dashboards { action: 'runtime' }`. Open `references/artifact-kit.md` for the
   blocks, the bridge and a working skeleton.
3. **Read the data model**: `records` with no arguments, to get the real object and field keys (stage, amount, owner,
   close date, custom fields) and their values. Don't guess a key; a wrong key silently shows zero.
4. **Changing an existing dashboard?** `dashboards { action: 'list' }`, then `get` it, and keep its
   `version` for the update. Change only what was asked.

## Steps

1. **Plan the tiles** and say the plan in a few lines before building. A good default shape:
   - Row 1: three or four number tiles (the headline metrics), each with a comparison on the sub line
     when one exists (vs. the previous period).
   - Row 2: one or two trend charts (two columns each), e.g. by month.
   - Row 3: a breakdown (by stage, owner, segment, source).
   - Row 4: one list of records to act on (deals closing soon, accounts gone quiet), full width.
   Four to eight tiles. Past ten, split into two dashboards.
2. **Wire every tile to the bridge.** One `aggregate` per number or chart, grouped as needed; `query`
   only for the list. Apply `ownable.filters.since` to everything time-based. Run independent calls in
   parallel. Handle loading, empty, error and truncated states (the kit shows how).
3. **Pick chart types for the question.** Over time: line (area for one series). Comparing categories:
   bar, sorted biggest first. Parts of a whole across time: stacked bar. Never pie charts; never more
   than about five series in one chart. Formats: `money` for amounts, `percent` for rates, `number` for
   counts.
4. **Save it.** `dashboards { action: 'create', kind: 'dashboard', title, description, html,
   data_sources: [every object read], visibility, source: '<your client>' }`. Title: two to four words
   ("Pipeline", "Weekly revenue", "SDR activity"). Description: one plain sentence on what it shows.
   For an update: `dashboards { action: 'update', id, version, html, ... }`; a version conflict means
   someone changed it since: get it again and redo the change on top.
5. **Check it.** `dashboards { action: 'get', id }` and reread the HTML once: every number traces to an
   aggregate, the Filter is applied, every object is in `data_sources`, no typed values. Then sanity-check
   one headline number yourself with `find` or `deals` and compare.

## Output

Tell the person, short:
- The dashboard is in Artifacts > Dashboards, its name, and who can see it.
- What each row shows, in one line each.
- Anything you couldn't show and why (a field that doesn't exist, data that's mostly empty), with the
  fix ("add an Amount to deals and the pipeline tile fills in").
- Offer one next step: a tile they might want, or making it the team's.

## What this skill does not do

- Answer a single question once (Create visual report)
- Change data in the workspace; a dashboard only reads
- Pull from outside Root: the bridge reads the workspace only, and the page can't call the internet
