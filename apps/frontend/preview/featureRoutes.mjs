// Preview fixtures for the Plays editor, Slack, meetings and the forecast (GET-843). Open source since
// GET-1722; preview/server.mjs loads it only when the runtime it drives is importable.
import { DEALS } from "./world.mjs";
// In-app workflows on Team (GET-1438): /api/plan and /api/team-workflows, Test on the real runtime.
import { routes as teamWorkflowRoutes } from "./teamWorkflows.mjs";

const face = (a, b) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="25" r="11" fill="#fff" fill-opacity=".85"/><path d="M12 60c3-12 11-18 20-18s17 6 20 18" fill="#fff" fill-opacity=".85"/></svg>`)}`;

/** The connected Slack (GET-771 shape): the channels the Slack step lists. */
const PREVIEW_SLACK = { connected: true,
  team: { id: "T07ROOT", name: "Root", icon: face("#111827", "#4b5563") },
  channels: [
    { id: "C07CSHANDOFFS", name: "cs-handoffs", private: false, member: true },
    { id: "C07TU1HANDOFF", name: "product-usage-cs-handoff", private: false, member: true },
    { id: "C07LEADERSHIP", name: "cs-leadership", private: true, member: true },
    { id: "C07GENERAL", name: "general", private: false, member: false },
  ], people: [{ id: "U07AVERY", name: "Avery Example", email: "avery@root.example" }] };

const PREVIEW_MEETINGS = [
  { id: "source://wispr/n1", title: "Northwind pricing call", date: "2026-11-14T15:00:00Z", host: "Jordan Reyes", contacts: [{ id: "p1", name: "Dana Whitfield" }],
    account: { id: "c1", name: "Northwind Logistics", domain: "northwind.example" }, minutes: 34, location: "google_meet", source: "wispr", sources: ["wispr"], score: 78,
    page_id: null, can_share: true, shared_with: [], shared_by: null, memory: { choice: "private", shared: false, can_change: true } },
  { id: "source://wispr/n2", title: "Meridian procurement check-in", date: "2026-11-12T10:00:00Z", host: "Jordan Reyes", contacts: [{ id: "p2", name: "Lena Ward" }],
    account: { id: "c2", name: "Meridian Analytics", domain: "meridian.example" }, minutes: 22, location: "zoom", source: "wispr", sources: ["wispr"], score: 71,
    page_id: null, can_share: true, shared_with: [], shared_by: null, memory: { choice: "auto", shared: true, can_change: true } },
];

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}

export const routes = [
  ...teamWorkflowRoutes,
  // Meetings (GET-1092) with Keep private / Share memory on the call (GET-1390).
  ["GET", /^\/api\/meetings$/, () => ({ rows: PREVIEW_MEETINGS, total: PREVIEW_MEETINGS.length, page: 1, page_size: 50 })],
  ["GET", /^\/api\/meetings\/detail$/, () => ({
    summary: "Northwind walked through their pricing concerns. Per seat pricing does not fit a team that doubles each year; a flat team plan was offered and they asked for it in writing.",
    ours: null, transcript: null, transcript_locked: false, sections: [], follow_up: null, crm_note: null,
  })],
  ["POST", /^\/api\/meetings\/memory$/, async (_m, _q, req) => {
    const b = await readBody(req);
    const row = PREVIEW_MEETINGS.find(r => r.id === b.id);
    if (row) row.memory = { ...row.memory, choice: b.visibility, shared: b.visibility === "shared" };
    return { ok: true, memory: row?.memory ?? null };
  }],
  // The connected Slack's channels (GET-771 shape), for the Slack step.
  ["GET", /^\/api\/slack\/targets$/, () => PREVIEW_SLACK],
  // Forecast (GET-842, Cloud-only since GET-843): the open deals carried as a weighted forecast, the shape POST /v2/forecast
  // returns, plus a few weeks of snapshots so the accuracy panel has rows.
  ["POST", /^\/v2\/forecast$/, async (_m, _q, req) => {
    const { period = "month" } = (await readBody(req)) ?? {};
    const open = DEALS.filter((d) => d.status === "open" && d.value);
    const deals = open.map((d) => {
      const pWin = Math.round((d.health_score ?? 50) * 0.8) / 100;
      const pClose = period === "quarter" ? 0.85 : 0.45;
      return { entityId: d.company_id, name: d.name, amount: d.value, stage: d.stage, pWinBase: pWin, pWin, pCloseBase: pClose, pClose, contribution: Math.round(d.value * pWin * pClose) };
    }).sort((a, b) => b.contribution - a.contribution);
    const expected = deals.reduce((s, d) => s + d.contribution, 0);
    const end = new Date(); end.setMonth(end.getMonth() + (period === "quarter" ? 3 : 1), 0);
    return {
      period: { start: new Date().toISOString(), end: end.toISOString(), label: period === "quarter" ? "This quarter" : "This month", days_remaining: Math.ceil((end - Date.now()) / 86400000) },
      expected, bands: { p10: Math.round(expected * 0.6), p50: expected, p90: Math.round(expected * 1.45) },
      dealCount: deals.length, openPipeline: open.reduce((s, d) => s + d.value, 0), basis: "blended", deals,
      win_model: { basis: "fitted", applied: true }, intent_coverage: { with_band: 12, accounts: 20 },
    };
  }],
  ["GET", /^\/v2\/forecast\/snapshots$/, () => ({ snapshots: [4, 3, 2, 1].map((w, i) => ({
    id: `fs-${w}`, period_start: new Date(Date.now() - w * 7 * 86400000).toISOString(), period_end: new Date().toISOString(),
    taken_at: new Date(Date.now() - w * 7 * 86400000).toISOString(), expected: 88000 + i * 6000, p10: 52000 + i * 4000,
    p50: 88000 + i * 6000, p90: 128000 + i * 7000, open_pipeline: 310000 - i * 9000, basis: "blended" })) })],
];
