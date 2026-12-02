// "Save to a dashboard" (GET-1376): a workflow step that makes sure its dashboard exists.
//
// A dashboard in Artifacts is live: its HTML asks the workspace for numbers every time it opens
// (ownable.aggregate / ownable.query, db/dashboards.mjs DASHBOARD_RUNTIME). So a workflow doesn't
// rewrite it each run. The step makes it the first time, from a built-in layout over the table the
// workflow fills (or the deals), and after that leaves it be: the next run's rows show up on their own.
//
// Config: { template: 'win_loss' | 'pipeline' | 'objections' | 'table', title?, table? (for 'table'), group_by? (for 'table') }
// Leaves {{steps.<id>.dashboard_id}}. Logs dashboard_id and dashboard_title for the run's Output.

import { createDashboard } from '../db/dashboards.mjs';
import { saveRowsTable } from './saveRows.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

/** The shared script bits every built-in layout uses: stats, empty and error states. */
const HELPERS = `
  const since = window.ownable?.filters?.since;
  const when = since ? [{ key: "created", op: "after", value: since }] : [];
  const stat = (title, value, sub) => '<section class="ownable-tile"><h3 class="ownable-tile-title">' + title + '</h3><div class="ownable-stat"><div class="ownable-stat-value">' + value + '</div>' + (sub ? '<div class="ownable-stat-sub">' + sub + '</div>' : '') + '</div></section>';
  const money = (n) => new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n ?? 0);
  const fail = (e) => document.body.insertAdjacentHTML("afterbegin", '<p class="ownable-stat-sub">Couldn\\'t load the data: ' + (e?.message ?? e) + '</p>');
  const empty = (el, what) => { el.innerHTML = '<p class="ownable-stat-sub">' + what + '</p>'; };
`;

/** Win/loss: win rate, won and lost money, reasons by count, how often the CRM's reason was wrong, and the latest rows. */
function winLossHtml(object) {
  return `<div class="ownable-grid" id="stats"></div>
<div class="ownable-grid">
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Why you lose</h3><div id="lose"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Why you win</h3><div id="win"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">CRM against the evidence</h3><div id="crm"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Proven or hunch</h3><div id="conf"></div></section>
  <section class="ownable-tile ownable-span-4"><h3 class="ownable-tile-title">Latest deals</h3><div class="ownable-table-wrap" id="rows"></div></section>
</div>
<script>
(async () => {${HELPERS}
  const T = ${js(object)};
  try {
    const [outcome, lose, win, crm, conf, latest] = await Promise.all([
      ownable.aggregate(T, { group_by: "won_lost", metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }], filters: when }),
      ownable.aggregate(T, { group_by: "main_reason", filters: [...when, { key: "won_lost", op: "is", value: "Lost" }] }),
      ownable.aggregate(T, { group_by: "main_reason", filters: [...when, { key: "won_lost", op: "is", value: "Won" }] }),
      ownable.aggregate(T, { group_by: "agrees_with_crm", filters: when }),
      ownable.aggregate(T, { group_by: "confidence", filters: when }),
      ownable.query(T, { limit: 12, sort: "created:desc", filters: when }),
    ]);
    const g = (k) => outcome.groups.find(x => x.group === k) ?? { count: 0, sum_amount: 0 };
    const won = g("Won"), lost = g("Lost"), all = won.count + lost.count;
    const differs = (crm.groups.find(x => x.group === "Differs")?.count ?? 0);
    document.getElementById("stats").innerHTML = stat("Win rate", all ? Math.round(100 * won.count / all) + "%" : "–", all + " deals")
      + stat("Won", money(won.sum_amount), won.count + " deals") + stat("Lost", money(lost.sum_amount), lost.count + " deals")
      + stat("CRM reason wrong", all ? Math.round(100 * differs / all) + "%" : "–", differs + " deals");
    const bars = (id, res, name) => { const el = document.getElementById(id); if (!res.groups.length) return empty(el, "No deals in this period");
      ownable.chart.bar(el, { labels: res.groups.map(x => x.label ?? "Not set"), series: [{ name, values: res.groups.map(x => x.count) }], format: "number" }); };
    bars("lose", lose, "Lost deals"); bars("win", win, "Won deals"); bars("crm", crm, "Deals"); bars("conf", conf, "Deals");
    const recs = latest.records ?? [];
    const rows = document.getElementById("rows");
    if (!recs.length) empty(rows, "No deals in this period");
    else rows.innerHTML = '<table class="ownable-table"><thead><tr><th class="ownable-col-label">Deal</th><th class="ownable-col-label">Won/lost</th><th class="ownable-col-label">Main reason</th><th class="ownable-col-label">Confidence</th><th class="ownable-col-label">CRM</th></tr></thead><tbody>'
      + recs.map(r => '<tr><td>' + r.name + '</td><td>' + (r.values.won_lost ?? "") + '</td><td>' + (r.values.main_reason ?? "") + '</td><td>' + (r.values.confidence ?? "") + '</td><td>' + (r.values.agrees_with_crm ?? "") + '</td></tr>').join("") + '</tbody></table>';
  } catch (e) { fail(e); }
})();
</script>`;
}

/** Pipeline: open pipeline, deals by stage with their amount, new deals by month. */
function pipelineHtml() {
  return `<div class="ownable-grid" id="stats"></div>
<div class="ownable-grid">
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Pipeline by stage</h3><div id="stages"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">New deals by month</h3><div id="trend"></div></section>
  <section class="ownable-tile ownable-span-4"><h3 class="ownable-tile-title">Closing soonest</h3><div class="ownable-table-wrap" id="rows"></div></section>
</div>
<script>
(async () => {${HELPERS}
  try {
    const [total, byStage, byMonth, soon] = await Promise.all([
      ownable.aggregate("deal", { group_by: null, metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }], filters: when }),
      ownable.aggregate("deal", { group_by: "stage", metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }], filters: when }),
      ownable.aggregate("deal", { group_by: "month:created_at", filters: when }),
      ownable.query("deal", { limit: 15, sort: "close_date", filters: when }),
    ]);
    const t = total.groups[0] ?? { count: 0, sum_amount: 0 };
    document.getElementById("stats").innerHTML = stat("Deals", t.count) + stat("Pipeline", money(t.sum_amount));
    const st = document.getElementById("stages");
    if (!byStage.groups.length) empty(st, "No deals in this period");
    else ownable.chart.bar(st, { labels: byStage.groups.map(g => g.label ?? "No stage"), series: [{ name: "Amount", values: byStage.groups.map(g => g.sum_amount ?? 0) }], format: "money" });
    const months = [...byMonth.groups].sort((a, b) => String(a.group).localeCompare(String(b.group)));
    const tr = document.getElementById("trend");
    if (!months.length) empty(tr, "No deals in this period");
    else ownable.chart.line(tr, { labels: months.map(m => m.label), series: [{ name: "Deals", values: months.map(m => m.count) }], format: "number", area: true });
    const recs = soon.records ?? soon.deals ?? [];
    const rows = document.getElementById("rows");
    if (!recs.length) empty(rows, "No deals in this period");
    else rows.innerHTML = '<table class="ownable-table"><thead><tr><th class="ownable-col-label">Deal</th><th class="ownable-col-label">Stage</th><th class="ownable-col-label">Amount</th></tr></thead><tbody>'
      + recs.map(r => { const v = r.values ?? r; return '<tr><td>' + (r.name ?? "") + '</td><td>' + (v.stage ?? "") + '</td><td>' + money(v.amount) + '</td></tr>'; }).join("") + '</tbody></table>';
  } catch (e) { fail(e); }
})();
</script>`;
}

/** Any table: its rows counted by one field, and the latest rows. */
function tableHtml(object, groupBy) {
  return `<div class="ownable-grid" id="stats"></div>
<div class="ownable-grid">
  ${groupBy ? `<section class="ownable-tile ownable-span-4"><h3 class="ownable-tile-title">By ${esc(groupBy.replace(/_/g, ' '))}</h3><div id="by"></div></section>` : ''}
  <section class="ownable-tile ownable-span-4"><h3 class="ownable-tile-title">Latest</h3><div class="ownable-table-wrap" id="rows"></div></section>
</div>
<script>
(async () => {${HELPERS}
  const T = ${js(object)}, G = ${js(groupBy ?? null)};
  try {
    const [total, by, latest] = await Promise.all([
      ownable.aggregate(T, { group_by: null, filters: when }),
      G ? ownable.aggregate(T, { group_by: G, filters: when }) : null,
      ownable.query(T, { limit: 15, sort: "created:desc", filters: when }),
    ]);
    document.getElementById("stats").innerHTML = stat("Rows", total.groups[0]?.count ?? 0);
    if (G) { const el = document.getElementById("by"); if (!by.groups.length) empty(el, "Nothing in this period");
      else ownable.chart.bar(el, { labels: by.groups.map(x => x.label ?? "Not set"), series: [{ name: "Rows", values: by.groups.map(x => x.count) }], format: "number" }); }
    const recs = latest.records ?? [];
    const rows = document.getElementById("rows");
    if (!recs.length) empty(rows, "Nothing in this period");
    else rows.innerHTML = '<table class="ownable-table"><tbody>' + recs.map(r => '<tr><td>' + r.name + '</td></tr>').join("") + '</tbody></table>';
  } catch (e) { fail(e); }
})();
</script>`;
}

/**
 * Objections (GET-1383): read live from memory (the `objections` source, /api/objections), never a table:
 * the top objections this period, what's new or rising, accounts per objection, the two best quotes
 * with where they were said, and the open deals stuck on each.
 */
function objectionsHtml() {
  return `<div class="ownable-grid" id="stats"></div>
<div class="ownable-grid">
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Top objections</h3><div id="top"></div></section>
  <section class="ownable-tile ownable-span-2"><h3 class="ownable-tile-title">Rising and new</h3><div id="moving"></div></section>
  <section class="ownable-tile ownable-span-4"><h3 class="ownable-tile-title">Objections</h3><div class="ownable-table-wrap" id="rows"></div></section>
</div>
<script>
(async () => {${HELPERS}
  const h = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const day = (d) => d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  const TREND = { new: "New", rising: "Rising", steady: "Steady", falling: "Falling" };
  try {
    const b = await ownable.query("objections", { since: since || "quarter" });
    const list = b.objections ?? [], t = b.totals ?? {};
    document.getElementById("stats").innerHTML = stat("Objections", t.objections ?? 0) + stat("Times raised", t.said ?? 0)
      + stat("Rising or new", (t.new ?? 0) + (t.rising ?? 0)) + stat("Deals stuck", t.deals_stuck ?? 0);
    const top = document.getElementById("top");
    if (!list.length) empty(top, "No objections in this period");
    else ownable.chart.bar(top, { labels: list.slice(0, 8).map(o => o.objection), series: [{ name: "Accounts", values: list.slice(0, 8).map(o => o.accounts) }], format: "number" });
    const moving = list.filter(o => o.trend === "new" || o.trend === "rising");
    const mv = document.getElementById("moving");
    if (!moving.length) empty(mv, "Nothing new or rising");
    else mv.innerHTML = '<table class="ownable-table"><tbody>' + moving.slice(0, 8).map(o => '<tr><td>' + h(o.objection) + '</td><td>' + TREND[o.trend] + '</td><td>' + o.said + (o.before ? ' (was ' + o.before + ')' : '') + '</td></tr>').join("") + '</tbody></table>';
    const rows = document.getElementById("rows");
    const wrap = ' style="white-space:normal;padding-top:10px;padding-bottom:10px;line-height:1.45"';
    if (!list.length) empty(rows, "No objections in this period");
    else rows.innerHTML = '<table class="ownable-table"><thead><tr><th>Objection</th><th>Accounts</th><th>Raised</th><th>Trend</th><th>Best quotes</th><th>Deals stuck</th></tr></thead><tbody>'
      + list.map(o => '<tr><td>' + h(o.objection) + '</td><td>' + o.accounts + '</td><td>' + o.said + '</td><td>' + TREND[o.trend] + '</td><td' + wrap + '>'
        + (o.quotes ?? []).map(q => '"' + h(q.text) + '"<br><span class="ownable-stat-sub">' + h([q.who, q.account].filter(Boolean).join(", ")) + (q.source ? ' · ' + h(q.source) : '') + (q.said_at ? ' · ' + day(q.said_at) : '') + '</span>').join("<br>")
        + '</td><td' + wrap + '>' + ((o.deals_stuck ?? []).map(d => h(d.name) + (d.stage ? ' <span class="ownable-stat-sub">' + h(d.stage) + '</span>' : '')).join("<br>") || "") + '</td></tr>').join("") + '</tbody></table>';
  } catch (e) { fail(e); }
})();
</script>`;
}

export const DASHBOARD_TEMPLATES = ['win_loss', 'pipeline', 'objections', 'table'];
const DEFAULT_TITLE = { win_loss: 'Win/loss', pipeline: 'Pipeline', objections: 'Objections', table: 'Dashboard' };

/** What the step makes: { title, template, html, data_sources } or { error }. Pure. */
export function dashboardFor(config = {}) {
  const template = DASHBOARD_TEMPLATES.includes(config.template) ? config.template : config.table ? 'table' : null;
  if (!template) return { error: 'dashboard_template_unknown' };
  const title = String(config.title ?? '').trim().slice(0, 80) || DEFAULT_TITLE[template];
  if (template === 'pipeline') return { title, template, html: pipelineHtml(), data_sources: ['deal'] };
  if (template === 'objections') return { title, template, html: objectionsHtml(), data_sources: ['objections'] };
  const key = saveRowsTable({ table: config.table ?? (template === 'win_loss' ? 'Win/loss' : '') }).table?.key;
  if (!key) return { error: 'dashboard_no_table' };
  if (template === 'win_loss') return { title, template, html: winLossHtml(key), data_sources: [key] };
  const groupBy = /^[a-z][a-z0-9_]{0,39}$/.test(String(config.group_by ?? '')) ? config.group_by : null;
  return { title, template, html: tableHtml(key, groupBy), data_sources: [key] };
}

/**
 * The step. `rc` = { supabase, workspaceId, automation, ctx, hold }. The dashboard is made once, owned
 * by the workflow's owner, shared with the workspace when the workflow is. A dashboard of that title
 * already there is kept as it is: it reads live. -> { detail, extra, vars } | { stop }
 */
export async function runSaveDashboardStep(s, { supabase, workspaceId, automation, ctx, hold }) {
  const d = dashboardFor(s?.config ?? {});
  if (d.error) return { stop: d.error };
  const vars = (id) => (s?.id ? { [`steps.${s.id}.dashboard_id`]: id ?? '' } : {});
  const { data: have } = supabase
    ? await supabase.from('dashboards').select('id, title').eq('workspace_id', workspaceId).eq('title', d.title).limit(1)
    : { data: [] };
  const found = (have ?? [])[0] ?? null;
  if (found) return { detail: `${d.title} is live`, extra: { dashboard_id: found.id, dashboard_title: d.title }, vars: vars(found.id) };
  if (hold || ctx?.test || !supabase) return { held: true, detail: `Would make the ${d.title} dashboard`, extra: { dashboard_title: d.title }, vars: vars(null) };
  try {
    const made = await createDashboard(supabase, workspaceId, automation?.user_id ?? null, {
      title: d.title, html: d.html, data_sources: d.data_sources, kind: 'dashboard', source: 'Workflow',
      description: `Made by the workflow ${String(automation?.name ?? '').slice(0, 120)}. It reads live.`.trim(),
      visibility: automation?.visibility === 'personal' ? 'private' : 'workspace',
    });
    return { detail: `Made the ${d.title} dashboard`, extra: { dashboard_id: made.id, dashboard_title: d.title }, vars: vars(made.id) };
  } catch (e) {
    return { stop: `dashboard_failed: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}
