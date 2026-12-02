# Artifact kit

The building blocks for dashboards and reports. `dashboards { action: 'runtime' }` returns the full
contract; this is the working summary with a skeleton that follows it.

## The page

One self-contained HTML document: inline CSS and JavaScript, no external URLs, imports, packages, network
requests, forms or navigation. The app supplies the header, breadcrumb, Download and the Filter row, so
the artifact has no title bar, toolbar or footer of its own.

## Blocks (use these classes; don't restyle them)

| Block | Markup |
|---|---|
| Grid (4 columns) | `<div class="ownable-grid">` |
| Tile | `<section class="ownable-tile">`, widen with `ownable-span-2`, `-3`, `-4` |
| Tile title | `<h3 class="ownable-tile-title">Win rate</h3>`, first in the tile |
| Number | `<div class="ownable-stat"><div class="ownable-stat-value">24%</div><div class="ownable-stat-sub">Flat vs. Q2</div></div>` |
| Change | add `ownable-up` (green, ↑) or `ownable-down` (red, ↓) to the sub line |
| Report headline | `<h1 class="ownable-headline">States the finding</h1>` |
| Table | `ownable-table-wrap` > `table.ownable-table`, headers `ownable-col-label` |
| Tabs | `ownable-tabs` > `button.ownable-tab` with `role="tab"` and `aria-selected` |

Stats are 1 column wide, charts 2, tables 4.

## Data (the live bridge)

- `await ownable.schema()`: objects and fields. Check field keys here; never guess them.
- `await ownable.aggregate(object, { group_by, metrics, filters, q })`: every total, count, sum, average
  and chart. Counted on the server over all records.
  - `group_by`: `null` (one total), a field key (`"status"`), `"link:<key>"`, `"month:created_at"`.
  - `metrics`: `[{ fn: "count" }, { fn: "sum", field: "amount" }]`; results come back as
    `{ groups: [{ group, label, count, sum_amount }] }`, biggest count first. A missing value is group null.
- `await ownable.query(object, { limit, offset, filters, sort, q })`: only for lists of records you show.
  Never fetch everything to count it in the browser.
- Filters: `[{ key, op, value }]`; `op` is is, is_not, contains, not_contains, empty, not_empty, gt, lt,
  after, before (dates or relative like `"-30d"`).
- `ownable.filters`: `{ period, since }` from the Filter row. `since` is `YYYY-MM-DD` or null (all time).
  Apply it to every time-based number, chart and list, e.g. `{ key: "created", op: "after", value: since }`.
  The artifact reloads when the Filter changes.
- Declare every object you read in `data_sources` when saving.

## Charts

`ownable.chart.line(el, { labels, series: [{ name, values }], format: "money" | "percent" | "number", area: true })`
and `ownable.chart.bar(el, { labels, series, stacked: true, format })`. They draw axes, grid, legend,
palette and tooltips. Never hand-draw SVG charts.

## Skeleton

```html
<div class="ownable-grid" id="stats"></div>
<div class="ownable-grid">
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">New deals by month</h3><div id="trend"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Open pipeline by stage</h3><div id="stages"></div></section>
</div>
<script>
(async () => {
  const since = ownable.filters?.since;
  const when = since ? [{ key: "created", op: "after", value: since }] : [];
  const stat = (title, value, sub) => `<section class="ownable-tile"><h3 class="ownable-tile-title">${title}</h3>
    <div class="ownable-stat"><div class="ownable-stat-value">${value}</div>${sub ? `<div class="ownable-stat-sub">${sub}</div>` : ""}</div></section>`;
  try {
    const [total, byMonth, byStage] = await Promise.all([
      ownable.aggregate("deal", { group_by: null, metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }], filters: when }),
      ownable.aggregate("deal", { group_by: "month:created_at", filters: when }),
      ownable.aggregate("deal", { group_by: "stage", metrics: [{ fn: "sum", field: "amount" }], filters: when }),
    ]);
    const t = total.groups[0] ?? { count: 0, sum_amount: 0 };
    document.getElementById("stats").innerHTML = stat("Deals", t.count) + stat("Pipeline", fmtMoney(t.sum_amount));
    const months = [...byMonth.groups].sort((a, b) => String(a.group).localeCompare(String(b.group)));
    ownable.chart.line(document.getElementById("trend"), { labels: months.map(m => m.label), series: [{ name: "Deals", values: months.map(m => m.count) }], format: "number", area: true });
    ownable.chart.bar(document.getElementById("stages"), { labels: byStage.groups.map(g => g.label ?? "No stage"), series: [{ name: "Amount", values: byStage.groups.map(g => g.sum_amount ?? 0) }], format: "money" });
  } catch (e) {
    document.body.insertAdjacentHTML("afterbegin", `<p class="ownable-stat-sub">Couldn't load the data: ${e.message}</p>`);
  }
  function fmtMoney(n) { return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n ?? 0); }
})();
</script>
```

Field keys like `amount`, `stage` and `created_at` differ by workspace: read them from `ownable.schema()`
or `records` (no arguments) first.

## Handle every state

Loading (a quiet placeholder), empty ("No deals in this period", not a blank tile), error (one line),
and truncated lists ("Top 20 of 91", with the total from the data).
