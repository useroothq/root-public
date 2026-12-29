// Preview API — a dependency-free stand-in for apps/api on :3000.
//
// Serves the fixture world (world.mjs) on the SAME port, paths and shapes the
// real API uses, so the untouched frontend runs against it via its normal
// VITE_API_URL. When real credentials exist, stop this and start the real API —
// nothing in the frontend knows the difference.
//
//   node apps/frontend/preview/server.mjs        (or: pnpm --filter ./apps/frontend run preview:api)
//
// Unmatched /api|/v2 paths 404 with a console line, so gaps are visible instead
// of silently blanking a page.
import http from "node:http";
import { systemSkills, skillText, fullText, teamSkillsOnly } from '../../api/src/lib/systemSkills.mjs';
import { handleFieldsPreview, addPreviewObjects, addPreviewLinks } from "./fields.mjs";
import { brainRoutes } from "./fixtures/brain.mjs";
import { builtInLinks, builtInObjects, dataModelRoutes } from "./fixtures/dataModel.mjs";
import { contextRepoRoutes } from "./fixtures/contextRepo.mjs";
import { billingRoutes } from "./fixtures/billing.mjs";
import { integrationRoutes } from "./fixtures/integrations.mjs";
import { setShared, isShared, accountInCrm, seesRecord } from "./shareState.mjs";
import {
  WS, USERS, COMPANIES, CONTACTS, FLAGS, TASKS, PORTFOLIO, GRAPH,
  companyDetail, personRecord, icpRecord,
  SKILLS, NOTIFICATIONS, ACTIVITY_STATS,
  SYSTEM_LOG, SYSTEM_LOG_STATS, ADOPTION, INSIGHT_THEMES, INSIGHT_BOARD, HOME,
  SUBSTRATE, SCORECARD, SCORECARD_RUNS, CONTEXT_CHANGES, WORKSPACE_MEMORIES,
  ME, USAGE, BILLING_STATE, ONBOARDING_STATUS,
  readScope, homeFor, companiesList, accountHealthFor, dealsPayload, crmPipelines, stagesFor, csPayload, HANDOFFS, DEALS,
  FOLLOW_UPS, followUpCrm, followUpInScope, PREVIEW_VIEWER,
  reportsOverview, TH1_PENDING_ACTIONS, TH1_AGENT_ACTIONS, PENDING_DRAFTS, NOT_IN_CRM,
} from "./world.mjs";


// ── Memory, permissions and mail (2026-11-17) ──
const previewPermissions = { account_access: "everyone", message_content: "account", personal_addresses: "private", share_memory: true, partner_calls_business: false, can_edit: true };
const previewMail = { personal_addresses: "private", chosen: true, share_meetings: true, mailboxes: [
  { email: "jordan@root.example", personal: false }, { email: "jordan.reyes@mail.example", personal: true },
] };
const PREVIEW_TOPICS = [
  { id: "t1", name: "Pricing", description: "What buyers say about how we price.", group: "Sales", beliefs: 4, shared: 3, only_you: 1, complete: true, records: 3, last_said_at: "2026-11-14T10:00:00Z", tags: { objection: 2 } },
  { id: "t2", name: "Security review", description: "SOC 2, data residency, procurement.", group: "Sales", beliefs: 2, shared: 2, only_you: 0, complete: true, records: 2, last_said_at: "2026-11-12T10:00:00Z", tags: {} },
];
const pt = (id, text, from, extra = {}) => ({ id, text, proof_count: 2, first_said_at: "2026-10-20T10:00:00Z", last_said_at: "2026-11-1" + id.slice(-1) + "T10:00:00Z", tags: [], history: [], from, ...extra });
const PREVIEW_TOPIC_PAGES = {
  t1: {
    id: "t1", name: "Pricing", description: "What buyers say about how we price.", group: "Sales",
    summary: { about: "Buyers push back on per seat pricing; a flat team plan is landing better.", headline: "Per seat is the sticking point, a team plan lands",
      now: "Two buyers said per seat pricing does not fit a growing team. Northwind asked for a flat team plan and moved forward once it was offered.",
      changes: ["Oct: Meridian asked for annual billing", "Nov: Northwind moved forward on a flat team plan"], open: ["Whether the team plan has a seat cap"], outdated: [] },
    summary_at: "2026-11-15T10:00:00Z", stale: false, writing: false,
    points: [
      pt("p4", "Northwind says per seat pricing does not fit a team their size; a flat team plan moved them forward.", [{ id: "c1", name: "Northwind Logistics", kind: "company", domain: "northwind.example" }], { tags: ["objection"], from_call_of: "Imogen", from_channel: "call" }),
      pt("p3", "Meridian wants annual billing before procurement signs.", [{ id: "c2", name: "Meridian Analytics", kind: "company", domain: "meridian.example" }]),
      pt("p2", "Cobalt compared us with a per user tool and asked for the price per seat in writing.", [{ id: "c3", name: "Cobalt Labs", kind: "company", domain: "cobalt.example" }], { tags: ["objection"], from_call_of: "Theo", from_channel: "email" }),
    ],
    only_you: [
      pt("p1", "A partner agency wants a reseller margin before they pitch us to their clients.", [{ id: "p9", name: "Rowan Hale", kind: "person", email: "rowan@fernpoint.example" }], { private: true }),
    ],
  },
};
const PORT = Number(process.env.PORT) || 3000;
const PREVIEW_ASSIGNED = [];
const PREVIEW_CHANGES = [];
const msAgo = (ms) => new Date(Date.now() - ms).toISOString();
const PREVIEW_SKILLS = [
  { id: "s1", kind: "skill", title: "Call prep", body: "Read the account first, then list the open questions.", audience: "Role: sdr", target_role: "sdr", own: false, created_by: "Avery Castellan", updated_at: msAgo(3 * 3600e3), opens_30d: 41, used_by: ["Jordan Reyes", "Imogen Farrow"], status: "active" },
  { id: "s2", kind: "skill", title: "Follow-up", body: "One ask, under 100 words.", audience: "Everyone", own: false, created_by: "Avery Castellan", updated_at: msAgo(4 * 86400e3), opens_30d: 18, used_by: ["Jordan Reyes"], status: "active" },
  { id: "s3", kind: "skill", title: "My pipeline check", body: "Check every stalled deal on Friday.", audience: "Jordan Reyes", own: true, created_by: "Jordan Reyes", updated_at: msAgo(86400e3), opens_30d: 0, used_by: [], status: "active" },
  { id: "p1", kind: "pin", title: "Email voice", body: "Short sentences. No dashes. One ask per email. Sign off with the first name only.", audience: "Everyone", own: false, created_by: "Avery Castellan", updated_at: msAgo(2 * 86400e3), status: "active" },
  { id: "p2", kind: "pin", title: "Never discount without RevOps", body: "Any discount over 10% goes to RevOps first.", audience: "Role: account_executive", target_role: "account_executive", own: false, created_by: "Avery Castellan", updated_at: msAgo(6 * 86400e3), status: "active" },
];
const PREVIEW_PEOPLE = { u1: { id: "u1", name: "Avery Castellan", avatar: null }, u2: { id: "u2", name: "Jordan Reyes", avatar: null }, u3: { id: "u3", name: "Imogen Farrow", avatar: null }, u4: { id: "u4", name: "Theo Lindqvist", avatar: null } };
const sharedOf = (s) => s.own ? [PREVIEW_PEOPLE.u2] : s.target_role === "sdr" ? [PREVIEW_PEOPLE.u2, PREVIEW_PEOPLE.u3] : s.target_role ? [PREVIEW_PEOPLE.u4] : Object.values(PREVIEW_PEOPLE);
const PREVIEW_SKILL_HISTORY = Object.fromEntries(PREVIEW_SKILLS.map(s => [s.id, [{ id: `h-${s.id}-0`, action: "created", at: s.updated_at, by: s.created_by, title: s.title, body: s.body, undone: false, can_undo: false }]]));
/** Add or change a skill or guideline in the preview. `own`: the writer's own skill (the desk route). */
function saveSkill(b, own) {
  const hit = b.id && PREVIEW_SKILLS.find(s => s.id === b.id);
  if (hit) {
    Object.assign(hit, b.title !== undefined ? { title: b.title } : {}, b.body !== undefined ? { body: b.body } : {}, { updated_at: new Date().toISOString() });
    const h = (PREVIEW_SKILL_HISTORY[hit.id] ??= []);
    h.forEach(v => { v.can_undo = false; });
    h.unshift({ id: `h-${hit.id}-${h.length}`, action: "updated", at: hit.updated_at, by: "Avery Castellan", title: hit.title, body: hit.body, undone: false, can_undo: true });
    return hit;
  }
  const s = { id: `s${PREVIEW_SKILLS.length + 1}`, kind: own ? "skill" : b.kind, title: b.title, body: b.body, own, audience: own ? "Jordan Reyes" : b.target_role ? `Role: ${b.target_role}` : "Everyone", target_role: b.target_role ?? null, created_by: "Avery Castellan", updated_at: new Date().toISOString(), opens_30d: 0, used_by: [], status: "active" };
  PREVIEW_SKILLS.unshift(s);
  PREVIEW_SKILL_HISTORY[s.id] = [{ id: `h-${s.id}-0`, action: "created", at: s.updated_at, by: "Avery Castellan", title: s.title, body: s.body, undone: false, can_undo: false }];
  return s;
}

// Mutable copies so PATCHes stick for the session (resolve a flag, close a task).
// Contacts are mutated IN PLACE on the world's array so companyDetail()/
// personRecord() see org-chart additions too.
const flags = structuredClone(FLAGS);
const taskState = structuredClone(TASKS);
const handoffs = structuredClone(HANDOFFS);
// Follow-up cards: approve, skip and the deal answer stick, and an approval files its tasks onto
// the Tasks fixture, so the Tasks page and the account's Tasks tab show them afterwards.
const followUps = structuredClone(FOLLOW_UPS);
// Drafts waiting on approval (GET-681): approve and reject stick, so a decided draft leaves the list.
const pendingDrafts = structuredClone(PENDING_DRAFTS);
const FU_STATUSES = ["ready", "approved", "synced", "skipped", "merged"];
const LEGACY_RECS = HOME.recommendations.filter((r) => !r.id.startsWith("fu:"));
/** GET /api/home/recommendations/:id as the live route answers it, per kind: a handoff carries
 *  its written brief, a meeting brief is "ready to prepare", the rest are follow-ups to draft. */
function recDetail(r) {
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const name = r.account?.name ?? "this account";
  const base = { ...r, status: "open", decided_at: null, why_now: r.why, person_name: r.person ?? null, auto_draft: false };
  if (r.kind === "handoff") {
    return { ...base, impact: null, sources: [], move: `Read the handoff brief on ${name} before you take the account over.`, ready: "document",
      brief: { document_id: r.document_id, written_at: r.created_at, sections: [
        { label: "Summary", body: `${name} signed a 12-month contract after a three-week pilot. The champion is the head of operations; finance signed off on the annual plan.` },
        { label: "What was promised", body: "- Onboarding call in week one with the ops team\n- CRM sync live before the first monthly review\n- A named contact for support questions" },
        { label: "Risks", body: "- The IT lead was not on the final calls and may slow the SSO setup" },
      ] } };
  }
  const sources = [
    { kind: "meeting_held", when: ago(12), system: "fathom", title: `${name} weekly sync`, ref: null },
    { kind: "email_received", when: ago(19), system: "gmail", title: "Re: pricing sheet", ref: null },
  ];
  const impact = { deal: `${name} · Platform`, value: 48000, stage: "Evaluation", close_date: new Date(Date.now() + 20 * 864e5).toISOString() };
  if (r.kind === "meeting_brief") return { ...base, impact, sources, move: `Read the brief on ${name} before the meeting.`, ready: "brief" };
  return { ...base, auto_draft: true, impact, sources, move: `Send ${r.person ?? name} a short follow-up that picks up where you left off.`, ready: "draft_email" };
}
const viewer = USERS.find((u) => u.name === PREVIEW_VIEWER);
let nextPersonId = 100;

/** An approved task as GET /api/tasks returns it (the shape the action_item claim reads as). */
function followUpTask(f, t, sent, now) {
  const last = f.meetings[f.meetings.length - 1] ?? null;
  const due = typeof sent.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sent.due) ? sent.due : t.due ?? null;
  return {
    id: `${f.account.id}:action_item.followup_${f.id}_${t.id}`, entity_id: f.account.id,
    title: String(sent.text ?? "").trim() || t.text,
    owner_kind: "user", owner_name: viewer?.name ?? null, owner_email: viewer?.email ?? null, status: "open",
    due_at: due, due_phrase: due === (t.due ?? null) ? t.due_phrase ?? null : null,
    source_type: "follow_up", source_id: f.id, source_title: last?.title ?? null, occurred_at: last?.at ?? null,
    recorded_at: now, completed_at: null, completed_reason: null, completed_by: null,
    account: f.account.name, company: f.account.name, company_id: f.account.id, internal: false, kind: "general",
    quote: t.quote ?? null, stated_by: t.stated_by ?? null, deal_id: f.deal_id, deal_link: f.deal_id ? "filed" : null,
    actions: [], assignee: viewer ? { id: viewer.id, name: viewer.name, avatar: null } : null, owner_is_member: true,
  };
}

const json = (res, body, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
});

// Fixtures for the Plays editor, Slack, meetings and the forecast (GET-843, GET-910). They drive the
// API's real runtime (the Play runner, the Slack renderer), so a checkout where that runtime cannot
// be imported still serves every other route.
const optionalPreview = async (path) => {
  try { return await import(path); } catch (e) { console.warn(`[preview] ${path} not loaded: ${e?.message ?? e}`); return null; }
};
const featureRoutes = (await optionalPreview("./featureRoutes.mjs"))?.routes ?? [];
// The Slack layouts page (GET-858): /preview/slack-blocks.
const slackBlocksPreview = (await optionalPreview("./slackBlocks.mjs"))?.handleSlackBlocksPreview ?? null;

// ── Route table ──────────────────────────────────────────────────────────────
// [method, regex, handler(match, query, req, res)]
// The Inbox (GET-1399): who to go back to, as GET /api/inbox/signals answers it. Invented names.
const INBOX_SIGNALS = [
  { id: "00000000-0000-4000-8000-000000000100", kind: "reply", label: "Owes reply", signal: "Booked a discovery call twice, no reply", days: 6, since: new Date(Date.now() - 6 * 864e5).toISOString(),
    person: { id: "c_bram", name: "Bram Okafor", email: "bram@zenhaul.example" }, account: { id: null, name: "zenhaul.example", domain: "zenhaul.example" },
    deal: null, last: { title: null, at: new Date(Date.now() - 6 * 864e5).toISOString(), talks: 2 }, icp: null },
  { id: "00000000-0000-4000-8000-000000000101", kind: "stalled", label: "Stalled", signal: "No activity in 14 days · Proposal", days: 14, since: new Date(Date.now() - 14 * 864e5).toISOString(),
    person: { id: "c_dana", name: "Dana Whitlow", email: "dana@harborline.example" }, account: { id: "a_harborline", name: "Harborline", domain: "harborline.example" },
    deal: { id: "d_harb", name: "Harborline: Lumen Team", value: 48000, stage: "Proposal" }, last: { title: "Pricing walkthrough", at: new Date(Date.now() - 14 * 864e5).toISOString() }, icp: { score: 88, fit: true, reason: "Sales-led SaaS, 80 reps" } },
  { id: "00000000-0000-4000-8000-000000000102", kind: "followup", label: "Follow-up due", signal: "Said: check back after Black Friday, 12 Nov call", days: 2, since: new Date(Date.now() - 2 * 864e5).toISOString(),
    person: { id: "c_mira", name: "Mira Holt", email: "mira@fernpoint.example" }, account: { id: "a_fernpoint", name: "Fernpoint", domain: "fernpoint.example" },
    deal: null, last: { title: null, at: new Date(Date.now() - 2 * 864e5).toISOString(), talks: 4 }, icp: { score: 81, fit: true, reason: "Fits size and stack" } },
  { id: "00000000-0000-4000-8000-000000000103", kind: "signal", label: "Signal", signal: "Competitor mentioned: looking at Gong, 10 Nov", days: 7, since: new Date(Date.now() - 7 * 864e5).toISOString(),
    person: { id: "c_tom", name: "Tom Asher", email: "tom@quillbridge.example" }, account: { id: "a_quill", name: "Quillbridge", domain: "quillbridge.example" },
    deal: null, last: { title: null, at: new Date(Date.now() - 7 * 864e5).toISOString(), talks: 3 }, icp: null },
];

// Thumbs on a Play's leads in the preview (GET-1524): playId -> Map(entityId -> { verdict, note }).
const PREVIEW_THUMBS = new Map();
function previewLeadFeedback(playId, ids) {
  const play = PREVIEW_THUMBS.get(playId) ?? new Map();
  const all = [...play.values()];
  const kept = all.filter((v) => v.verdict === "up").length, dropped = all.filter((v) => v.verdict === "down").length;
  const verdicts = Object.fromEntries(ids.filter((id) => play.has(id)).map((id) => [id, play.get(id)]));
  return { verdicts, kept, dropped, total: kept + dropped, floor: 10, enough: kept + dropped >= 10 };
}

// A Play that finds people and saves them to "ICP buyers" (GET-1538): the table, its fields as the
// API lists them (the record's own Name first) and its rows. Invented people at invented companies.
// PREVIEW_LATE_TABLE=1: the first read of the fields list does not have the table yet, the way a
// page read before the run made it, so the Play page has to read the list again to show it.
const ICP_BUYER_OBJECT = {
  key: "icp_buyer", label: "ICP buyer", plural: "ICP buyers", icon: "layers", description: "Rows a workflow saved. Edit them like any record.",
  standard: false, records: 4, archived_at: null,
  fields: [
    { key: "name", label: "Name", type: "text", standard: true },
    { key: "title", label: "Title", type: "text" },
    { key: "linkedin_url", label: "Linkedin url", type: "url" },
    { key: "company", label: "Company", type: "text" },
    { key: "domain", label: "Domain", type: "url" },
    { key: "found_as", label: "Found as", type: "number" },
    { key: "company_fit", label: "Company fit", type: "text" },
    { key: "email", label: "Email", type: "email" },
  ],
};
const ICP_BUYER_ROWS = [
  { id: "icp-1", name: "Dana Whitlock", created_at: "2026-11-22T08:00:00Z", archived: false, links: {},
    values: { title: "VP Revenue Operations", linkedin_url: "https://www.linkedin.com/in/dana-whitlock-harborline/", company: "Harborline Freight", domain: "harborline.example", found_as: 1, company_fit: "Runs HubSpot across 40 reps, says forecasting is manual", email: "dana@harborline.example" } },
  { id: "icp-2", name: "Leo Marsh", created_at: "2026-11-22T08:00:00Z", archived: false, links: {},
    values: { title: "Head of Sales", linkedin_url: "https://www.linkedin.com/in/leo-marsh/", company: "Fernpoint Clinics", domain: "fernpoint.example", found_as: 2, company_fit: "Series B, hiring their first RevOps lead", email: "leo.marsh@fernpoint.example" } },
  { id: "icp-3", name: "Mary Ann Okafor", created_at: "2026-11-22T08:00:00Z", archived: false, links: {},
    values: { title: "Director, Sales \"Lumen\" Programs", linkedin_url: "linkedin.com/in/maryann-okafor", company: "Brightwell Labs, Inc.", domain: "brightwell.example", found_as: 1, company_fit: "Uses Lumen Desk today, renewal in Q1" } },
];
let previewFieldReads = 0;
// The fields list itself is fields.mjs's; this adds the built-in objects (GET-1617) and the table to it.
addPreviewObjects(() => {
  previewFieldReads += 1;
  return [...builtInObjects(), ...(process.env.PREVIEW_LATE_TABLE === "1" && previewFieldReads === 1 ? [] : [ICP_BUYER_OBJECT])];
});

addPreviewLinks(builtInLinks);

const routes = [
  ["GET", /^\/api\/fields\/records\/icp_buyer$/, () => ({ records: ICP_BUYER_ROWS, total: ICP_BUYER_ROWS.length })],
  // The GTM Brain (GET-1400): fixtures/brain.mjs.
  ...brainRoutes,
  ...integrationRoutes,
  // The Data model's synced tables (GET-1617): fixtures/dataModel.mjs.
  ...dataModelRoutes,
  // The workspace's GitHub repo, Settings › Repository (GET-1441): fixtures/contextRepo.mjs.
  ...contextRepoRoutes,
  ["GET", /^\/api\/inbox\/signals$/, () => ({ items: INBOX_SIGNALS })],
  ["POST", /^\/api\/inbox\/signals\/[^/]+\/(done|dismiss|reopen)$/, () => ({ ok: true })],
  ...featureRoutes,
  // Settings > Agent activity (GET-898, GET-900): a seeded call log, on every plan.
  ...(await import("./fixtures/api-activity.mjs")).routes,
  // The Events page (GET-939): a live-looking feed, on every plan.
  ...(await import("./fixtures/events.mjs")).routes,
  ["GET", /^\/me$/, () => ME],
  ["GET", /^\/api\/me$/, () => ME],
  ["GET", /^\/api\/onboarding\/status$/, () => ONBOARDING_STATUS],
  ["POST", /^\/api\/onboarding\/tour-seen$/, () => ({ ok: true })],
  // Which CRM is connected (GET-602): the app names it everywhere ("View in HubSpot").
  ["GET", /^\/api\/onboarding\/checklist$/, () => ({ crm: { done: true, provider: "hubspot", imported: true, accounts: 20 } })],
  ["GET", /^\/api\/usage$/, () => USAGE],
  // Settings > Team (GET-1120): the agents behind each person, by the fixture's user ids.
  // Assign (GET-1122), in memory: what the person page and the Team log show.
  // Artifacts > Skills (GET-1250): skills and guidelines, in memory, so an edit shows at once.
  ["GET", /^\/v2\/assignments\/skills$/, (_m, q) => {
    const team = PREVIEW_SKILLS.filter(s => s.status === "active" && (s.kind === "skill" || q.get("pins") === "1")).map(s => ({ ...s, shared: sharedOf(s) }));
    // The team's skills only, as the API serves them (GET-1386): System skills are for agents.
    return { skills: teamSkillsOnly(team) };
  }],
  ["GET", /^\/v2\/desk\/skills\/(system(?::|%3A)[^/]+)$/i, (m, q) => { const s = systemSkills().find(x => x.id === decodeURIComponent(m[1])); return s ? { id: s.id, title: s.title, body: q.get("full") === "1" ? fullText(s) : skillText(s), system: true } : {}; }],
  ["GET", /^\/v2\/(?:assignments|desk\/skills)\/([^/]+)\/history$/, (m) => ({ history: PREVIEW_SKILL_HISTORY[m[1]] ?? [] })],
  ["POST", /^\/v2\/changes\/(h-[^/]+)\/rollback$/, (m) => {
    const id = m[1].slice(2).replace(/-\d+$/, "");
    const h = PREVIEW_SKILL_HISTORY[id] ?? [], i = h.findIndex(v => v.id === m[1]), prev = h[i + 1], s = PREVIEW_SKILLS.find(x => x.id === id);
    if (i < 0 || !prev || !s) return {};
    h[i].undone = true; h[i].can_undo = false;
    Object.assign(s, { title: prev.title, body: prev.body, updated_at: new Date().toISOString() });
    h.unshift({ id: `h-${id}-${h.length}`, action: "restored", at: s.updated_at, by: "Avery Castellan", title: s.title, body: s.body, undone: false, can_undo: false });
    return s;
  }],
  ["GET", /^\/v2\/desk\/library$/, () => ({ items: PREVIEW_SKILLS.filter(s => s.status === "active" && (s.own ? s.audience === "Jordan Reyes" : s.target_role !== "account_executive")).map(s => ({ ...s, shared: sharedOf(s) })) })],
  ["POST", /^\/v2\/desk\/skills$/, async (_m, _q, req) => saveSkill(await readBody(req), true)],
  ["GET", /^\/v2\/assignments$/, () => ({ assignments: PREVIEW_ASSIGNED.filter(a => a.status === "active") })],
  ["POST", /^\/v2\/assignments$/, async (_m, _q, req) => {
    const b = await readBody(req);
    const skill = saveSkill(b, false);
    const a = { id: skill.id, status: "active", audience: skill.audience, target_user_id: b.target_user_id ?? null, ...b };
    if (!b.id) PREVIEW_ASSIGNED.unshift(a);
    PREVIEW_CHANGES.unshift({ id: `c${PREVIEW_CHANGES.length + 1}`, action: `${skill.kind}_${b.id ? "updated" : "assigned"}`, subject: skill.title, audience: skill.audience, assignment_id: skill.id, rolled_back_at: null, created_at: new Date().toISOString() });
    return skill;
  }],
  ["POST", /^\/v2\/assignments\/([^/]+)\/remove$/, (m) => { const a = PREVIEW_ASSIGNED.find(x => x.id === m[1]); if (a) a.status = "removed"; const s = PREVIEW_SKILLS.find(x => x.id === m[1]); if (s) s.status = "removed"; return a ?? s ?? {}; }],
  ["GET", /^\/v2\/changes$/, () => ({ changes: PREVIEW_CHANGES })],
  // Home right sidebar: who's in the repo, and whether your agent is connected.
  ["GET", /^\/api\/workspaces\/[^/]+\/members$/, () => ({ members: USERS.map((u) => ({ user_id: u.id, role: u.role, users: { id: u.id, name: u.name, email: u.email, profile_picture_url: null } })) })],
  ["GET", /^\/api\/connect\/home-status$/, () => ({ agent: { connected: true, client: "Claude" }, audit: { done: true } })],
  ["POST", /^\/v2\/changes\/([^/]+)\/rollback$/, (m) => { const c = PREVIEW_CHANGES.find(x => x.id === m[1]); if (c) { c.rolled_back_at = new Date().toISOString(); const a = PREVIEW_ASSIGNED.find(x => x.id === c.assignment_id); if (a) a.status = "removed"; } return {}; }],
  ["GET", /^\/api\/usage\/team\/[^/]+$/, () => {
    const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
    const about = (id, name) => ({ id, type: "company", name });
    return {
      last_active_at: at(2), calls_7d: 81, calls_30d: 312,
      agents: [{ name: "Claude Code MCP", last_at: at(2) }, { name: "Grok Bot MCP", last_at: at(24) }],
      tools: [{ route: "POST /v2/context", calls: 140 }, { route: "GET /v2/attention", calls: 71 }, { route: "POST /v2/record", calls: 52 }, { route: "GET /v2/deals", calls: 49 }],
      accounts: [{ ...about("c1", "Northwind"), at: at(2) }, { ...about("c2", "Brightlist"), at: at(26) }, { ...about("c3", "Halcyon"), at: at(50) }],
      calls: [
        { id: "1", at: at(2), route: "POST /v2/context", target: "c1", about: about("c1", "Northwind"), status: 200, client: "Claude Code MCP" },
        { id: "2", at: at(3), route: "POST /v2/record", target: "c1", about: about("c1", "Northwind"), status: 200, client: "Claude Code MCP" },
        { id: "3", at: at(26), route: "GET /v2/attention", target: null, about: null, status: 200, client: "Grok Bot MCP" },
      ],
      documents: [{ id: "d1", title: "Doctrine", folder: "Doctrine", shared: "workspace", updated_at: at(3) }, { id: "d2", title: "Q1 push", folder: "Initiatives", shared: "operators", updated_at: at(30) }],
      keys: [{ id: "k1", name: "Claude Code", created_at: at(400), revoked: false, expires_at: null }],
    };
  }],
  ["GET", /^\/api\/usage\/team$/, () => ({ skills: { u1: 6, u2: 4 }, members: {
    u1: { last_active_at: new Date(Date.now() - 2 * 3600e3).toISOString(), calls_7d: 81, agents: [{ name: "Claude Code MCP", last_at: new Date(Date.now() - 2 * 3600e3).toISOString() }, { name: "Grok Bot MCP", last_at: new Date(Date.now() - 86400e3).toISOString() }] },
    u2: { last_active_at: new Date(Date.now() - 3 * 86400e3).toISOString(), calls_7d: 12, agents: [{ name: "Cursor MCP", last_at: new Date(Date.now() - 3 * 86400e3).toISOString() }] },
  } })],
  // Billing, Usage and AI (GET-1447): the GET-1446 contract, from fixtures/billing.mjs.
  ...billingRoutes(),
  ["GET", /^\/api\/workspaces$/, () => ({ workspaces: [{ id: WS, name: "Root", icon: null }] })],
  ["GET", /^\/api\/teams\/[^/]+\/members$/, () => ({ members: USERS.map(u => ({ user_id: u.id, name: u.name, email: u.email, role: u.role, avatar: null })) })],
  ["GET", /^\/api\/teams\/[^/]+\/invitations$/, () => ({ invitations: [] })],
  // Invites (GET-600): the first address gets an email, others return a link, so both result
  // rows show; an example.com address is refused the way the real route refuses a bad one.
  ["POST", /^\/api\/teams\/[^/]+\/invitations$/, async (_m, _q, req) => {
    const body = await readBody(req);
    const email = String(body?.email ?? "");
    if (email.endsWith("@example.com")) return { __status: 400, error: "That address can't be invited." };
    return email.startsWith("maya") ? { emailSent: true } : { emailSent: false, inviteLink: `https://app.useroothq.com/accept-invitation?token=preview-${email.split("@")[0]}` };
  }],
  ["GET", /^\/api\/me\/agent-profile$/, () => ({ job_role: "founder", agent_instructions: "", job_roles: ["founder", "sales", "sdr", "revops"] })],
  ["PATCH", /^\/api\/me\/agent-profile$/, () => ({ ok: true })],
  ["GET", /^\/api\/me\/notification-prefs$/, () => ({ notification_prefs: null })],
  ["PATCH", /^\/api\/me\/notification-prefs$/, () => ({ ok: true })],

  ["GET", /^\/api\/contacts$/, (_m, q, req) => {
    let rows = CONTACTS;
    const needle = (q.get("search") ?? "").trim().toLowerCase();
    if (needle) rows = rows.filter(c =>
      `${c.first_name} ${c.last_name}`.toLowerCase().includes(needle) ||
      (c.email ?? "").toLowerCase().includes(needle) ||
      (c.company ?? "").toLowerCase().includes(needle));
    const limit = Math.min(parseInt(q.get("limit") ?? "50", 10) || 50, 2000);
    const marked = rows.map(c => ({ ...c, in_crm: !NOT_IN_CRM.has(c.id), is_shared: isShared(c.id) }))
      .filter(c => seesRecord(req, c.id, c.in_crm));
    const shown = q.get("space") === "company" ? marked.filter(c => c.in_crm || c.is_shared) : marked;
    return { contacts: shown.slice(0, limit), total: shown.length, limit, offset: 0, crm_connected: true };
  }],
  ["GET", /^\/api\/contacts\/counts$/, () => ({ active: CONTACTS.length, total: CONTACTS.length })],
  ["GET", /^\/api\/contacts\/enrich-active$/, () => ({ jobs: [] })],
  ["GET", /^\/api\/contacts\/(p\d+)$/, (m) => personRecord(m[1]) ?? { error: "not_found" }],
  ["PATCH", /^\/api\/contacts\/[^/]+$/, () => ({ ok: true })],
  // A selection at once (GET-1143): an account shares its people with it on the real API.
  ["POST", /^\/api\/(?:contacts|companies)\/share$/, async (_m, _q, req) => {
    const { ids = [], shared } = await readBody(req);
    return { results: ids.map(id => ({ id, ...setShared(id, shared !== false) })), shared: shared !== false };
  }],
  ["POST", /^\/api\/(?:contacts|companies)\/([^/]+)\/share$/, async (m, _q, req) => setShared(m[1], (await readBody(req)).shared !== false)],
  ["POST", /^\/api\/contacts\/[^/]+\/(mark-lost|mark-client|personal|enrich)$/, () => ({ ok: true })],
  ["POST", /^\/api\/contacts\/bulk-(delete|personal|internal|client)$/, () => ({ ok: true })],
  // Org chart "Add person" — append to the shared world array so the detail
  // re-fetch (onRefresh) shows the new stakeholder immediately.
  ["POST", /^\/api\/contacts$/, async (_m, _q, req) => {
    const b = await readBody(req);
    if (!b.email) return { error: "invalid_email_format" };
    const co = COMPANIES.find(x => x.id === b.company_id) ?? null;
    const contact = {
      id: `p${nextPersonId++}`, workspace_id: WS,
      first_name: b.firstName ?? b.first_name ?? "New", last_name: b.lastName ?? b.last_name ?? "",
      email: b.email, job_title: b.jobTitle ?? null, seniority: null, department: null,
      company: co?.name ?? b.company ?? null, company_id: b.company_id ?? null, domain: co?.domain ?? null,
      linkedin_url: null, pipeline_stage: "identified", source: "manual", status: "active", lead_source: null,
      phone: null, city: null, country: null, photo_url: null,
      created_at: new Date().toISOString(), first_seen_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      deal_stage: null, deal_value: null, deal_health_score: null, memory_summary: null, notes: null,
      enrichment_status: null, interaction_count: 0, is_internal: false, is_personal: false,
      owner_user_id: null, owner_name: null, owner_members: [],
      icp_score: null, intent_score: 0, intent_band: "Dormant", reply_signal: null, reply_at: null,
      last_activity_at: null,
    };
    CONTACTS.push(contact);
    return { contact };
  }],
  ["DELETE", /^\/api\/contacts\/[^/]+$/, () => ({ ok: true })],

  // scope=mine|team: the redesign's My book / Team toggle. The preview viewer (Avery) is a CRM
  // owner, so "mine" always has rows; the CS page scopes by the CS owner, never the AE.
  ["GET", /^\/api\/companies\/list$/, (_m, q) => companiesList(readScope(q.get("scope")))],
  ["GET", /^\/api\/companies\/deals$/, (_m, q) => dealsPayload(readScope(q.get("scope")), q.get("status") ?? "all")],
  ["GET", /^\/api\/network$/, () => {
    const INSIGHTS = [
      { id: "ins:onboarding-speed", kind: "insight", tag: "Win driver", name: "Two-week go-live beat incumbent", quote: "We were live in two weeks. The last vendor took a quarter.", source: "Call · Harborline & Northwind", companyIdx: [0, 1, 2, 5] },
      { id: "ins:crm-drift", kind: "pain", tag: "Pain point", name: "CRM stages drift from call reality", quote: "Reps update HubSpot Friday afternoon from memory.", source: "Call · Meridian & Cobalt", companyIdx: [0, 2, 4, 6, 8] },
      { id: "ins:manual-rollup", kind: "pain", tag: "Pain point", name: "Manual Monday forecast rollups", quote: "RevOps spends 6 hours every Monday reconciling spreadsheets.", source: "Call · Summit & Redwood", companyIdx: [1, 3, 5, 7, 9] },
      { id: "ins:missing-sso", kind: "pain", tag: "Objection", name: "Missing SSO blocked security sign-off", quote: "Security won't sign off without SAML SSO on tier one.", source: "Call · Beacon & Atlas", companyIdx: [2, 6, 10, 12] },
      { id: "ins:pricing-floor", kind: "pain", tag: "Objection", name: "Per-seat pricing pushback on small pilots", quote: "For one team this is more than we pay for the CRM.", source: "Call · Juniper & Halcyon", companyIdx: [3, 4, 11, 13] },
      { id: "ins:governed-agents", kind: "insight", tag: "Buying signal", name: "Wants MCP agents with human approval", quote: "Our reps use Claude all day, we just need diffs approved before CRM writes.", source: "Call · Meridian & Vantage", companyIdx: [0, 7, 14, 15] },
      { id: "ins:multi-thread", kind: "insight", tag: "Win driver", name: "RevOps + VP Sales co-championing", quote: "Once RevOps and VP Sales saw the same pipeline definitions, legal moved fast.", source: "Call · Summit & Beacon", companyIdx: [1, 8, 12, 16] },
      { id: "ins:data-hygiene", kind: "pain", tag: "Pain point", name: "Duplicate contacts across HubSpot & Gong", quote: "Every call creates a second contact record with a personal Gmail.", source: "Email · Pinecrest & Orbital", companyIdx: [4, 9, 13, 17] },
      { id: "ins:exec-briefs", kind: "insight", tag: "Buying signal", name: "Automated weekly board & exec briefs", quote: "Leadership wants one clean brief with call quotes, not 14 dashboards.", source: "Call · Ridgeline & Elmstreet", companyIdx: [5, 10, 18, 19] },
      { id: "ins:champion-churn", kind: "pain", tag: "Risk signal", name: "Champion moved roles mid-cycle", quote: "Dana is moving to lead Strategy next month; need to thread in the new VP.", source: "Call · Cobalt & Fairmont", companyIdx: [2, 11, 15, 18] },
    ];
    const nodes = [
      ...INSIGHTS.map((ins) => ({
        id: ins.id,
        kind: ins.kind,
        name: ins.name,
        tag: ins.tag,
        quote: ins.quote,
        source: ins.source,
        facts: ins.companyIdx.length + 2,
      })),
      ...COMPANIES.map((c) => ({
        id: c.id,
        kind: "company",
        name: c.name,
        domain: c.domain ?? null,
        industry: c.industry ?? null,
        facts: Math.max(2, (c.activity_count ?? 3) % 14 + 2),
      })),
      ...CONTACTS.map((p) => ({
        id: p.id,
        kind: "person",
        name: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email,
        domain: p.domain ?? null,
        title: p.job_title ?? null,
        company_id: p.company_id ?? null,
        facts: Math.max(1, (p.interaction_count ?? 2) % 9 + 1),
      })),
      ...DEALS.slice(0, 18).map((d) => ({
        id: `deal:${d.id}`,
        dealId: d.id,
        companyId: d.company_id,
        kind: "deal",
        name: d.name,
        stage: d.stage ?? null,
        value: d.value ?? null,
        status: d.status ?? "open",
        facts: 3,
      })),
    ];
    const edges = [];
    for (const ins of INSIGHTS) {
      for (const idx of ins.companyIdx) {
        const co = COMPANIES[idx % COMPANIES.length];
        if (!co) continue;
        edges.push({ a: ins.id, b: co.id, type: "mentions", label: ins.tag.toLowerCase(), weight: 4 });
        const peopleAtCo = CONTACTS.filter((p) => p.company_id === co.id).slice(0, 1);
        for (const p of peopleAtCo) {
          edges.push({ a: p.id, b: ins.id, type: "talked_about", label: "mentioned in call", weight: 3 });
        }
      }
    }
    for (const p of CONTACTS) {
      if (p.company_id) {
        edges.push({ a: p.id, b: p.company_id, type: "works_at", label: p.job_title || "works at", weight: 2 });
      }
    }
    for (const d of DEALS.slice(0, 18)) {
      if (d.company_id) {
        edges.push({ a: `deal:${d.id}`, b: d.company_id, type: "deal_on", label: d.stage || "deal", weight: 3 });
      }
    }
    return { nodes, edges, center: null, types: ["mentions", "talked_about", "works_at", "deal_on"] };
  }],
  ["GET", /^\/api\/crm-pipelines$/, () => crmPipelines()],
  // The CRM sync's config, for the Pipeline's "Synced 12m ago" (GET-604).
  ["GET", /^\/api\/crm\/sync-config$/, (_m, q) => ({ config: { provider: q.get("provider") ?? "hubspot", last_synced_at: new Date(Date.now() - 12 * 60_000).toISOString() } })],
  ["GET", /^\/api\/workspaces\/[^/]+\/stages$/, (_m, q) => stagesFor((q.get("pipelineId") ?? "").trim() || null)],
  ["GET", /^\/api\/customer-success\/accounts$/, (_m, q) => csPayload(readScope(q.get("scope")))],
  ["POST", /^\/api\/customer-success\/dismiss$/, () => ({ ok: true })],
  ["GET", /^\/api\/lifecycle\/handoffs$/, () => ({ handoffs, unacknowledged: handoffs.filter((h) => !h.acknowledged_at).length })],
  ["PATCH", /^\/api\/lifecycle\/handoffs\/([^/]+)$/, (m) => {
    const h = handoffs.find((x) => x.id === m[1]);
    if (h) h.acknowledged_at = new Date().toISOString();
    return { ok: true };
  }],
  // One account's deals and tasks (the account page's Overview, Deals and Tasks tabs), in the
  // real routes' shapes: listAccountDeals and GET /api/tasks/account/:id.
  ["GET", /^\/api\/companies\/([^/]+)\/deals$/, (m) => ({
    implied: false, primary_pipeline_ref: null,
    deals: DEALS.filter((d) => d.company_id === m[1]).map((d) => ({
      id: d.id, implied: false, name: d.name, stage: d.stage, status: d.status, value: d.value,
      close_date: d.close_date, owner_email: null, roster: d.roster_people, roster_known: d.roster_known,
      roster_count: d.roster_count, last_stage_change_at: null, products: [], pipeline: d.pipeline,
      hubspot_url: followUpCrm(d.id)?.url ?? null,
      pipeline_id: d.pipeline_id, owners: d.owner_name ? [{ name: d.owner_name }] : [], days_in_stage: 12,
      health: { score: d.health_score, band: d.health_score == null ? null : d.health_score >= 70 ? "healthy" : d.health_score >= 50 ? "watch" : "at_risk" },
    })),
  })],
  // One deal for the deal page (GET-598, so the visual baselines show a real deal rather than a
  // loader): GET /api/companies/:id/deals/:dealId in getAccountDeal's shape. The stage history is
  // a plausible three-step ladder ending in the deal's current stage.
  // "How to win this deal" (GET-793): the worker writes it; here, a fixed paragraph per deal.
  ["POST", /^\/api\/companies\/([^/]+)\/deals\/([^/]+)\/overview$/, (m) => ({
    overview: `${COMPANIES.find((x) => x.id === m[1])?.name ?? "The account"} is in a pilot and the security review is the gate: the questionnaire has sat with their infosec team for two weeks. They want proof the rollout will not add work for the RevOps team, and the CFO has not been on a call yet. Send the completed questionnaire with the SOC 2 report this week, and ask Dana to bring the CFO to the pricing review.`,
    generated_at: new Date().toISOString(),
  })],
  // The intel timeline (GET-794/797): the account's facts on lanes, with one fact replaced.
  ["GET", /^\/api\/companies\/([^/]+)\/intel-timeline$/, (m) => {
    const LANES = [["buying", "Buying signals", ["buying_signal", "expansion_signal"]], ["blockers", "Blockers", ["blocker"]],
      ["objections", "Objections", ["objection"]], ["timeline", "Timeline & budget", ["timeline", "budget", "requirement"]],
      ["stakeholders", "Stakeholders", ["authority", "relationship"]], ["tech", "Tech stack", ["tech_stack"]], ["risks", "Risks", ["risk_signal"]]];
    const laneOf = (c) => LANES.find(([, , cats]) => cats.includes(c))?.[0] ?? null;
    const notes = (companyDetail(m[1])?.notes ?? []).filter((n) => laneOf(n.category));
    const facts = notes.map((n) => ({ id: n.id, category: n.category, lane: laneOf(n.category), label: n.label ?? null, content: n.content ?? "",
      said_at: n.created_at, live: true, superseded_by: null, supersedes: null, status: null, quote: n.metadata?.quote ?? null,
      speaker: null, voiced_by_contact_id: n.metadata?.voiced_by_contact_id ?? null, entity_id: m[1] }))
      .sort((a, b) => String(a.said_at).localeCompare(String(b.said_at)));
    const links = [];
    const obj = facts.filter((f) => f.lane === "objections");
    if (obj.length >= 2) { obj[0].live = false; obj[0].superseded_by = obj[1].id; obj[1].supersedes = obj[0].id; links.push({ from: obj[0].id, to: obj[1].id }); }
    const lanes = LANES.map(([key, label]) => ({ key, label, count: facts.filter((f) => f.lane === key).length }));
    return { days: null, since: null, lanes, facts, links };
  }],
  ["GET", /^\/api\/companies\/([^/]+)\/deals\/([^/]+)$/, (m) => {
    const d = DEALS.find((x) => x.id === m[2] && x.company_id === m[1]);
    if (!d) return { error: "not_found" };
    const co = COMPANIES.find((x) => x.id === m[1]);
    const detail = companyDetail(m[1]);
    const day = 86_400_000;
    const at = (daysAgo) => new Date(Date.now() - daysAgo * day).toISOString();
    const band = d.health_score == null ? null : d.health_score >= 70 ? "healthy" : d.health_score >= 50 ? "watch" : "at_risk";
    return {
      deal: {
        id: d.id, implied: false, name: d.name, stage: d.stage, status: d.status, value: d.value, currency: "USD",
        close_date: d.close_date, opened_date: at(64).slice(0, 10), owner_name: d.owner_name, owner_email: null,
        pipeline: d.pipeline, pipeline_id: d.pipeline_id, days_in_stage: 12, products: [],
        roster: d.roster_people, roster_known: d.roster_known, roster_count: d.roster_count,
        hubspot_url: followUpCrm(d.id)?.url ?? null,
      },
      account: { id: co.id, name: co.name, domain: co.domain },
      people: CONTACTS.filter((c) => c.company_id === m[1]).slice(0, 4).map((c) => ({
        id: c.id, name: `${c.first_name} ${c.last_name}`, email: c.email, title: c.job_title ?? null, photo_url: null, conversations: 2,
      })),
      stages: [
        { label: "Discovery", status: "open", entered_at: at(64), days: 17, current: false },
        { label: "Demo completed", status: "open", entered_at: at(47), days: 35, current: false },
        { label: d.stage, status: d.status, entered_at: at(12), days: 12, current: true },
      ],
      // HubSpot line items as the sync stores them (string-valued properties), so the deal's
      // Products section has something real to total.
      line_items: d.id === "dl-01" ? [
        { name: "Platform licence", quantity: "1", price: "36000", amount: "36000", hs_recurring_billing_period: "P12M", observed_at: at(20) },
        { name: "Onboarding", quantity: "1", price: "6000", amount: "6000", observed_at: at(20) },
      ] : [],
      activity: (detail?.activity ?? []).slice(0, 12),
      // The facts whose source conversation was filed to this deal in the CRM (GET-404).
      notes: (detail?.notes ?? []).map((n) => ({ ...n, filed_to_deal: d.id === "dl-01" && ["n_obj1", "n_obj1b", "n_obj2", "n_buy1", "n_tl1"].includes(n.id) })),
      intel_topics: detail?.intel_topics ?? [],
      // The account's signal set where the fixture has one (Meridian), scored with this deal.
      health: {
        smart: [], numeric: [], history: [],
        ...(detail?.deal_health ?? {}),
        score: d.health_score, band, reason: d.health_reason,
      },
      attributed_count: 0,
      primary_pipeline_ref: null,
    };
  }],
  // Automations (GET-598: its baseline was a loader). The routes' shapes with nothing built
  // yet, so the page shows its templates; the connected tools let the template cards resolve.
  // GET-616: a few of the workspace's own, so the list, its last-run states and History draw.
  ["GET", /^\/api\/automations$/, () => ({ plan: "Custom", limit: null, used: PREVIEW_AUTOMATIONS.length, automations: PREVIEW_AUTOMATIONS, catalogue: [], destinations: [], triggers: [], templates: [] })],
  ["GET", /^\/api\/automations\/runs$/, (_m, q) => previewAutomationRuns(q)],
  ["GET", /^\/api\/workflows$/, () => previewWorkflowList()],
  // The Library tab's cards (GET-1376), from the repo's playbook files.
  // Pages agents and workflows wrote (GET-1379): Artifacts > Pages lists them, /artifacts/pages/:id reads one.
  ["GET", /^\/api\/docs$/, (_m, q) => ({ docs: previewDocs().filter((d) => !q.get("kind") || q.get("kind").split(",").includes(d.kind)) })],
  ["GET", /^\/api\/docs\/([^/]+)$/, (m) => previewDoc(m[1]) ?? { error: "not_found" }],
  ["GET", /^\/api\/workflows\/playbooks$/, () => ({ playbooks: [] })],
  ["GET", /^\/api\/workflows\/runs$/, (_m, q) => previewAutomationRuns(q)],
  ["GET", /^\/api\/workflows\/runs\/([^/]+)$/, (m) => previewWorkflowRun(m[1])],
  ["PATCH", /^\/api\/workflows\/([^/]+)$/, async (m, _q, req) => {
    const a = PREVIEW_AUTOMATIONS.find((x) => x.id === m[1]);
    if (!a) return { error: "not_found" };
    const b = await readBody(req);
    if (typeof b?.enabled === "boolean") a.enabled = b.enabled;
    return { ...a };
  }],
  // Thumbs on a Play's leads (GET-1524), kept in memory for the session.
  ["GET", /^\/api\/workflows\/([^/]+)\/feedback$/, (m, q) => previewLeadFeedback(m[1], String(q.get?.("ids") ?? q.ids ?? "").split(",").filter(Boolean))],
  ["PUT", /^\/api\/workflows\/([^/]+)\/feedback$/, async (m, _q, req) => {
    const b = await readBody(req);
    const play = PREVIEW_THUMBS.get(m[1]) ?? new Map();
    if (b.verdict == null) play.delete(String(b.entity_id)); else play.set(String(b.entity_id), { verdict: b.verdict, note: b.verdict === "down" ? b.note ?? null : null });
    PREVIEW_THUMBS.set(m[1], play);
    const { verdicts, ...stats } = previewLeadFeedback(m[1], []);
    return { verdict: b.verdict ?? null, ...stats };
  }],
  ["POST", /^\/api\/workflows\/([^/]+)\/test-run$/, () => ({ ok: true, run_id: "run-preview-now", trigger: null })],
  // GET-713: one step waiting on a person, so the Approvals tab has something to show.
  ["GET", /^\/api\/workflows\/approvals$/, () => ({ approvals: [{
    run_id: "run-ap-1", requested_at: new Date(Date.now() - 12 * 60000).toISOString(),
    automation: { id: "au-follow-up", name: "Follow-up after every call", trigger: "call_ended" },
    account: { id: "c4", name: "Atlas Health", domain: "atlashealth.example" },
    why: "After the call: Q4 expansion scoping", step: "Step 3 · HubSpot · Create a task", type: "hubspot",
    rows: [{ label: "Tasks", value: "• Send the SOC 2 report to Grace\n• Book the pilot kickoff for the Boston team\n• Share pricing for the Forecasting add-on" }],
    // The review's shape since GET-726: each task on its own, the email it drafted, the summary.
    source: "fireflies", call_to: "grace@atlashealth.example",
    items: [{ index: 2, step: "Step 3 · HubSpot · Create a task", type: "hubspot", action: "task", rows: [], due_days: 1, tasks: [
      { key: 0, title: "Send the SOC 2 report to Grace", due_at: null },
      { key: 1, title: "Book the pilot kickoff for the Boston team", due_at: "2026-10-09T00:00:00Z" },
      { key: 2, title: "Share pricing for the Forecasting add-on", due_at: null },
    ] }],
    earlier: [
      { step: 1, name: "Root · Call summary", detail: "Wrote it", output: { kind: "brief", id: "d-ap-1", title: "Atlas Health call", headline: "Atlas wants Forecasting for the Boston team before Q4 planning.", text: "", parts: [{ label: "What happened", body: "Grace walked through the Boston rollout. Security review is the last gate; she needs the SOC 2 report this week." }] } },
      { step: 2, name: "Root · Draft follow-up", detail: "Wrote the email · Draft in Gmail", mail: { kind: "draft", mailbox: "avery@root.example", to: "grace@atlashealth.example", cc: null }, output: { kind: "email", id: "d-ap-2", title: null, subject: "SOC 2 and the Boston pilot", body: "Hi Grace,\n\nThanks for today. The SOC 2 report is attached, and I'll send times for the Boston kickoff tomorrow.\n\nAvery" } },
    ],
  }] })],
  ["POST", /^\/api\/automations\/approvals\/[^/]+\/(approve|reject)$/, () => ({ ok: true, status: "ok" })],
  // The From picker on every draft (GET-745): your own Gmail accounts.
  ["GET", /^\/api\/actions\/mailboxes$/, () => ({ mailboxes: [
    { id: "mb-1", kind: "gmail", email: "avery@root.example" },
    { id: "mb-2", kind: "gmail", email: "test.user.0001@gmail.com" },
  ], default_id: "mb-1" })],
  // The simple editor's email preview (GET-664), by the live route's shape: the email a run
  // would send for a recent trigger, notice + PDF or the AI's words, as the step says.
  ["POST", /^\/api\/automations\/email-preview$/, async (_m, _q, req) => previewEmail(await readBody(req))],
  ["GET", /^\/api\/automations\/tools$/, () => ({
    meeting: [{ slug: "fireflies", label: "Fireflies" }], crm: [{ slug: "hubspot", label: "HubSpot" }], models: [],
    connected: ["fireflies", "hubspot", "gmail", "slack"],
  })],
  ["GET", /^\/api\/tasks\/account\/([^/]+)$/, (m) => {
    const ofAccount = (t) => t.entity_id === m[1] || CONTACTS.find((c) => c.id === t.entity_id)?.company_id === m[1];
    const commitments = (taskState.commitments ?? []).filter(ofAccount).map((t) => ({ ...t, filed_to_deal: false }));
    const completed = (taskState.completed ?? []).filter(ofAccount).map((t) => ({ ...t, filed_to_deal: false }));
    return { commitments, completed, auto_closed: [], counts: { commitments: commitments.length, completed: completed.length, filed_to_deal: 0 } };
  }],
  // The raw behind a citation (POST /api/evidence/source, GET-612): Meridian's two calls as
  // transcripts and its pricing thread as an email, so a record's source chips open something real.
  ["POST", /^\/api\/evidence\/source$/, async (_m, _q, req) => {
    const { ref } = await readBody(req);
    const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
    if (ref === "source://fireflies/mtg-meridian-security") return { kind: "transcript", title: "Meridian security review", system: "fireflies", date: day(17), content: [
      "Avery Castellan: Thanks for making the time. Where does the pilot stand on your side?",
      "Dana Whitfield: Honestly, the blocker is infosec.",
      "Dana Whitfield: Our infosec team has to clear any tool that touches customer email before we can pilot it",
      "Avery Castellan: Understood. What do they need from us?",
      "Dana Whitfield: The questionnaire, your sub-processor list, and where the data is hosted.",
      "Avery Castellan: I'll send the pack this week and loop in our solutions engineer.",
    ].join("\n") };
    if (ref === "source://fireflies/mtg-meridian-discovery") return { kind: "transcript", title: "Meridian discovery call", system: "fireflies", date: day(21), content: [
      "Avery Castellan: How do forecast calls run today?",
      "Nate Holloway: Clari owns the forecast call today",
      "Dana Whitfield: We're four weeks into a Gong pilot on the enterprise team",
      "Nate Holloway: The per-seat price is hard to justify while we're paying for Gong too",
      "Meera Raman: There's an efficiency budget this half that this could come out of",
      "Meera Raman: I want one forecast number I actually trust",
      "Dana Whitfield: We want a decision before the September board meeting",
    ].join("\n") };
    if (ref === "source://gmail/thr-meridian-pricing") return { kind: "email", title: "Re: Pricing for Meridian", system: "gmail", date: day(2), who: "Meera Raman", content: "Hi Avery,\n\nCan you send annual pricing with onboarding broken out? These reviews normally take us about two weeks, so the sooner the better.\n\nMeera" };
    return { __status: 404, error: "no_content", message: "We have the pointer to this source but not its contents." };
  }],
  // The second-oldest objection replaces the oldest, as the intel-timeline fixture draws it, so the
  // Intel view has a "Changed" topic with its "was → now" (GET-799).
  ["GET", /^\/api\/companies\/([^/]+)\/detail$/, (m) => {
    const d = companyDetail(m[1]);
    if (!d) return { error: "not_found" };
    const obj = (d.notes ?? []).filter((n) => n.category === "objection").sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    if (obj.length >= 2) obj[1].metadata = { ...(obj[1].metadata ?? {}), supersedes: obj[0].id };
    return d;
  }],
  ["GET", /^\/api\/companies\/([^/]+)\/account-health$/, (m) => accountHealthFor(m[1])],
  ["PATCH", /^\/api\/companies\/[^/]+$/, () => ({ ok: true })],
  ["PUT", /^\/api\/companies\/[^/]+\/reports-to$/, () => ({ ok: true })],
  ["POST", /^\/api\/companies\/[^/]+\/mark-client$/, () => ({ ok: true })],
  ["DELETE", /^\/api\/companies\/[^/]+$/, () => ({ ok: true })],

  ["GET", /^\/api\/tasks$/, () => tasksPayload(taskState)],
  ["PATCH", /^\/api\/tasks\/([^/]+)\/([^/]+)$/, async (m, _q, req) => {
    const body = await readBody(req);
    return { ok: true, status: body.status ?? "done" };
  }],
  // Tasks made and moved by hand (routes/api/tasks.mjs, Phase 3.7): new, snoozed, bulk-closed.
  ["POST", /^\/api\/tasks$/, async (_m, _q, req) => previewCreateTask(await readBody(req))],
  ["POST", /^\/api\/tasks\/bulk$/, async (_m, _q, req) => previewBulkTasks(await readBody(req))],
  ["PATCH", /^\/api\/tasks\/([^/]+)\/([^/]+)\/due$/, async (m, _q, req) => previewSnooze(`${m[1]}:${decodeURIComponent(m[2])}`, await readBody(req))],
  // An Insights topic's owner and "Close the loop" (routes/api/insights.mjs).
  ["GET", /^\/api\/insights\/topic-states$/, () => ({ ready: true, owner_ready: true, states: [...topicStates.values()] })],
  ["PUT", /^\/api\/insights\/topic-state$/, async (_m, _q, req) => previewTopicState(await readBody(req))],
  ["POST", /^\/api\/insights\/topics\/([^/]+)\/close-loop$/, (m) => previewCloseLoop(decodeURIComponent(m[1]))],
  ["GET", /^\/api\/flags$/, () => ({ flags: flags.filter(f => f.status === "open") })],
  ["PATCH", /^\/api\/flags\/([^/]+)$/, async (m, _q, req) => {
    const body = await readBody(req);
    const f = flags.find(x => x.id === m[1]);
    if (!f) return { error: "not_found" };
    f.status = body.status ?? f.status;
    if (body.status === "snoozed") f.snoozed_until = body.snoozedUntil ?? null;
    return { flag: f };
  }],

  ["GET", /^\/api\/graph$/, () => GRAPH],
  // Home (GET-1361..1364): counts and the week's chips, invented, so Home can be judged with data.
  ["GET", /^\/api\/memory-topics\/home$/, () => ({
    counts: { companies: 341, contacts: 1251, deals: 86, meetings: 341, emails: 87781, points: 2140, topics: 64 },
    changes: [], changes_total: 23, since: null,
    shifted: [
      { kind: "topic", id: "t1", name: "Pricing", count: 5, last_at: "2026-11-14T10:00:00Z" },
      { kind: "record", id: "c1", name: "Meridian Analytics", record_kind: "company", count: 3, last_at: "2026-11-13T10:00:00Z" },
      { kind: "topic", id: "t2", name: "Security review", count: 2, last_at: "2026-11-12T10:00:00Z" },
    ],
    moves: [{ person: { id: "p1", name: "Dana Whitfield" }, company: "Northwind Logistics", status: "former", label: "VP Sales", said_at: "2026-11-13T10:00:00Z" }],
    new_topics: [{ id: "t3", name: "Data residency", created_at: "2026-11-13T10:00:00Z", points: 4 }, { id: "t4", name: "Q1 budget", created_at: "2026-11-12T10:00:00Z", points: 3 }],
  })],
  // Home's Memory graph: an invented constellation (topics in groups, points, people).
  ["GET", /^\/api\/memory-topics\/constellation$/, () => {
    const groups = { Sales: ["Pricing", "Deal progress", "Outreach"], Product: ["Roadmap", "Security review", "Integrations"], Market: ["Competitors", "Data residency"], Team: ["Hiring", "Q1 budget"] };
    const people = [["p1", "Dana Whitfield"], ["p2", "Omar Reyes"], ["p3", "Lena Vogt"], ["p4", "Priya Natarajan"], ["p5", "Jonas Berg"]];
    const topics = [], beliefs = []; let i = 0;
    for (const [g, names] of Object.entries(groups)) for (const name of names) {
      const id = `t${++i}`; const n = 4 + (i * 7) % 9;
      topics.push({ id, name, description: null, group: g, fact_count: n * 2, last_said_at: "2026-11-12T10:00:00Z", beliefs: n });
      for (let k = 0; k < n; k++) { const [pid, pn] = people[(i + k) % people.length]; beliefs.push({ id: `b${i}_${k}`, topic_id: id, from: [{ id: pid, name: pn }], text: `${name} point ${k + 1}`, proof_count: 1 + (k % 4), last_said_at: "2026-11-10T10:00:00Z" }); }
    }
    return { topics, beliefs };
  }],
  // Memory in two layers (GET-1389): a mixed topic, the shared layer for everyone, "Only you" for the viewer.
  ["GET", /^\/api\/memory-topics\/topics$/, () => ({ topics: PREVIEW_TOPICS })],
  ["GET", /^\/api\/memory-topics\/topic\/([^/?]+)$/, (m) => PREVIEW_TOPIC_PAGES[m[1]] ?? { error: "not_found" }],
  ["GET", /^\/api\/memory-topics\/point\/([^/]+)\/sources$/, () => ({ sources: [
    { id: "f1", content: "Per seat pricing does not work for a team their size.", quote: "Honestly the one thing that keeps coming up is that per seat pricing does not work for a team of our size…", quote_label: "Dana Whitfield, call, 4 Nov", said_at: "2026-11-04T10:00:00Z", source_title: "Northwind pricing call", who: "Dana Whitfield" },
  ] })],
  // Settings > Permissions (GET-1254) with the Memory group (GET-1389), and Profile > Permissions (GET-1390).
  ["GET", /^\/api\/workspaces\/[^/]+\/permissions$/, () => previewPermissions],
  ["PATCH", /^\/api\/workspaces\/[^/]+\/permissions$/, async (_m, _q, req) => Object.assign(previewPermissions, await readBody(req))],
  ["GET", /^\/api\/me\/mail$/, () => previewMail],
  ["PATCH", /^\/api\/me\/mail$/, async (_m, _q, req) => {
    const b = await readBody(req);
    if (b.share_meetings !== undefined) previewMail.share_meetings = b.share_meetings;
    if (b.personal_addresses) previewMail.personal_addresses = b.personal_addresses;
    if (b.mailbox) previewMail.mailboxes = previewMail.mailboxes.map(x => (x.email === b.mailbox ? { ...x, personal: !!b.personal } : x));
    return { ok: true };
  }],
  ["GET", /^\/v2\/pipeline\/portfolio$/, () => PORTFOLIO],
  // The Reports page (routes/api/reportsOverview.mjs): `sections=` as the page asks, over the
  // session's live follow-up and task copies.
  ["GET", /^\/api\/reports\/overview$/, (_m, q) => reportsOverview(q.get("sections"), followUps, taskState)],

  ["GET", /^\/api\/mind\/substrate$/, () => SUBSTRATE],
  ["GET", /^\/api\/mind\/scorecard$/, () => SCORECARD],
  ["GET", /^\/api\/mind\/scorecard\/runs$/, () => SCORECARD_RUNS],
  ["GET", /^\/api\/mind\/context-changes$/, () => CONTEXT_CHANGES],
  ["GET", /^\/api\/mind\/account\/([^/]+)$/, (m) => icpRecord(m[1]) ?? { error: "not_found" }],
  ["PATCH", /^\/api\/mind\/scorecard\/signals\/[^/]+$/, () => ({ signal: SCORECARD.signals[0] })],
  ["DELETE", /^\/api\/mind\/scorecard\/signals\/[^/]+$/, () => ({ ok: true })],
  ["POST", /^\/api\/mind\/(scorecard\/seed|closed-deals)$/, () => ({ ok: true })],
  ["GET", /^\/api\/workspace\/memories$/, () => WORKSPACE_MEMORIES],
  ["GET", /^\/api\/workspace\/memories\/history$/, () => ({ history: [] })],
  ["POST", /^\/api\/workspace\/memories$/, () => ({ ok: true })],
  ["PATCH", /^\/api\/workspace\/memories\/[^/]+$/, () => ({ ok: true })],
  ["DELETE", /^\/api\/workspace\/memories\/[^/]+$/, () => ({ ok: true })],
  ["GET", /^\/api\/foundations$/, () => ({ foundations: [] })],

  ["GET", /^\/api\/skills$/, () => SKILLS],
  // The composer's model levels (GET /api/models): the three the live route offers, Low by default.
  ["GET", /^\/api\/models$/, () => ({
    default: "low",
    models: [
      { key: "low", label: "Low", vendor: "Z.ai", modelLabel: "GLM 5.2" },
      { key: "medium", label: "Medium", vendor: "Anthropic", modelLabel: "Sonnet 5" },
      { key: "high", label: "High", vendor: "Anthropic", modelLabel: "Opus 4.8" },
    ],
  })],
  // The composer's @ picker (GET-613): accounts and people whose name starts with what's typed.
  ["GET", /^\/api\/mentions$/, (_m, q) => {
    const t = String(q.get("q") ?? "").trim().toLowerCase();
    const hit = (name) => !t || name.toLowerCase().split(/\s+/).some(w => w.startsWith(t)) || name.toLowerCase().startsWith(t);
    const companies = COMPANIES.filter(c => hit(c.name)).map(c => ({ id: c.id, kind: "company", label: c.name, detail: c.domain }));
    const people = CONTACTS.filter(p => hit(`${p.first_name} ${p.last_name}`)).map(p => ({ id: p.id, kind: "person", label: `${p.first_name} ${p.last_name}`, detail: p.company }));
    return { results: [...companies, ...people].slice(0, 6) };
  }],
  // The chat fixture's draft (GET-613) by thread; Priorities' drafts (GET-681) for status=pending.
  ["GET", /^\/api\/actions$/, (_m, q) => ({
    actions: q.get("threadId") === "th1" ? TH1_PENDING_ACTIONS
      : !q.get("threadId") && q.get("status") === "pending" ? pendingDrafts.filter((a) => a.status === "pending") : [],
  })],
  ["GET", /^\/api\/agent-actions$/, (_m, q) => ({ actions: q.get("messageId") === "m2" ? TH1_AGENT_ACTIONS : [] })],
  ["POST", /^\/api\/feedback$/, () => ({ ok: true })],
  ["POST", /^\/api\/actions\/([^/]+)\/(approve|reject)$/, (m) => {
    const a = pendingDrafts.find((x) => x.id === m[1]);
    if (a) a.status = m[2] === "approve" ? "sent" : "rejected";
    return m[2] === "approve" ? { status: "sent", result: { id: `msg-${m[1]}` } } : { ok: true };
  }],

  ["GET", /^\/api\/notifications$/, (_m, q) => q.get("archived") === "true" ? { notifications: [], unreadCount: NOTIFICATIONS.unreadCount } : NOTIFICATIONS],
  ["PATCH", /^\/api\/notifications(\/[^/]+)?$/, () => ({ ok: true })],

  // Settings › Repo (GET-668): PREVIEW_REPO=1 serves a connected repo; otherwise nothing is connected.
  ["GET", /^\/api\/personal\/source$/, () => ({ source: process.env.PREVIEW_REPO === "1"
    ? { source_type: "github", connected: true, repo: "avery/root-evidence", branch: "main", base_path: "root", last_synced_at: new Date(Date.now() - 4 * 60_000).toISOString(), auto_sync: true, sync_mode: "webhook" }
    : { source_type: "none", connected: false, repo: null, branch: null, base_path: null, last_synced_at: null } })],
  ["GET", /^\/api\/workspace\/system-log$/, () => SYSTEM_LOG],
  ["GET", /^\/api\/workspace\/system-log\/stats$/, () => SYSTEM_LOG_STATS],
  ["GET", /^\/api\/requests\/log$/, () => ({ requests: [] })],
  ["GET", /^\/api\/activity-stats$/, () => ACTIVITY_STATS],
  ["GET", /^\/api\/adoption$/, () => ADOPTION],
  ["GET", /^\/api\/insights\/themes$/, () => INSIGHT_THEMES],
  ["GET", /^\/api\/insights\/board$/, () => INSIGHT_BOARD],
  ["GET", /^\/api\/home$/, (_m, q) => homeFor(readScope(q.get("scope")), followUps)],
  // The follow-up cards (routes/api/followUps.mjs): the same filters, the same answers, the same
  // 409s for a card already decided.
  ["GET", /^\/api\/follow-ups$/, (_m, q) => {
    const scope = readScope(q.get("scope"));
    const asked = (q.get("status") ?? "").split(",").map((s) => s.trim()).filter((s) => FU_STATUSES.includes(s));
    const statuses = asked.length ? asked : ["ready", "approved", "synced", "skipped"];
    const account = q.get("accountId");
    const rows = followUps.filter((f) => statuses.includes(f.status) && (!account || f.account.id === account)).filter(followUpInScope(scope));
    return { follow_ups: rows, writeback: rows[0]?.writeback ?? followUps[0]?.writeback ?? false, ...(scope ? { scope, scope_unmapped: false } : {}) };
  }],
  // Write-back (routes/api/followUps.mjs POST /:id/sync): approves through the approve fixture
  // below, then answers as a sync that landed everything. Made-up HubSpot ids and a Gmail drafts
  // link; nothing leaves this process.
  ["POST", /^\/api\/follow-ups\/([^/]+)\/sync$/, async (m, q, req) => {
    const f = followUps.find((x) => x.id === m[1]);
    if (!f) return { error: "not_found" };
    if (!f.writeback) return { __status: 409, error: "writeback_off" };
    if (f.status === "merged") return { __status: 409, error: "merged", follow_up: f };
    if (f.status === "synced") return { follow_up: f, filed: 0, sync: f.verdict?.sync ?? null, failed: [], draft: null, complete: true };
    let filed = 0;
    if (f.status === "ready" || f.status === "skipped") {
      const approve = routes.find(([verb, re]) => verb === "POST" && String(re).includes("follow-ups") && String(re).includes("approve"));
      const out = await approve[2](m, q, req);
      if (out?.__status) return out;
      filed = out?.filed ?? 0;
    }
    const now = new Date().toISOString();
    const key = `action_item.followup_${f.id}_`;
    const taskIds = (taskState.commitments ?? []).filter((t) => t.source_id === f.id).map((t) => t.id.slice(t.id.indexOf(key) + key.length));
    const draft = f.email ? { url: "https://mail.google.com/mail/u/0/#drafts", mailbox: viewer?.email ?? null } : null;
    const sync = {
      tasks: Object.fromEntries(taskIds.map((id, i) => [id, String(61800000000 + i)])),
      note: f.verdict?.updates_ticked ? "62900000001" : null,
      draft, synced_at: now, locked_at: null,
    };
    Object.assign(f, { status: "synced", updated_at: now, verdict: { ...(f.verdict ?? {}), sync } });
    return { follow_up: f, filed, sync, failed: [], draft: draft ? { status: "created", ...draft } : null, complete: true };
  }],
  ["POST", /^\/api\/follow-ups\/([^/]+)\/approve$/, async (m, _q, req) => {
    const f = followUps.find((x) => x.id === m[1]);
    if (!f) return { error: "not_found" };
    if (f.status === "approved" || f.status === "synced") return { follow_up: f, filed: 0 };
    if (f.status === "merged") return { __status: 409, error: "merged", follow_up: f };
    if (f.attribution && !f.attribution.chosen) return { __status: 409, error: "attribution_required" };
    const b = await readBody(req);
    const byId = new Map(f.tasks.map((t) => [t.id, t]));
    const seen = new Set();
    const picked = (Array.isArray(b.tasks) ? b.tasks : []).map((x) => ({ x, t: byId.get(String(x?.id)) }))
      .filter(({ x, t }) => t && !t.existing && (!t.dropped || x.restored === true) && !seen.has(t.id) && seen.add(t.id));
    const now = new Date().toISOString();
    taskState.commitments = [...picked.map(({ x, t }) => followUpTask(f, t, x, now)), ...(taskState.commitments ?? [])];
    const sentEmail = b.email && f.email ? b.email : null;
    Object.assign(f, {
      status: "approved", decided_at: now, updated_at: now,
      verdict: {
        tasks_ticked: picked.length,
        tasks_edited: picked.filter(({ x, t }) => String(x.text ?? "").trim() !== t.text).length,
        updates_ticked: (Array.isArray(b.updates) ? b.updates : []).length,
        email_edited: !!sentEmail && (String(sentEmail.subject).trim() !== f.email.subject.trim() || String(sentEmail.body).trim() !== f.email.body.trim()),
      },
    });
    return { follow_up: f, filed: picked.length };
  }],
  ["POST", /^\/api\/follow-ups\/([^/]+)\/skip$/, (m) => {
    const f = followUps.find((x) => x.id === m[1]);
    if (!f) return { error: "not_found" };
    if (f.status === "skipped") return { follow_up: f };
    if (f.status !== "ready") return { __status: 409, error: f.status === "merged" ? "merged" : "already_decided", follow_up: f };
    const now = new Date().toISOString();
    Object.assign(f, { status: "skipped", decided_at: now, updated_at: now });
    return { follow_up: f };
  }],
  ["POST", /^\/api\/follow-ups\/([^/]+)\/attribution$/, async (m, _q, req) => {
    const f = followUps.find((x) => x.id === m[1]);
    if (!f) return { error: "not_found" };
    if (f.status !== "ready" && f.status !== "skipped") return { __status: 409, error: f.status === "merged" ? "merged" : "already_decided", follow_up: f };
    if (!f.attribution) return { __status: 400, error: "no_attribution_question" };
    const choice = String((await readBody(req)).choice ?? "");
    if (choice !== "both" && choice !== "neither" && !f.attribution.options.some((o) => o.id === choice)) return { __status: 400, error: "not_an_option" };
    const dealId = choice === "both" || choice === "neither" ? null : choice;
    const crm = dealId ? followUpCrm(dealId) : null;
    Object.assign(f, {
      attribution: { ...f.attribution, chosen: choice }, deal_id: dealId, crm, hubspot_url: crm?.url ?? null,
      updated_at: new Date().toISOString(),
    });
    return { follow_up: f };
  }],
  ["GET", /^\/api\/home\/settings$/, () => ({ settings: { kinds: { follow_up_quiet: true, meeting_brief: true, follow_up_call: true, reach_out: false }, auto_draft: true } })],
  ["PUT", /^\/api\/home\/settings$/, () => ({ settings: {} })],
  ["GET", /^\/api\/home\/members$/, () => ({ members: USERS.map((u) => ({ id: u.id, name: u.name, avatar: null })) })],
  // The older recommendations' pages only: an engine card ("fu:") has none.
  ["GET", /^\/api\/home\/recommendations\/[^/]+$/, (m) => ({ recommendation: recDetail(LEGACY_RECS.find((r) => m[0].endsWith(`/${r.id}`)) ?? LEGACY_RECS[0]) })],
  ["POST", /^\/api\/home\/recommendations\/[^/]+\/[a-z]+$/, () => ({ ok: true })],
  ["PATCH", /^\/api\/insights\/themes\/[^/]+$/, () => ({ ok: true })],
  ["GET", /^\/api\/routines$/, () => ({ routines: [] })],
  ["GET", /^\/api\/users\/me\/export$/, () => ({ ok: true })],
  ["PATCH", /^\/api\/(users\/me|workspaces\/[^/]+|teams\/[^/]+)$/, () => ({ ok: true })],

  // ── Personal workspace (the private vault) ──
  ["GET", /^\/api\/personal\/source$/, () => ({ source: { source_type: "none" } })],
  ["GET", /^\/api\/personal\/files$/, (m, q) => {
    const folder = q.get("folder");
    const files = personalFiles.filter(f => !folder || f.folder === folder)
      .map(({ content, ...rest }) => rest);
    return { folders: PERSONAL_FOLDERS, files };
  }],
  ["GET", /^\/api\/personal\/files\/([^/]+)$/, (m) => {
    const f = personalFiles.find(x => x.id === m[1]);
    return f ? { file: f } : { error: "not_found" };
  }],
  ["POST", /^\/api\/personal\/files$/, async (m, q, req) => {
    const b = await readBody(req);
    const f = { id: `pf_${personalFiles.length + 1}_${Date.now() % 10000}`, folder: b.folder, subfolder: b.subfolder ?? null, name: (b.name || "Untitled.md"), content: b.content ?? "", source: "human", status: "local_only", updated_at: new Date().toISOString() };
    personalFiles.unshift(f);
    return { file: f };
  }],
  ["PATCH", /^\/api\/personal\/files\/([^/]+)$/, async (m, q, req) => {
    const b = await readBody(req);
    const f = personalFiles.find(x => x.id === m[1]);
    if (!f) return { error: "not_found" };
    if (typeof b.name === "string") f.name = b.name;
    if (typeof b.content === "string") f.content = b.content;
    f.updated_at = new Date().toISOString();
    return { file: f };
  }],
  ["DELETE", /^\/api\/personal\/files\/([^/]+)$/, (m) => {
    const i = personalFiles.findIndex(x => x.id === m[1]);
    if (i >= 0) personalFiles.splice(i, 1);
    return { ok: true };
  }],
];

// ── Tasks made and moved by hand, topic owners, closing the loop (Phase 3.7) ──
// The real routes' shapes over the session's task copy. The board's accounts get stand-in ids
// (the live board sends `companyIds`), so a task made from a topic has an account to hang on.
INSIGHT_BOARD.companyIds = INSIGHT_BOARD.companies.map((_, i) => `ib${i}`);
const topicStates = new Map();
const closedLoops = new Set();
const PREVIEW_DAY = /^\d{4}-\d{2}-\d{2}$/;
const previewFace = (u) => (u ? { id: u.id, name: u.name, avatar: null } : null);

function previewAccount(entityId) {
  const co = COMPANIES.find((c) => c.id === entityId);
  if (co) return { company: co.name, company_id: co.id, company_domain: co.domain, account: null };
  const p = CONTACTS.find((c) => c.id === entityId);
  if (p) return { company: p.company, company_id: p.company_id, company_domain: p.domain, account: `${p.first_name} ${p.last_name}`.trim() };
  const ib = /^ib(\d+)$/.exec(entityId);
  if (ib) return { company: INSIGHT_BOARD.companies[Number(ib[1])] ?? null, company_id: entityId, company_domain: null, account: null };
  return null;
}

// GET /api/tasks as the live route fills it in (GET-607): the said-on-the-call phrase resolved to a
// day (resolveDuePhrase), the contact's company bound by id and domain, and the deal the
// conversation belongs to (the account's open deal) with its name. The stored fixture keeps its
// raw shape, so the account page and the reports read what they always did.
const PHRASE_DAYS = { tomorrow: 1, "in 2 days": 2, "by end of week": 5, Monday: 7, "next Tuesday": 7, "in a couple of weeks": 14, "end of month": 30 };
// Where a task was said, as the extractor stamps it (taskProvenance): Meridian's two promises came
// out of the security review, whose transcript POST /api/evidence/source serves.
const TASK_SOURCE = {
  "p1:action_item.t1": { source_ref: "source://fireflies/mtg-meridian-security", source_title: "Meridian security review", quote: "I'll send the pack this week and loop in our solutions engineer." },
  "p1:action_item.t2": { source_ref: "source://fireflies/mtg-meridian-security", source_title: "Meridian security review", quote: "I'll send the pack this week and loop in our solutions engineer." },
};
function tasksPayload(state) {
  const fill = (t) => {
    const contact = CONTACTS.find((c) => c.id === t.entity_id);
    const companyId = t.company_id ?? contact?.company_id ?? (COMPANIES.some((c) => c.id === t.entity_id) ? t.entity_id : null);
    const co = COMPANIES.find((c) => c.id === companyId);
    const n = PHRASE_DAYS[t.due_phrase ?? ""];
    const due = t.due_at ?? (n == null ? null : new Date(Date.parse(t.recorded_at) + n * 86_400_000).toISOString().slice(0, 10));
    const open = DEALS.filter((d) => d.company_id === companyId && d.status === "open").sort((a, b) => b.value - a.value);
    const deal = t.deal_id ? DEALS.find((d) => d.id === t.deal_id) : open[0];
    return {
      ...TASK_SOURCE[t.id], ...t, due_at: due, occurred_at: t.occurred_at ?? t.recorded_at,
      company: t.company ?? co?.name ?? null, company_id: companyId, company_domain: t.company_domain ?? co?.domain ?? null,
      deal_id: deal?.id ?? null, deal_name: deal?.name ?? null,
      deal_link: t.deal_link ?? (deal ? (open.length === 1 ? "only_open_deal" : "filed") : null),
    };
  };
  return { ...state, commitments: (state.commitments ?? []).map(fill), completed: (state.completed ?? []).map(fill) };
}

function previewTask({ entityId, property, title, due, source, owner, now }) {
  const acct = previewAccount(entityId);
  return {
    id: `${entityId}:${property}`, entity_id: entityId, title, owner_kind: "user",
    owner_name: owner?.name ?? null, owner_email: owner?.email ?? null, status: "open",
    due_at: due ?? null, due_phrase: null, source_type: source.kind, source_id: source.key ?? null,
    source_title: source.title ?? null, source_url: source.kind !== "manual" && source.key ? `/insights/${encodeURIComponent(source.key)}` : null,
    occurred_at: now, recorded_at: now, completed_at: null, completed_reason: null, completed_by: null,
    quote: null, stated_by: null, deal_id: null, deal_link: null, internal: false, kind: "general", actions: [],
    ...(acct ?? { company: null, company_id: null, company_domain: null, account: null }),
    assignee: owner?.id ? previewFace(owner) : owner ? { id: `person:${owner.email ?? owner.name}`, name: owner.name, avatar: null } : null,
    owner_is_member: !!owner?.id, owner_label: owner?.name ?? null,
  };
}

function previewCreateTask(b) {
  if (!String(b.title ?? "").trim()) return { __status: 400, error: "title_required" };
  if (!b.entityId) return { __status: 400, error: "entity_id_required" };
  if (!previewAccount(b.entityId)) return { __status: 404, error: "entity_not_found" };
  if (b.due_at && !PREVIEW_DAY.test(b.due_at)) return { __status: 400, error: "invalid_due_at" };
  const source = { kind: b.source?.kind ?? "manual", key: b.source?.key ?? null, title: b.source?.title ?? null };
  const property = `action_item.manual_${b.client_id ?? Date.now()}`;
  const existing = (taskState.commitments ?? []).find((t) => t.id === `${b.entityId}:${property}`);
  if (existing) return { task: existing, created: false, settled: true };
  const owner = b.owner_user_id ? USERS.find((u) => u.id === b.owner_user_id) : viewer;
  if (b.owner_user_id && !owner) return { __status: 400, error: "owner_not_a_member" };
  const task = previewTask({ entityId: b.entityId, property, title: String(b.title).trim(), due: b.due_at || null, source, owner, now: new Date().toISOString() });
  const deal = b.deal_id ? DEALS.find((d) => d.id === b.deal_id) : null;
  if (deal) Object.assign(task, { deal_id: deal.id, deal_name: deal.name, deal_link: "filed" });
  taskState.commitments = [task, ...(taskState.commitments ?? [])];
  return { __status: 201, task, created: true, settled: true };
}

function previewBulkTasks(b) {
  if (!["open", "done"].includes(b.status)) return { __status: 400, error: "invalid_status" };
  const ids = [...new Set(Array.isArray(b.ids) ? b.ids : [])];
  if (!ids.length) return { __status: 400, error: "ids_required" };
  if (ids.length > 200) return { __status: 400, error: "too_many_ids", max: 200 };
  const now = new Date().toISOString();
  taskState.commitments = taskState.commitments ?? [];
  taskState.completed = taskState.completed ?? [];
  const results = ids.map((id) => {
    const from = b.status === "done" ? taskState.commitments : taskState.completed;
    const i = from.findIndex((t) => t.id === id);
    if (i < 0) return { id, ok: false, error: "not_found" };
    const [t] = from.splice(i, 1);
    const next = b.status === "done"
      ? { ...t, status: "done", completed_at: now, completed_by: "user", completed_reason: "you marked it done" }
      : { ...t, status: "open", completed_at: null, completed_by: null, completed_reason: null, reopened_at: now };
    (b.status === "done" ? taskState.completed : taskState.commitments).unshift(next);
    return { id, ok: true, status: b.status };
  });
  const ok = results.filter((r) => r.ok).length;
  return { status: b.status, results, counts: { ok, failed: results.length - ok } };
}

function previewSnooze(id, b) {
  if (b.due_at === undefined) return { __status: 400, error: "due_at_required" };
  if (b.due_at !== null && b.due_at !== "" && !PREVIEW_DAY.test(b.due_at)) return { __status: 400, error: "invalid_due_at" };
  const t = [...(taskState.commitments ?? []), ...(taskState.completed ?? [])].find((x) => x.id === id);
  if (!t) return { error: "not_found" };
  Object.assign(t, { due_at: b.due_at || null, due_phrase: null });
  return { ok: true, id, due_at: t.due_at, due_phrase: null, settled: true };
}

function previewTopicState(b) {
  if (typeof b.key !== "string" || !b.key.includes("|")) return { __status: 400, error: "invalid_state" };
  if (b.owner_user_id && !USERS.some((u) => u.id === b.owner_user_id)) return { __status: 400, error: "owner_not_a_member" };
  const prev = topicStates.get(b.key) ?? { topic_key: b.key, status: "new", priority: null, notes: "", owner_user_id: null };
  const next = { ...prev, updated_at: new Date().toISOString(), editor: viewer?.name ?? null };
  for (const k of ["status", "priority", "notes", "owner_user_id"]) if (b[k] !== undefined) next[k] = b[k];
  next.owner_name = USERS.find((u) => u.id === next.owner_user_id)?.name ?? null;
  topicStates.set(b.key, next);
  return { state: next };
}

// Customers (the board's money says so) go to the CS owner, everyone else to the AE: Maya Chen and
// Jordan Reyes stand in, the way the CS fixtures name them.
function previewCloseLoop(key) {
  const st = topicStates.get(key);
  if ((st?.status ?? "new") !== "shipped") return { __status: 409, error: "not_shipped", status: st?.status ?? "new" };
  const [sub, tag] = key.split("|");
  const cos = [...new Set(INSIGHT_BOARD.items.filter((i) => i[5] === sub && (i[6] ?? "none") === tag && i[7] >= 0).map((i) => i[7]))];
  if (!cos.length) return { error: "not_found" };
  const topic = INSIGHT_BOARD.tags.find((t) => t.id === tag)?.name ?? null;
  const due = (() => { const d = new Date(); let n = 3; while (n > 0) { d.setDate(d.getDate() + 1); if (d.getDay() % 6) n--; } return d.toISOString().slice(0, 10); })();
  const now = new Date().toISOString();
  const tasks = cos.map((co) => {
    const entityId = `ib${co}`;
    const account = INSIGHT_BOARD.companies[co];
    const customer = !!INSIGHT_BOARD.money?.[co]?.[0];
    const owner = customer ? { name: "Maya Chen", email: "maya@root.example" } : USERS.find((u) => u.id === "u2");
    const extKey = `close_loop:${key}:${entityId}`;
    const created = !closedLoops.has(extKey);
    const property = `action_item.manual_loop_${co}_${tag}`;
    if (created) {
      closedLoops.add(extKey);
      taskState.commitments = [previewTask({ entityId, property, title: topic ? `Tell ${account} the ${topic} fix is live` : `Tell ${account} the fix is live`, due, source: { kind: "close_loop", key, title: topic }, owner, now }), ...(taskState.commitments ?? [])];
    }
    return { id: `${entityId}:${property}`, account_id: entityId, account, owner_name: owner?.name ?? null, owner_role: customer ? "cs" : "ae", created };
  });
  const created = tasks.filter((t) => t.created).length;
  return { created, skipped_existing: tasks.length - created, due_at: due, settled: true, capped: false, tasks };
}

const PERSONAL_FOLDERS = ["inbox", "thoughts", "decisions", "projects", "briefs", "content"];
const personalFiles = [
  { id: "pf_seed_1", folder: "thoughts", subfolder: null, name: "Why agents need a context graph.md", content: "# Why agents need a context graph\n\nAccess is not context...", source: "human", status: "local_only", updated_at: new Date(Date.now() - 3600e3).toISOString() },
  { id: "pf_seed_2", folder: "briefs", subfolder: "meeting-briefs", name: "Pre-call — Meridian Analytics.md", content: "## Meridian Analytics\n\nSecurity review is the gate...", source: "agent", status: "inbox_pending", updated_at: new Date(Date.now() - 7200e3).toISOString() },
  { id: "pf_seed_3", folder: "decisions", subfolder: null, name: "Locked revenue-engineer niche.md", content: "Decision: niche = the Revenue Engineer.", source: "human", status: "local_only", updated_at: new Date(Date.now() - 86400e3).toISOString() },
  { id: "pf_seed_4", folder: "inbox", subfolder: null, name: "Proposed: re-engage cooled accounts.md", content: "Agent proposal awaiting approval.", source: "agent", status: "inbox_pending", updated_at: new Date(Date.now() - 1800e3).toISOString() },
];

const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
const ICP_PAGE = {
  file: { id: "preview-icp", title: "ICP", updated_at: ago(2), prose: "## Who we sell to\n\nB2B SaaS and logistics companies, 100-1,000 employees, a RevOps owner, already on HubSpot.\n\n## Never a fit\n\nUnder 50 employees, no CRM, agencies." },
  latest: { text: "+2 win signals from closed deals", at: ago(2) },
  backtest: null,
};
routes.push(
  ["GET", /^\/api\/mind\/icp-page$/, () => ICP_PAGE],
  // One run waiting on a decision, so Inbox → Results has one to show (GET-1084).
  ["GET", /^\/api\/workflows\/approvals$/, () => ({ approvals: [{ run_id: "run-preview", requested_at: ago(0.1), automation: { id: "a1", name: "Follow-up after calls" }, account: { id: "c1", name: "Meridian Analytics", domain: "meridiananalytics.example" }, why: null, items: [{ index: 0, step: "Draft follow-up", type: "gmail_draft", rows: [], email: { from: null, to: "ops@meridiananalytics.example", subject: "Next steps", body: "Thanks for the time today." } }], status: "awaiting_approval" }] })],
);

const server = http.createServer(async (req, res) => {
  // CORS — the app is on :8080 and calls :3000 directly (VITE_API_URL).
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-root-client, x-preview-user");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;
  if (await handleFieldsPreview(req, res, url, json)) return;
  if (slackBlocksPreview && (await slackBlocksPreview(req, res, url))) return;

  if (path === "/health") return json(res, { ok: true, preview: true });

  // Agent setup uses the same key-list shape as production; no secret is returned.
  if (req.method === "GET" && path === "/api/workspace/api-keys") return json(res, { api_keys: [
    { id: "key-claude-mcp", name: "Claude · MCP", key_prefix: "rt_live_9c4a", capability: "read_write", created_at: "2026-11-01T00:00:00Z", last_used_at: new Date(Date.now() - 18 * 60_000).toISOString(), revoked_at: null, expires_at: null },
    { id: "key-forecast-ro", name: "Cursor · Forecast", key_prefix: "rt_live_2f1e", capability: "read_only", created_at: "2026-11-12T00:00:00Z", last_used_at: new Date(Date.now() - 3 * 3600_000).toISOString(), revoked_at: null, expires_at: null },
  ] });

  for (const [method, re, handler] of routes) {
    if (req.method !== method) continue;
    const m = path.match(re);
    if (!m) continue;
    const out = await handler(m, url.searchParams, req, res);
    let status = out && out.error === "not_found" ? 404 : 200;
    let body = out;
    // A handler that needs another status (the follow-ups' 409s) says so in `__status`.
    if (out && typeof out === "object" && "__status" in out) { const { __status, ...rest } = out; status = __status; body = rest; }
    return json(res, body, status);
  }

  console.warn(`[preview-api] no mock for ${req.method} ${path}`);
  return json(res, { error: "not_mocked", path }, 404);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[preview-api] port ${PORT} is already in use.`);
    console.error(`  If that's the REAL API, stop this server — the app talks to :${PORT} either way.`);
    console.error(`  If it's a stale preview server, kill it and rerun.`);
    process.exit(1);
  }
  throw err;
});
server.listen(PORT, () => {
  console.log(`[preview-api] fixture world on http://localhost:${PORT} — ${COMPANIES.length} companies, ${CONTACTS.length} contacts, ${flags.length} flags`);
});


// ── Automations (GET-616) ─────────────────────────────────────────────────────
// The workspace's own automations and their runs, by the live routes' shapes
// (routes/api/automations.mjs). Times count back from the preview clock.
const agoIso = (mins) => new Date(Date.now() - mins * 60_000).toISOString();
const PREVIEW_AUTOMATIONS = [
  // GET-1375: the quarterly win/loss as its template sets it up: the period's deals from the CRM,
  // Root memory, the real reason per deal, a row each, then the report as a page.
  { id: "au-win-loss", name: "Quarterly win/loss", artifact: null, custom: true, prompt: null, when: "clock", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(60 * 24 * 46), tools: [], frequency: "quarterly", at_time: "08:00", version: 4, draft: null,
    trigger_config: { frequency: "quarterly", at: "08:00", day_of_month: 1, timezone: "Europe/Berlin" },
    // GET-1381: the report reads the table itself; the reasons on Sonnet, the report on Opus by default.
    steps: [
      { id: "s1", type: "memory", config: { deals: { since: "quarter", outcome: "both", skip_table: "Win/loss" } } },
      { id: "s2", type: "agent", config: { mode: "pick", job: "win_loss_reason", extra: "", prompt: "" } },
      { id: "s3", type: "save_rows", config: { table: "Win/loss", upsert_on: "deal_id", rows: "{{steps.s2.output}}" } },
      { id: "s5", type: "agent", config: { mode: "pick", job: "win_loss_report", extra: "", prompt: "", since: "quarter" } },
      { id: "s6", type: "save_dashboard", config: { template: "win_loss", title: "Win/loss" } },
    ] },
  { id: "au-follow-up", name: "Follow-up after every call", artifact: null, custom: true, prompt: null, when: "call_ended", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(120), tools: [], version: 3, draft: null,
    steps: [
      { id: "s1", type: "agent", config: { mode: "pick", job: "follow_up", extra: "", prompt: "", model: "root" } },
      { id: "s2", type: "approval", config: {} },
      { id: "s3", type: "gmail", config: { mode: "draft", to: "{{call.attendees}}" } },
    ] },
  { id: "au-brief", name: "Brief before every external meeting", artifact: null, custom: true, prompt: null, when: "before_meeting", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(40), tools: [], offset_minutes: 30, version: 1, draft: null,
    steps: [
      { id: "s1", type: "agent", config: { mode: "pick", job: "premeeting_brief", extra: "", prompt: "", model: "root" } },
      { id: "s2", type: "slack", config: { channel: "#sales", text: "{{steps.s1.output}}" } },
    ] },
  { id: "au-handoff", name: "Hand over won deals to CS", artifact: null, custom: true, prompt: null, when: "deal_closed_won", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(60 * 26), tools: ["hubspot"], version: 2, draft: null,
    steps: [
      { id: "s1", type: "agent", config: { mode: "pick", job: "deal_handoff", extra: "", prompt: "", model: "root" } },
      { id: "s2", type: "hubspot", config: { action: "note", body: "{{steps.s1.output}}" } },
    ] },
  { id: "au-digest", name: "Monday pipeline digest", artifact: null, custom: true, prompt: null, when: "clock", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(60 * 24 * 4 + 570), tools: [], frequency: "weekly", at_time: "08:00", version: 1, draft: null,
    steps: [
      { id: "s1", type: "agent", config: { mode: "write", job: null, extra: "", prompt: "Summarise what moved in the pipeline last week.", model: "root" } },
      { id: "s2", type: "email", config: { to: "avery@root.example", subject: "Pipeline digest", body: "{{steps.s1.output}}" } },
    ] },
  { id: "au-score", name: "Score every call", artifact: "call_score", custom: false, prompt: null, when: "call_ended", destination: "none", destination_target: null,
    enabled: false, last_run_at: null, tools: [], version: 1, draft: null },
  // GET-1538: a Play whose output is a table of people.
  { id: "au-icp-buyers", name: "Find ICP buyers", artifact: null, custom: true, prompt: null, when: "manual", destination: "none", destination_target: null,
    enabled: true, last_run_at: agoIso(10), tools: [], version: 1, draft: null,
    steps: [
      { id: "s1", type: "agent", config: { mode: "write", job: null, extra: "", prompt: "Find the buyers at companies like our best customers.", model: "root" } },
      { id: "s2", type: "save_rows", config: { table: "ICP buyers", rows: "{{steps.s1.output}}" } },
    ] },
];
// The email step's own subject or body with its variables filled for the sample, as the runner does.
function fillPreview(text, sample, ai) {
  const values = { "account.name": sample.name, "deal.close_date": "September 30, 2026", "deal.amount": "$48,000", "deal.owner": "Avery Castellan", "deal.name": `${sample.name} — Platform` };
  const out = String(text ?? "").replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => (k.endsWith(".output") ? ai : values[k] ?? ""));
  return out.trim();
}

function previewEmail(body) {
  const steps = body?.steps ?? [];
  const mail = steps.find((s) => s.type === "email");
  const samples = [
    { entity_id: "c1", deal_id: "dl-01", name: "Meridian Health", at: agoIso(60 * 30) },
    { entity_id: "c2", deal_id: null, name: "Northwind Logistics", at: agoIso(60 * 24 * 3) },
  ];
  const sample = samples.find((x) => x.entity_id === body?.entity_id) ?? samples[0];
  if (!mail) return { samples, sample, email: null };
  const [to, ...cc] = [mail.config?.to, mail.config?.cc].join(",").split(",").map((x) => x.trim()).filter(Boolean);
  const inline = mail.config?.attach === "none";
  const ai = `${sample.name} signed a three-year agreement for 12 sites.\n\nWho is involved\nDana Ortiz, VP Operations, signed. Sam Lee runs the rollout.\n\nWhat we promised\nKickoff within two weeks; SSO before go-live.`;
  return {
    samples, sample, written: true, ai_text: ai,
    email: {
      to: to ?? null, cc, attach: !inline, filename: `${sample.name} Account Brief.pdf`,
      subject: fillPreview(mail.config?.subject, sample, ai) || `${sample.name} · September 30, 2026 · Closed Won`,
      text: fillPreview(mail.config?.body, sample, ai) || (inline ? ai : `${sample.name} closed won on September 30, 2026.\n\nWe created the account summary for you. You'll find it in the attached PDF, or you can read it in Root: https://app.useroothq.com/pages/preview`),
    },
  };
}

// Newest first. [automation, minutes ago, status, report title?]
// PREVIEW_WINLOSS_LIVE=1: the newest win/loss run is still going, its reasons being written (GET-1381).
const WINLOSS_LIVE = process.env.PREVIEW_WINLOSS_LIVE === "1";
const PREVIEW_RUN_ROWS = [
  ["au-win-loss", 3, WINLOSS_LIVE ? "running" : "ok", WINLOSS_LIVE ? null : "Win/loss report · Q4 2026"],
  ["au-icp-buyers", 10, "ok", null],
  ["au-brief", 40, "ok", "Brief: Meridian Analytics security review"],
  ["au-win-loss", 60 * 24 * 46, "ok", "Win/loss report, Q3"],
  ["au-follow-up", 120, "ok", "Follow-up: Northwind Logistics"],
  ["au-brief", 60 * 5, "ok", "Brief: Beacon Financial renewal"],
  ["au-follow-up", 60 * 7, "ok", "Follow-up: Summit Manufacturing"],
  ["au-handoff", 60 * 26, "awaiting_approval", null],
  ["au-brief", 60 * 27, "ok", "Brief: Juniper Labs kickoff"],
  ["au-follow-up", 60 * 29, "ok", "Follow-up: Cobalt Systems"],
  ["au-follow-up", 60 * 50, "error", null],
  ["au-brief", 60 * 52, "ok", "Brief: Vantage Legal pricing call"],
  ["au-digest", 60 * 24 * 4 + 570, "error", null],
  ["au-follow-up", 60 * 24 * 5, "ok", "Follow-up: Halcyon Retail Group"],
  ["au-handoff", 60 * 24 * 6, "ok", "Handoff: Redwood Insurance"],
  ["au-brief", 60 * 24 * 6 + 200, "ok", "Brief: Orbital Media"],
  ["au-digest", 60 * 24 * 11 + 570, "ok", "Pipeline digest, week 39"],
  ["au-follow-up", 60 * 24 * 12, "ok", "Follow-up: Pinecrest Foods"],
  ["au-digest", 60 * 24 * 18 + 570, "ok", "Pipeline digest, week 38"],
  ["au-win-loss", 60 * 24 * 138, "ok", "Win/loss report, Q2"],
];
// /api/workflows (GET-1371): the list with each row's next run and last three runs, one run step by
// step, the switch, and Run now. The same shapes as routes/api/automations.mjs.
const WIN_LOSS_DETAIL = ["6 deals, 38 calls, 112 emails, reading history for 1", "Found the reason for 6 deals", "Saved to Win/loss: 4 new, 2 updated, kept your edits on 1", "Wrote the report from 14 deals", "Win/loss is live"];
// The deals a win/loss run found, what the reason job said, and what was saved (GET-1381). Invented.
const HS = (id) => `https://app.hubspot.com/contacts/40001/record/0-3/${id}`;
const WIN_LOSS_ITEMS = [
  { key: "dl-harborline", name: "Harborline Freight · Platform", deal_id: "dl-harborline", account_id: "c1", outcome: "lost", amount: 48000, closed: "2026-11-03", owner: "Avery Castellan", url: HS(9101), evidence: "6 calls, 14 emails", crm_reason: "Price" },
  { key: "dl-fernpoint", name: "Fernpoint Clinics · Pilot", deal_id: "dl-fernpoint", account_id: "c2", outcome: "won", amount: 18500, closed: "2026-10-28", owner: "Jules Moreno", url: HS(9102), evidence: "4 calls, 9 emails", crm_reason: null },
  { key: "dl-brightwell", name: "Brightwell Labs · Expansion", deal_id: "dl-brightwell", account_id: "c3", outcome: "won", amount: 32000, closed: "2026-10-21", owner: "Avery Castellan", url: HS(9103), evidence: "3 calls, 22 emails", crm_reason: "Product fit" },
  { key: "dl-oakmere", name: "Oakmere Retail · Rollout", deal_id: "dl-oakmere", account_id: "c4", outcome: "lost", amount: 61000, closed: "2026-10-17", owner: "Sam Lee", url: HS(9104), evidence: "8 calls, 31 emails", crm_reason: "No decision" },
  { key: "dl-saltmarsh", name: "Saltmarsh Energy · Pilot", deal_id: "dl-saltmarsh", account_id: "c5", outcome: "lost", amount: 12000, closed: "2026-10-09", owner: "Jules Moreno", url: HS(9105), evidence: "1 call, 3 emails", crm_reason: "Timing" },
  { key: "dl-copperline", name: "Copperline Media · Platform", deal_id: "dl-copperline", account_id: "c6", outcome: "won", amount: 27500, closed: "2026-10-06", owner: "Sam Lee", url: HS(9106), evidence: "5 calls, 17 emails", crm_reason: null },
  { key: "dl-westvale", name: "Westvale Logistics · Renewal", deal_id: "dl-westvale", account_id: "c7", outcome: "lost", amount: 40000, closed: "2026-10-02", owner: "Avery Castellan", url: HS(9107), evidence: "Nothing on file", crm_reason: "Lost to competitor", history: "reading" },
];
const WIN_LOSS_RESULTS = [
  { key: "dl-harborline", name: "Harborline Freight · Platform", main_reason: "Lost to a competitor: Lumen Desk", confidence: "Proven", agrees_with_crm: "Differs", status: "ok" },
  { key: "dl-fernpoint", name: "Fernpoint Clinics · Pilot", main_reason: "Urgent pain", confidence: "Proven", agrees_with_crm: "No CRM reason", status: "ok" },
  { key: "dl-brightwell", name: "Brightwell Labs · Expansion", main_reason: "Product fit", confidence: "Proven", agrees_with_crm: "Agrees", status: "ok" },
  { key: "dl-oakmere", name: "Oakmere Retail · Rollout", main_reason: "No decision", confidence: "Hunch", agrees_with_crm: "Agrees", status: "ok" },
  { key: "dl-saltmarsh", name: "Saltmarsh Energy · Pilot", main_reason: "Not enough evidence", confidence: "Hunch", agrees_with_crm: "Differs", status: "no_evidence" },
  { key: "dl-copperline", name: "Copperline Media · Platform", main_reason: "Strong internal backer", confidence: "Proven", agrees_with_crm: "No CRM reason", status: "ok" },
];
const WIN_LOSS_SAVED = [
  { id: "rec-1", name: "Harborline Freight · Platform", key: "dl-harborline", state: "updated", edited: ["competitor"] },
  { id: "rec-2", name: "Fernpoint Clinics · Pilot", key: "dl-fernpoint", state: "created", edited: [] },
  { id: "rec-3", name: "Brightwell Labs · Expansion", key: "dl-brightwell", state: "created", edited: [] },
  { id: "rec-4", name: "Oakmere Retail · Rollout", key: "dl-oakmere", state: "updated", edited: [] },
  { id: "rec-5", name: "Saltmarsh Energy · Pilot", key: "dl-saltmarsh", state: "created", edited: [] },
  { id: "rec-6", name: "Copperline Media · Platform", key: "dl-copperline", state: "created", edited: [] },
];
function previewWorkflowList() {
  const runs = previewAutomationRuns(new URLSearchParams()).runs;
  const next = (a) => {
    if (a.when !== "clock" || !a.enabled) return null;
    const d = new Date(Date.now()); d.setUTCHours(8, 0, 0, 0);
    if (a.frequency === "quarterly") { const m = Math.floor(d.getUTCMonth() / 3) * 3 + 3; d.setUTCMonth(m, 1); }
    else if (a.frequency === "weekly") d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
    else d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString();
  };
  return { plan: "Custom", limit: null, used: PREVIEW_AUTOMATIONS.length, catalogue: [], destinations: [], triggers: [], templates: [],
    // PREVIEW_EMPTY_WORKFLOWS=1 shows the empty state (screenshots of the first-run page).
    automations: (process.env.PREVIEW_EMPTY_WORKFLOWS === "1" ? [] : PREVIEW_AUTOMATIONS).map((a) => ({ ...a, can_edit: true, next_run_at: next(a),
      recent_runs: runs.filter((r) => r.routine_id === a.id).slice(0, 3).map(({ id, status, started_at, finished_at, error }) => ({ id, status, started_at, finished_at, error })) })) };
}
function previewWorkflowRun(runId) {
  const run = previewAutomationRuns(new URLSearchParams()).runs.find((r) => r.id === runId);
  if (!run) return { error: "not_found" };
  const a = PREVIEW_AUTOMATIONS.find((x) => x.id === run.routine_id);
  // A live win/loss run (GET-1381): the deals found, the reasons being written now.
  if (a?.id === "au-win-loss" && run.status === "running") {
    return { id: run.id, status: "running", error: null, started_at: run.started_at, credits: 0,
      automation: { id: a.id, name: a.name, trigger: a.when }, waiting: null, trigger: null, test: false,
      steps: [{ step: 1, id: "s1", type: "memory", name: "Root memory", status: "ok", detail: WIN_LOSS_DETAIL[0], items: WIN_LOSS_ITEMS, output: null }] };
  }
  const steps = (a?.steps ?? []).map((st, i, all) => {
    const failed = run.status === "error" && i === all.length - 1;
    const doc = run.document_id && (st.type === "document" || st.config?.job === "win_loss_report");
    return {
      step: i + 1, id: st.id, type: st.type, name: st.config?.label ?? st.type, status: failed ? "failed" : "ok",
      detail: failed ? run.error : (a.id === "au-win-loss" ? WIN_LOSS_DETAIL[i] : "Done") ?? "Done",
      // What GET-1370 logs: a document step's page, a save_rows step's table and count.
      // A document step keeps a Wiki file; an AI step's page is a document (GET-1379).
      ...(doc ? (st.type === "document" ? { file_id: run.document_id, file_title: run.document_title } : { document_id: run.document_id }) : {}),
      ...(st.type === "save_dashboard" ? { dashboard_id: "dash-win-loss", dashboard_title: "Win/loss" } : {}),
      ...(st.type === "save_rows" ? { table: st.config.table, table_label: st.config.table === "Win/loss" ? "Win/loss" : "Win/loss themes", count: st.config.table === "Win/loss" ? 6 : 6, record_ids: [] } : {}),
      ...(a.id === "au-icp-buyers" && st.type === "save_rows" ? { table_label: "ICP buyers", count: ICP_BUYER_ROWS.length, record_ids: ICP_BUYER_ROWS.map((x) => x.id) } : {}),
      // The run table (GET-1381): what each step did per deal.
      ...(a.id === "au-win-loss" && st.type === "memory" ? { items: WIN_LOSS_ITEMS } : {}),
      ...(a.id === "au-win-loss" && st.config?.job === "win_loss_reason" ? { item_results: WIN_LOSS_RESULTS } : {}),
      ...(a.id === "au-win-loss" && st.type === "save_rows" ? { saved: WIN_LOSS_SAVED, record_ids: WIN_LOSS_SAVED.map((x) => x.id) } : {}),
      output: doc ? { kind: "brief", id: run.document_id, title: run.document_title, headline: "Onboarding speed won us 14 deals; price lost us 9.",
        text: "Why we won\nFaster onboarding (14 deals): \"We were live in two weeks.\"\nCRM sync (8): \"It just kept HubSpot right.\"\n\nWhy we lost\nPrice (9): \"The budget was set before we came in.\"\nMissing SSO (5): \"Security would not sign off.\"",
        sections: ["Why we won", "Why we lost"] } : null,
    };
  });
  return { id: run.id, status: run.status, error: run.error, started_at: run.started_at, credits: 0,
    automation: { id: a?.id ?? null, name: a?.name ?? "Deleted workflow", trigger: a?.when ?? null }, steps, waiting: null, trigger: null, test: false };
}
// Pages from the GTM skills (GET-1383): the Objection playbook (one page kept current, its versions) and a
// pre-meeting brief ending in Likely objections. Invented accounts and people.
const PLAYBOOK_ID = "doc-objection-playbook";
const BRIEF_ID = "doc-brief-harborline";
// Who wrote it (GET-1386): the person whose agent or workflow saved it, for Created by.
const PREVIEW_AUTHOR = { id: "u1", name: "Avery Castellan", avatar: null };
const docRow = (id, kind, title, extra = {}) => ({ id, kind, series: null, cadence: null, title, headline: null, subject_entity_id: null, subject: null,
  period_start: null, period_end: null, skill: null, version: 1, status: "live", word_count: 320, created_at: "2026-11-16T08:00:00Z", updated_at: "2026-11-16T08:00:00Z",
  author_user_id: PREVIEW_AUTHOR.id, author: PREVIEW_AUTHOR, ...extra });
const SKILL_DOCS = [
  { row: docRow(PLAYBOOK_ID, "report", "Objection playbook", { series: "page:objection-playbook", version: 3, headline: "Data and privacy is now the top objection: 9 accounts this quarter, up from 4." }),
    versions: [{ id: PLAYBOOK_ID, version: 3, status: "live", created_at: "2026-11-01T08:00:00Z", title: "Objection playbook" },
      { id: "doc-op-v2", version: 2, status: "superseded", created_at: "2026-10-01T08:00:00Z", title: "Objection playbook" },
      { id: "doc-op-v1", version: 1, status: "superseded", created_at: "2026-09-01T08:00:00Z", title: "Objection playbook" }],
    sections: [
      { label: "Data and privacy", body: "**What buyers say**\n\n> \"Our customer data cannot leave the EU, full stop.\"\n> *Dana Whitlock, Harborline, security review call, 4 Nov*\n\n> \"Legal will ask who hosts this before anything else.\"\n> *Leo Marsh, Fernpoint, email, 22 Oct*\n\n**The answer that worked** (Proven): EU hosting in Frankfurt first, then the SOC 2 report in the same email. Harborline and Tessel Labs both booked the security review within a week.\n\n**Proof to use**: the SOC 2 Type II report, the data processing agreement, Calderon Health as a reference.\n\n**What not to say**: \"We're working on it.\" It stalled Fernpoint for three weeks." },
      { label: "Pricing", body: "**What buyers say**\n\n> \"For one team this is more than we pay for the CRM.\"\n> *Priya Nand, Lumen Labs, pricing call, 30 Oct*\n\n**The answer that worked** (Hunch): start with one team for a quarter, then expand. Two deals moved after it; too few to call it proven.\n\n**Proof to use**: the Northwind Freight rollout, one team first, then four.\n\n**What not to say**: a discount in the first call." },
      { label: "Switching from the old CRM", body: "**What buyers say**\n\n> \"We just finished moving to this CRM. Another migration is a hard sell.\"\n> *Mara Lind, Calderon Health, demo, 10 Nov*\n\n**The answer that worked**: No answer has worked yet. New this quarter, 5 accounts.\n\n**Proof to use**: Root reads the CRM where it is; nothing moves.\n\n**What not to say**: \"It's a quick migration.\" There is none, and saying so is the answer." },
    ] },
  { row: docRow(BRIEF_ID, "meeting_brief", "Harborline x Root: security review", { subject: { id: "c-harborline", name: "Harborline", kind: "company" } }),
    versions: [],
    sections: [
      { label: "Purpose and objective", body: "Get security sign-off so the platform deal (72,000) can move to contract this month." },
      { label: "Who is attending", body: "- **Dana Whitlock**, Head of IT. Owns the security review; worried about where data lives.\n- **Jonas Ferre**, RevOps lead. Your champion; wants the HubSpot sync live before Q1." },
      { label: "Where the deal stands", body: "Proposal sent 28 Oct. Waiting on security since 4 Nov." },
      { label: "Open from earlier", body: "- You promised the data processing agreement (4 Nov call).\n- Jonas asked for a rollout plan for two teams." },
      { label: "Questions to ask", body: "1. What does your security review need from us, in order?\n2. Who signs after Dana?" },
      { label: "Likely objections", body: "- **Data and privacy** (raised 4 Nov): \"Our customer data cannot leave the EU, full stop.\" Dana Whitlock. Answer that worked: EU hosting in Frankfurt, then the SOC 2 report.\n- **Pricing** (similar accounts, 7 this quarter). Answer that worked: start with one team for a quarter, then expand." },
    ] },
];

// The run outputs as documents (GET-1379), so a workflow's page opens inside Artifacts in the preview.
function previewDocs() {
  const runs = previewAutomationRuns(new URLSearchParams()).runs.filter((r) => r.document_id);
  return [...SKILL_DOCS.map((d) => d.row), ...runs.map((r) => ({
    id: r.document_id, kind: /^(Brief|Follow-up|Handoff)/.test(r.document_title ?? "") ? "brief" : "report", series: r.routine_id === "au-win-loss" ? "win_loss" : null,
    cadence: r.routine_id === "au-win-loss" ? "quarterly" : null, title: r.document_title, headline: r.routine_id === "au-win-loss" ? "You won 14 of 23 closed deals, up from 48% last period." : null,
    subject_entity_id: null, subject: null, period_start: null, period_end: null, skill: null, version: 1, status: "live", word_count: 240,
    created_at: r.finished_at, updated_at: r.finished_at, author_user_id: PREVIEW_AUTHOR.id, author: PREVIEW_AUTHOR,
  }))];
}
function previewDoc(id) {
  const own = SKILL_DOCS.find((x) => x.row.id === id || x.versions.some((v) => v.id === id));
  if (own) return { document: { ...own.row, sections: own.sections, body_md: "", content_hash: null, generated_from: ["Granola", "Gmail"], author_user_id: null, written_by: "automation", supersedes_id: null },
    subject: own.row.subject ?? null, sources: [], mentions: [], outgoing: [], backlinks: [], versions: own.versions, related: [], chunks: 0, can_manage: true };
  const d = previewDocs().find((x) => x.id === id);
  if (!d) return null;
  const sections = d.series === "win_loss"
    // The report job's page (GET-1382): the numbers as stat tiles, then the sections, quotes with their source.
    ? [{ label: "The numbers", blocks: [{ type: "metrics", items: [
         { label: "Win rate", value: 61, unit: "pct", note: "48% last period", tone: "good" },
         { label: "Won", value: 14, note: "412,000 in amount" },
         { label: "Lost", value: 9, note: "268,000 in amount" },
         { label: "Won amount", value: 412000, unit: "usd", note: "268,000 lost" }] }] },
       { label: "Summary", body: "You won 14 of 23 closed deals, up from 48% last period. Onboarding speed decided most wins; price decided most losses." },
       { label: "Why you win", body: "**Faster onboarding** (14 deals, 412,000). Buyers named the two-week go-live again and again.\n\n> \"We were live in two weeks. The last vendor took a quarter.\"\n> *Call with Dana Whitlock, Harborline, 12 Mar*\n\n**CRM sync** (8 deals). It kept HubSpot right without anyone touching it.\n\n> \"It just kept HubSpot right.\"\n> *Email from Leo Marsh, Fernpoint, 3 Apr*" },
       { label: "Why you lose", body: "**Price** (9 deals, 268,000), mostly where the budget was set before you came in. **Missing SSO** (5 deals).\n\n> \"The budget was set before you came in.\"\n> *Call with Priya Nand, Lumen Labs, 28 Feb*" },
       { label: "Three things to change", body: "1. Lead with the onboarding plan in the first call.\n2. Bring SSO forward on the roadmap.\n3. Ask about budget timing in discovery." }]
    : [{ label: "At a glance", body: "- Renewal is on track\n- Champion is engaged\n- One open question on pricing" }];
  return { document: { ...d, sections, body_md: "", content_hash: null, generated_from: ["HubSpot"], author_user_id: null, written_by: "workflow", supersedes_id: null },
    subject: null, sources: [], mentions: [], outgoing: [], backlinks: [], versions: [], related: [], chunks: 0, can_manage: true };
}
function previewAutomationRuns(q) {
  const days = Number(q.get("days"));
  const routines = (q.get("routines") ?? "").split(",").filter(Boolean);
  const statuses = (q.get("status") ?? "").split(",").filter(Boolean);
  // Each run keeps its index in the whole list, so its id is the same however the list is narrowed.
  const inWindow = PREVIEW_RUN_ROWS.map((r, i) => [...r.slice(0, 4), i]).filter(([id, mins]) => (!(days > 0) || mins <= days * 1440) && (!routines.length || routines.includes(id)));
  const name = (id) => PREVIEW_AUTOMATIONS.find((a) => a.id === id);
  const runs = inWindow.filter(([, , st]) => !statuses.length || statuses.includes(st)).map(([id, mins, status, title, i]) => ({
    id: `run-${id}-${i}`, routine_id: id, when: name(id)?.when ?? null, automation: name(id)?.name ?? "Deleted workflow", artifact: null,
    status, started_at: agoIso(mins), error: status === "error" ? "The model timed out before it finished." : null,
    document_id: title ? `doc-${id}-${i}` : null, document_title: title, version: name(id)?.version ?? 1,
    finished_at: new Date(Date.parse(agoIso(mins)) + (id === "au-win-loss" ? 194_000 : 38_000)).toISOString(),
  }));
  return {
    stats: { days: days > 0 ? days : null, runs: inWindow.length, failed: inWindow.filter((r) => r[2] === "error").length, reports: inWindow.filter((r) => r[3]).length },
    runs,
  };
}
