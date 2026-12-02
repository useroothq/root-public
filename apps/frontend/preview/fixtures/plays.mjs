// Ready-made Plays (GET-1469) for the preview: the real catalog and row builders, fixture rows.
import { PLAYS, playOf, movedRows, personRows, quietRows, countsOf } from "../../../api/src/lib/plays.mjs";

const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
const status = new Map();
const on = new Set(["owes-reply", "deal-went-quiet"]);
const rowsFor = (slug) => {
  const base = slug === "owes-reply" ? personRows(slug, [
    { key: "reply:1", target_id: "p1", signal: "Wrote 16 days ago, no reply", days: 16, since: ago(16), person: { id: "p1", name: "Priya Nair" }, account: { id: "c-brex", name: "Brex", domain: "brex.com" }, icp: { score: 88 } },
    { key: "reply:2", target_id: "p2", signal: "Booked a discovery call twice, no reply", days: 6, since: ago(6), person: { id: "p2", name: "Bram Okafor" }, account: { id: "c-zen", name: "Zenhaul", domain: "zenhaul.com" }, icp: null },
  ]) : slug === "promised-follow-up" ? personRows(slug, [
    { key: "followup:1", target_id: "p3", signal: "Said: send the security pack by Friday, 12 Nov call", days: 8, since: ago(8), person: { id: "p3", name: "Dana Whitlow" }, account: { id: "c-mer", name: "Meridian Analytics", domain: "meridiananalytics.com" }, icp: { score: 81 } },
  ]) : slug === "deal-went-quiet" ? quietRows([
    { kind: "stalled", target_id: "d1", days: 14, since: ago(14), account: { id: "c-harb", name: "Harborline", domain: "harborline.io" }, person: { id: "p4", name: "Mira Holt" }, deal: { name: "Harborline · Pilot", stage: "Proposal", value: 24000 }, last: { title: "Pricing review" }, icp: { score: 88 } },
    { kind: "stalled", target_id: "d2", days: 11, since: ago(11), account: { id: "c-cob", name: "Cobalt Systems", domain: "cobaltsystems.io" }, person: null, deal: { name: "Cobalt · Platform", stage: "Discovery", value: 9000 }, last: null, icp: null },
  ]) : movedRows({
    now: Date.now(),
    changes: [
      { person_entity_id: "maya", company_entity_id: "c-brex", company_name: "Brex", change: "left", said_at: ago(30) },
      { person_entity_id: "maya", company_entity_id: "c-ramp", company_name: "Ramp", change: "joined", role: "VP Sales", said_at: ago(21) },
    ],
    dealCompanies: new Set(["c-brex"]), people: new Map([["maya", { name: "Maya Chen" }]]),
    accounts: new Map([["c-ramp", { name: "Ramp", domain: "ramp.com" }], ["c-brex", { name: "Brex", domain: "brex.com" }]]), icp: new Map([["c-ramp", { score: 86 }]]),
  });
  return base.map((r, i) => ({ id: `${slug}-${i}`, status: status.get(`${slug}-${i}`) ?? "waiting", why: r.why, account: r.account, person: r.person, cells: r.cells, found_at: ago(1), decided_at: null }));
};

export const playRoutes = [
  ["GET", /^\/api\/plays$/, () => ({ plays: PLAYS.map((p) => ({ slug: p.slug, name: p.name, summary: p.summary, trigger: p.trigger, steps: p.steps.length, enabled: on.has(p.slug), counts: on.has(p.slug) ? countsOf(rowsFor(p.slug)) : null })) })],
  ["POST", /^\/api\/plays\/([a-z-]+)\/(enable|disable)$/, (m) => { if (m[2] === "enable") on.add(m[1]); else on.delete(m[1]); return { enabled: [...on] }; }],
  ["GET", /^\/api\/plays\/([a-z-]+)$/, (m) => { const play = playOf(m[1]); if (!play) return null; const rows = rowsFor(play.slug); return { play, rows, counts: countsOf(rows) }; }],
  ["POST", /^\/api\/plays\/([a-z-]+)\/rows\/([^/]+)\/(approve|skip|reopen)$/, (m) => { status.set(m[2], { approve: "approved", skip: "skipped", reopen: "waiting" }[m[3]]); return { ok: true }; }],
];
