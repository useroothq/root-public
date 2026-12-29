// The GTM Brain in the preview (GET-1400; markdown files since GET-1410): /api/brain as the API answers
// it, built by core's own brain code over an in-memory database: an invented company's brain (Root
// selling to RevOps teams), moved from items into files the way a real workspace is, with links between
// the files and a few suggested diffs. Accept, Dismiss and Save work and stick for the life of the
// server. Invented names only.
import { cleanEvidence } from "../../../../packages/core/dist/brain/sections.mjs";
import { runSteps } from "../../../../packages/core/dist/brain/setup.mjs";
import * as brain from "../../../../packages/core/dist/brain/files.mjs";
import * as gov from "../../../../packages/core/dist/brain/governance.mjs";
import * as skillsMod from "../../../../packages/core/dist/brain/skills.mjs";
import { normPath, BRAIN_PATH, BRAND_PATH, slug } from "../../../../packages/core/dist/brain/markdown.mjs";
import { memDb } from "../../../../packages/core/test/helpers/memDb.mjs";

const RIGHTS = { read: true, propose: true, decide: true, write: true };
const WS = "00000000-0000-4000-8000-0000000000ws";
const ME = "u1";
const PEER = "u2";
const callerOf = (req) => {
  const auth = String(req?.headers?.authorization ?? "");
  if (auth.includes("preview-token.member")) {
    return { userId: PEER, name: "Jordan Reyes", actor: { userId: PEER, kind: "person" }, viewer: { userId: PEER }, rights: { read: true, propose: true, decide: true, write: false } };
  }
  return { userId: ME, name: "Avery Castellan", actor: { userId: ME, kind: "person" }, viewer: { userId: ME }, rights: RIGHTS };
};
const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const item = (section, title, body, fields = {}, evidence = {}, extra = {}) => ({
  id: id(), workspace_id: WS, section, key: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title, body, fields, evidence: cleanEvidence(evidence), status: "live",
  origin: extra.origin ?? "setup", link_kind: extra.link_kind ?? null, link_id: extra.link_id ?? null, updated_at: extra.at ?? day(2), created_at: day(12),
});
const q = (text, label, account) => ({ text, label, account });

const ITEMS = [
  item("market", "Overview", "Revenue teams are moving from seat-based CRMs to agents that work the pipeline for them. Budgets for new point tools are flat; spend goes to what replaces manual RevOps work.",
    { shifting: ["Agents doing RevOps work, not dashboards", "Budgets moving from seats to outcomes", "Buyers expect it to work with Claude and ChatGPT"] },
    { quotes: [q("We are not buying another dashboard. If it does the work for us, we will look at it.", "Dana Whitlow, call, 12 Nov", "Harborline")], counts: { calls: 6, accounts: 4 } }, { version: 3, at: day(1), origin: "memory" }),
  item("market", "Ideal customer profile", "## Who we sell to\n\nB2B SaaS, 50 to 500 people, sales-led, a RevOps owner, on HubSpot or Salesforce.\n\n## Never a fit\n\nUnder 20 people, no CRM, agencies.",
    {}, { counts: { won: 9, lost: 4 } }, { link_kind: "icp", link_id: "icp", version: 4, at: day(6) }),
  item("market", "Company", "# Root\n\nCustomer memory and a GTM brain for revenue teams, used through their own agent.", {}, { sources: [{ title: "root.example", url: "https://root.example" }] },
    { link_kind: "context_file", link_id: "f-about", version: 2, at: day(9) }),
  item("personas", "RevOps leader", "Owns the CRM, the forecast and the tooling. Measured on forecast accuracy and how fast reps get set up.",
    { role: "Head of Revenue Operations", titles: ["Head of RevOps", "Director of Sales Operations", "VP Revenue Operations"], responsibilities: ["CRM hygiene", "Forecast", "Tool stack"],
      problems: ["Reps don't log calls", "The forecast is a guess", "Every tool wants a seat"], how_they_buy: "Finds it, runs a two-week pilot with one team, then brings in the CRO.",
      words: ["I spend Fridays cleaning the CRM", "Nobody trusts the forecast"] },
    { quotes: [q("I spend every Friday cleaning up what reps didn't log.", "Mira Holt, call, 6 Nov", "Fernpoint"), q("Nobody trusts the forecast, including me.", "Tom Asher, call, 30 Oct", "Quillbridge")], counts: { calls: 5, accounts: 4 } },
    { version: 2, at: day(3), origin: "memory" }),
  item("personas", "Founder or GTM engineer", "Runs sales themselves or builds the GTM stack. Lives in Claude Code and wants tools their agent can use.",
    { role: "Founder, GTM engineer", problems: ["No time to keep a CRM", "Context scattered across tools"], how_they_buy: "Self-serve. Connects it to their agent the same day." },
    { quotes: [q("If my agent can't use it, I won't.", "Rowan Hale, call, 2 Nov", "Lumen Labs")], counts: { calls: 3, accounts: 3 } }),
  item("pillars", "It does the RevOps work", "Calls, emails and deals become a record your agent works from. Nobody fills in a CRM.", { for: ["RevOps leader", "Founder or GTM engineer"], proof: ["Harborline cut CRM cleanup from a day a week to none"] }),
  item("pillars", "Works with the agent you use", "Claude, ChatGPT, Cursor. One connection, the whole account.", { for: ["Founder or GTM engineer"] }),
  item("objections", "We already have a CRM", "Buyers think it replaces HubSpot. It sits on top and keeps it current.", { response: "Keep HubSpot. We fill it in from your calls and emails, so the CRM is finally right.", status: "proven", raised: 7, trend: "steady" },
    { quotes: [q("We just finished moving to HubSpot, I'm not doing that again.", "Imogen Farrow, call, 8 Nov", "Meridian Analytics")], counts: { calls: 7, accounts: 5 } }, { origin: "page" }),
  item("objections", "Security review", "Who hosts the data, and can it stay in the EU.", { response: "EU hosting, then the SOC 2 report and the DPA.", status: "hunch", raised: 3, trend: "rising" },
    { quotes: [q("Legal will ask where the transcripts live before anything else.", "Dana Whitlow, call, 12 Nov", "Harborline")], counts: { calls: 3, accounts: 3 } }),
  item("competitors", "Tallyline", "# Tallyline\n\nConversation intelligence for sales teams. Records calls, scores reps.\n\n## How we win\n\nWe work through their agent, not another app.",
    { mentions: 6, deals: 2, last_seen: day(4).slice(0, 10), how_we_win: "Agent first, no seat per rep." },
    { quotes: [q("Tallyline gives us recordings, but nobody acts on them.", "Tom Asher, call, 30 Oct", "Quillbridge")], counts: { calls: 6, accounts: 4 } }, { link_kind: "context_file", link_id: "f-c1", version: 3 }),
  item("competitors", "Brightwater CRM", "# Brightwater CRM\n\nAn AI-first CRM. Replaces the CRM rather than filling it.", { mentions: 2, deals: 1, last_seen: day(15).slice(0, 10) }, { counts: { calls: 2, accounts: 2 } }, { link_kind: "context_file", link_id: "f-c2" }),
  item("signals", "Hiring a RevOps lead", "A first RevOps hire means the stack is being rebuilt.", { type: "hiring", look_for: ["Head of RevOps", "Sales Operations Manager"], why: "They buy tools in the first 90 days." }),
  item("signals", "Raised a Series A or B", "", { type: "funding", look_for: ["Series A", "Series B"], why: "Sales team doubles in a year." }),
  item("signals", "Moved to HubSpot", "", { type: "tech_stack", look_for: ["HubSpot job posts", "HubSpot on the site"], why: "A fresh CRM nobody fills in." }),
  item("signals", "Hiring SDRs", "", { type: "hiring", look_for: ["Sales Development Representative"], why: "More outbound means more activity nobody logs." }),
  item("signals", "Buying a call recorder", "", { type: "tech_stack", look_for: ["Gong or Chorus on job posts"], why: "They record calls but nobody acts on them yet." }),
  item("keywords", "CRM hygiene", "", { intent: "problem", where: ["LinkedIn", "Search"] }),
  item("keywords", "AI RevOps", "", { intent: "category", where: ["Search"] }),
  item("voice", "Short and plain", "Short sentences. No dashes. Outcome first.", { do: ["Say what it does for them", "Use their words"], dont: ["Hype", "Jargon like synergy"], phrases: ["Nobody fills in a CRM"] }),
];

const PROPOSALS = [
  { id: id(), section: "competitors", key: "quillstone", item_id: null, kind: "new", title: "Quillstone", body: "# Quillstone\n\nA revenue agent that writes follow-ups. Named as an alternative on two calls.",
    fields: { mentions: 3 }, evidence: cleanEvidence({ quotes: [q("We're also looking at Quillstone, they draft the follow-ups for us.", "Mira Holt, call, 14 Nov", "Fernpoint"), q("Quillstone came up in our evaluation.", "Imogen Farrow, email, 15 Nov", "Meridian Analytics")], counts: { calls: 2, emails: 1, accounts: 2 } }),
    reason: "Named in 3 conversations at 2 accounts", origin: "memory", created_at: day(1), updated_at: day(0.2) },
  { id: id(), section: "objections", key: "security-review", item_id: ITEMS[8].id, kind: "update", title: "Security review", body: null,
    fields: { status: "proven", raised: 5, trend: "rising" }, evidence: cleanEvidence({ quotes: [q("The EU hosting answer was what got legal comfortable.", "Dana Whitlow, call, 16 Nov", "Harborline")], counts: { calls: 5, accounts: 4 } }),
    reason: "Raised 5 times this month; the EU hosting answer moved two deals forward", origin: "memory", created_at: day(0.5), updated_at: day(0.5) },
  { id: id(), section: "personas", key: "revops-leader", item_id: ITEMS[3].id, kind: "update", title: "RevOps leader", body: null,
    fields: { problems: ["Reps don't log calls", "The forecast is a guess", "Every tool wants a seat", "Board asks for pipeline numbers weekly"] },
    evidence: cleanEvidence({ quotes: [q("The board wants pipeline numbers every Monday and I build them by hand.", "Tom Asher, call, 15 Nov", "Quillbridge")], counts: { calls: 1, accounts: 1 } }),
    reason: "A RevOps leader described a new problem", origin: "memory", created_at: day(0.8), updated_at: day(0.8) },
];

const HOW_WE_SELL = `---
title: How we sell
status: proven
---

# How we sell

Founder-led today, one AE from January. Land with one team, expand to the revenue org. (edit, Nov 12 2026)

## Motions

- Inbound from the agent crowd: Claude Code and Cursor users who find us through the MCP server
- Outbound to RevOps leaders at [mid-market SaaS](icp/mid-market-saas.md), triggered by a first RevOps hire

## Process

1. First call: their CRM pain, in their words
2. Two-week pilot with one team, connected to their agent the same day
3. CRO review with the pilot's numbers

## Pricing approach

No list prices. Talk to the founder; a team licence after the pilot.
`;

const VOICE = `---
title: Voice
status: proven
updated: 2026-11-18
sources:
  - root.example <https://root.example>
---

# How Root sounds

Short, plain, outcome first. We say what it does for them, in their words. (research: root.example, Nov 18 2026)

## Rules

- One idea a sentence. Short sentences.
- Lead with what changes for the reader, then how.
- Use the buyer's words: "the CRM is finally right", not "data hygiene".
- No dashes, no hype, no exclamation marks.

## Words you use

- Customer memory
- Nobody fills in a CRM
- Works with the agent you use

## Words you avoid

- Synergy, revolutionary, game-changing
- "AI-powered" on its own
- Seats, licences (until pricing comes up)

> If my agent can't use it, I won't. (Rowan Hale, call, 2 Nov)
`;

// The research setup (PR 2): a server run part way through, on the user's own plan, no web search.
const SETUP = { run: { id: "run-1", mode: "server", status: "waiting", created_at: day(0.05), finished_at: null },
  steps: runSteps([
    { id: "company", status: "done", note: null, proposals: 4 }, { id: "icp", status: "done", note: null, proposals: 3 },
    { id: "competitors", status: "needs_agent", note: "Needs a web search. Ask your agent to do this step." },
    { id: "stack", status: "needs_agent", note: "Needs a web search. Ask your agent to do this step." },
    { id: "voice", status: "waiting", note: "Waiting for your Claude or Codex" },
  ]), website: "root.example", company: "Root", ai_source: "own_plan", web_search: false, rights: RIGHTS };

const readBody = (req) => new Promise((resolve) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } }); });

// The workspace: its company page and two competitor pages (brain files in place), the ICP, the old
// items, then the move into files, a few edits that link the files, and suggestions from calls.
// PREVIEW_BRAIN=small: a brain just started (three files); full: a big one (40+ files); else the usual.
const MODE = process.env.PREVIEW_BRAIN ?? "default";

/** A brain just started: the company page, the voice and one competitor. */
async function smallBrain() {
  await brain.writeFile(db, WS, { path: "brain/VOICE.md", text: VOICE }, actor, { note: "From research" });
  await brain.applyDirect(db, WS, { path: "brain/COMPANY.md", body: "# Root\n\nCustomer memory and a GTM brain for revenue teams, used through their own agent.\n\n## What we offer\n\nOne record your agent works from.\n\n## Who we serve\n\nRevenue teams at B2B SaaS companies." }, actor, { note: "Edited" });
  await brain.applyDirect(db, WS, { section: "competitors", title: "Tallyline", body: "# Tallyline\n\nConversation intelligence for sales teams.", links: [{ path: "brain/VOICE.md", label: "Voice" }] }, actor, { note: "Added" });
  const AGE = { "brain/VOICE.md": 0.1, "brain/COMPANY.md": 3, "brain/competitors/tallyline.md": 12 };
  for (const r of db.tables.workspace_context_files) if (AGE[r.path] != null) r.updated_at = day(AGE[r.path]);
}

/** A big brain: thirty more files over every folder, linked to each other, spread over the quarter. */
async function fullBrain() {
  const more = {
    icp: ["Fintech scale-ups", "Logistics platforms", "Vertical SaaS", "Agencies with a product", "PLG teams adding sales"],
    personas: ["Head of Sales", "Sales engineer", "CS leader", "Marketing ops", "Founder-seller", "Data lead"],
    competitors: ["Quillstone", "Mosaic Revenue", "Pipelane", "Signalgrid", "Cadence One", "Harbor AI", "Bluefin CRM"],
    objections: ["Our data is too messy", "We built this in-house", "Security wants SSO first", "Too many tools already", "Need it in Salesforce", "Price per seat", "Who owns it", "AI makes things up"],
  };
  let k = 0;
  for (const [section, titles] of Object.entries(more)) for (const t of titles) {
    const others = Object.entries(more).filter(([s2]) => s2 !== section).map(([s2, ts]) => ({ section: s2, title: ts[(k + ts.length) % ts.length] }));
    const links = others.slice(0, 1 + (k % 2)).map((o) => ({ path: `brain/${o.section}/${o.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`, label: o.title }));
    await brain.applyDirect(db, WS, { section, title: t, body: `${t}: written from calls and research.`, links }, actor, { origin: "memory", note: "From calls" });
    const p = `brain/${section}/${t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`;
    const r = db.tables.workspace_context_files.find((x) => x.path === p);
    if (r) r.updated_at = day([0.1, 0.5, 2, 4, 6, 9, 14, 21, 28, 40, 55, 70, 85][k % 13]);
    k++;
  }
}

const db = memDb({
  workspaces: [{ id: WS, name: "Root" }],
  workspace_members: [
    { workspace_id: WS, user_id: ME, role: "owner" },
  ],
  users: [
    { id: ME, name: "Avery Castellan" },
    { id: PEER, name: "Jordan Reyes" },
  ],
  foundations: [{ workspace_id: WS, kind: "icp", body_md: "# Ideal customer profile\n\nB2B SaaS, 50 to 500 people, sales-led, a RevOps owner, on HubSpot or Salesforce.\n\n## Never a fit\n\nUnder 20 people, no CRM, agencies.", updated_at: day(6) }],
  workspace_context_files: [
    { id: "f-about", workspace_id: WS, kind: "about", title: "Root", body: "# Root\n\nCustomer memory and a GTM brain for revenue teams, used through their own agent.", visibility: "workspace", created_by: ME, created_at: day(20), updated_at: day(9) },
    { id: "f-c1", workspace_id: WS, kind: "reference", folder: "Competitors", title: "Tallyline", body: "# Tallyline\n\nConversation intelligence for sales teams. Records calls, scores reps.", visibility: "workspace", created_by: ME, created_at: day(20), updated_at: day(8) },
    { id: "f-c2", workspace_id: WS, kind: "reference", folder: "Competitors", title: "Brightwater CRM", body: "# Brightwater CRM\n\nAn AI-first CRM. Replaces the CRM rather than filling it.", visibility: "workspace", created_by: ME, created_at: day(20), updated_at: day(8) },
  ],
  brain_items: MODE === "small" ? [] : ITEMS.filter((i) => !(i.section === "market" && i.key !== "overview")),
});
const actor = { userId: ME, kind: "person" };
const peerActor = { userId: PEER, kind: "person" };
const ready = (async () => {
  await brain.migrateBrain(db, WS);
  if (MODE === "small") { await smallBrain(); return; }
  const link = async (path, links) => { await brain.applyDirect(db, WS, { path, links }, actor, { note: "Linked" }); };
  await link("brain/personas/revops-leader.md", [{ path: "brain/objections/we-already-have-a-crm.md", label: "We already have a CRM" }, { path: "brain/objections/security-review.md", label: "Security review" }, { path: "brain/competitors/tallyline.md", label: "Tallyline" }]);
  await link("brain/personas/founder-or-gtm-engineer.md", [{ path: "brain/competitors/brightwater-crm.md", label: "Brightwater CRM" }]);
  await link("brain/competitors/tallyline.md", [{ path: "brain/objections/we-already-have-a-crm.md", label: "We already have a CRM" }, { path: "brain/personas/revops-leader.md", label: "RevOps leader" }]);
  await link("brain/objections/security-review.md", [{ path: "brain/VALUE-PROP.md", label: "Proof points" }]);
  await brain.applyDirect(db, WS, { section: "messaging", title: "Proof points", body: "- Harborline cut CRM cleanup from a day a week to none.\n- Fernpoint's forecast calls went from an hour to ten minutes.", evidence: { sources: [{ title: "Harborline case study", url: "https://root.example/customers/harborline" }] } }, actor, { origin: "setup", note: "Added from research" });
  await brain.applyDirect(db, WS, { path: "brain/HOW-WE-SELL.md", replace: HOW_WE_SELL }, actor, { origin: "person", note: "Written" });
  await brain.writeFile(db, WS, { path: "brain/VOICE.md", text: VOICE }, actor, { note: "Rewritten as rules" });
  await brain.writeFile(db, WS, {
    path: BRAND_PATH,
    text: skillsMod.renderBrandTemplate({
      company: "Root",
      audience: "RevOps leaders and revenue engineers",
      positioning: "Open-source foundation for RevOps",
      avoidWords: ["synergy", "revolutionary", "game-changing", "AI-powered"],
      visualRules: ["Clean monochrome grid diagrams with Root green accents", "No generic stock art"],
      examples: ["Build vs Buy v4", "Root context graph guide"],
    }),
  }, actor, { note: "Added brand guardrails" });
  await brain.writeFile(db, WS, {
    path: skillsMod.BRAND_VERIFICATION_SKILL_PATH,
    text: skillsMod.brandVerificationSkillTemplate(),
  }, actor, { note: "Added default brand verification skill" });
  await brain.writeFile(db, WS, {
    path: "brain/skills/youtube-script.md",
    text: skillsMod.renderSkillFile({
      title: "YouTube script creation",
      owner: ME,
      scope: "youtube-scripts",
      version: "1.2",
      visibility: "workspace",
      inputs: ["topic brief", "viewer promise"],
      outputs: ["format-specific script", "asset CTA"],
      acceptance_criteria: ["Opens with one clear viewer promise", "Passes brand verification before recording"],
      body: "Draft GTM Breakdowns and explainer scripts grounded in real buyer language.",
    }),
  }, actor, { note: "Added YouTube script skill" });
  await brain.writeFile(db, WS, {
    path: "brain/skills/aeo-blog.md",
    text: skillsMod.renderSkillFile({
      title: "AEO blog creation",
      owner: PEER,
      scope: "aeo-articles",
      version: "1.1",
      visibility: "workspace",
      inputs: ["question cluster", "dated evidence"],
      outputs: ["evidence-backed article", "FAQ + next step"],
      acceptance_criteria: ["Answer-first structure", "Sourced numbers only", "Passes brand verification"],
      body: "Write structured, verifiable AEO articles optimised for AI citations.",
    }),
  }, peerActor, { note: "Added AEO blog skill" });
  await brain.writeFile(db, WS, {
    path: "brain/skills/feedback-synthesis.md",
    text: skillsMod.renderSkillFile({
      title: "Feedback synthesis",
      owner: null,
      scope: "feedback-patterns",
      version: "1.0",
      visibility: "workspace",
      inputs: ["call transcripts", "customer notes"],
      outputs: ["sourced patterns", "proposed actions"],
      acceptance_criteria: ["Every pattern cites at least 2 independent accounts"],
      body: "Synthesize recurring product feedback while preserving verbatim buyer quotes.",
    }),
  }, actor, { note: "Added feedback synthesis skill" });
  await brain.writeFile(db, WS, {
    path: "brain/motions/organic-youtube.md",
    text: skillsMod.renderMotionFile({
      title: "Organic YouTube",
      owner: ME,
      audience: "RevOps leads and GTM engineers",
      outcome: "Inbound GitHub installs and team trials",
      review_rhythm: "Weekly",
      stages: ["GTM Breakdown video", "Companion guide", "GitHub install", "Team workspace"],
      assets: ["Weekly YouTube episode", "Companion markdown guide"],
      calls_to_action: ["Star & clone on GitHub", "Download companion guide"],
      handoffs: ["High-intent teams -> Outbound / Inbound sales motion (Owner: Leo Brandt)"],
      tracking: ["UTM guide links", "GitHub referral signups"],
      success_measures: ["Retention > 45%", "Weekly qualified installs"],
      related_skills: ["brain/skills/youtube-script.md", "brain/skills/brand-verification.md"],
    }),
  }, actor, { note: "Added Organic YouTube motion" });
  await brain.writeFile(db, WS, {
    path: "brain/motions/inbound-aeo.md",
    text: skillsMod.renderMotionFile({
      title: "Inbound AEO & Search",
      owner: PEER,
      audience: "RevOps leaders evaluating context graphs",
      outcome: "AI answer citations and inbound demo requests",
      review_rhythm: "Bi-weekly",
      stages: ["AI citation / article", "Interactive guide", "Workspace signup"],
      assets: ["AEO pillar articles", "Comparison guides"],
      calls_to_action: ["Connect your agent via MCP", "Read the RevOps benchmark"],
      handoffs: ["Inbound team inquiries -> Sales qualification"],
      tracking: ["AI citation share", "Organic signups"],
      success_measures: ["Top-3 AI citation rate", "Article-to-signup conversion"],
      related_skills: ["brain/skills/aeo-blog.md", "brain/skills/brand-verification.md"],
    }),
  }, peerActor, { note: "Added Inbound AEO motion" });
  await link("brain/HOW-WE-SELL.md", [{ path: "brain/icp/mid-market-saas.md", label: "Mid-market SaaS" }, { path: "brain/objections/we-already-have-a-crm.md", label: "We already have a CRM" }]);
  await link("brain/MARKET.md", [{ path: "brain/competitors/tallyline.md", label: "Tallyline" }]);
  await link("brain/COMPANY.md", [{ path: "brain/VALUE-PROP.md", label: "Value prop" }, { path: "brain/VOICE.md", label: "Voice" }]);
  await brain.applyDirect(db, WS, { path: "brain/icp/mid-market-saas.md", title: "Mid-market SaaS", body: "Sales-led SaaS with 50 to 500 people and a RevOps owner.", links: [{ path: "brain/personas/revops-leader.md", label: "RevOps leader" }] }, actor, { origin: "setup", note: "Added from research" });
  await brain.applyDirect(db, WS, { path: "brain/icp/agent-first-startups.md", title: "Agent-first startups", body: "Seed to Series A teams where the founder sells and lives in Claude Code.", links: [{ path: "brain/personas/founder-or-gtm-engineer.md", label: "Founder or GTM engineer" }] }, actor, { origin: "setup", note: "Added from research" });
  await brain.applyDirect(db, WS, { section: "personas", title: "CRO", body: "Owns the number. Signs off on anything the RevOps leader brings in.", fields: { role: "Chief Revenue Officer", problems: ["No trust in the forecast"] }, links: [{ path: "brain/personas/revops-leader.md", label: "RevOps leader" }] }, actor, { origin: "setup", note: "Added from research" });
  await brain.applyDirect(db, WS, { section: "objections", title: "Not now, next quarter", body: "Timing pushback after a good first call.", fields: { response: "Start with one team for two weeks; nothing to migrate.", status: "hunch", raised: 2, trend: "new" } }, actor, { origin: "memory", note: "From calls" });
  await brain.applyDirect(db, WS, { section: "competitors", title: "Ledgerline", body: "# Ledgerline\n\nA forecasting tool. Shows up late in deals.", fields: { mentions: 1 } }, actor, { origin: "memory", note: "From calls" });
  for (const p of PROPOSALS) await brain.propose(db, WS, { ...p, item_id: null }, { kind: "system" }, { origin: p.origin, reason: p.reason }).catch(() => null);
  await brain.personalFile(db, WS, ME);
  // Spread the files over the recency rings (Today, This week, This month, This quarter).
  const AGE = { "brain/VOICE.md": 0.05, "brain/objections/security-review.md": 0.2, "brain/personas/revops-leader.md": 0.4, "brain/HOW-WE-SELL.md": 2,
    "brain/competitors/tallyline.md": 3, "brain/icp/mid-market-saas.md": 5, "brain/MARKET.md": 6, "brain/VALUE-PROP.md": 9, "brain/objections/not-now-next-quarter.md": 12,
    "brain/personas/cro.md": 16, "brain/icp/agent-first-startups.md": 20, "brain/COMPANY.md": 26, "brain/competitors/ledgerline.md": 40, "brain/icp/core.md": 45,
    "brain/personas/founder-or-gtm-engineer.md": 55, "brain/competitors/brightwater-crm.md": 70, "brain/objections/we-already-have-a-crm.md": 85 };
  if (MODE === "full") await fullBrain();
  // Add the second reviewer once initial demo files are seeded so preview enforces full mutual review.
  db.tables.workspace_members.push({ workspace_id: WS, user_id: PEER, role: "admin" });
  for (const r of db.tables.workspace_context_files) if (AGE[r.path] != null) r.updated_at = day(AGE[r.path]);
  await changelogHistory();
})();

/**
 * The Changelog (GET-1423): an accepted suggestion from calls, one from setup, an edit from the repo,
 * then every version spread back over the month (newest today), so the page groups by day.
 */
async function changelogHistory() {
  if (MODE === "small") return;
  const accept = async (input, origin, reason) => {
    const r = await brain.propose(db, WS, input, { kind: "system" }, { origin, reason }).catch(() => null);
    if (r?.proposal) {
      await brain.decideProposal(db, WS, r.proposal.id, "accept", peerActor, { writers: { icp: async () => null } }).catch(() => null);
      await brain.decideProposal(db, WS, r.proposal.id, "accept", actor, { writers: { icp: async () => null } }).catch(() => null);
    }
  };
  await accept({ section: "objections", title: "We already have a CRM", fields: { raised: 9, trend: "rising" }, links: [{ path: "brain/personas/cro.md", label: "CRO" }],
    evidence: { quotes: [q("Our CRO asked why we'd need this on top of HubSpot.", "Imogen Farrow, call, 17 Nov", "Meridian Analytics")], counts: { calls: 3, accounts: 2 } } }, "memory", "Raised on 3 more calls this week");
  await accept({ path: "brain/competitors/pipelane.md", section: "competitors", title: "Pipelane", body: "# Pipelane\n\nA pipeline tool for founders. Shows up on self-serve deals.",
    evidence: { sources: [{ title: "pipelane.example", url: "https://pipelane.example" }] } }, "setup", "Found in research");
  await brain.writeFile(db, WS, { path: "brain/HOW-WE-SELL.md", text: HOW_WE_SELL.replace("No list prices.", "No list prices, ever.") }, { kind: "repo", name: "Leo Brandt" }, { note: "From the repo: pricing line" });
  const vs = db.tables.workspace_context_file_versions ?? [];
  const sorted = [...vs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const AGES = [0.04, 0.09, 0.15, 0.22, 0.3, 1.05, 1.2, 1.4, 2.1, 3.2, 4.4, 6, 8, 11, 15, 19, 24, 29];
  sorted.reverse().forEach((v, i) => { v.created_at = day(AGES[Math.min(i, AGES.length - 1)] + (i >= AGES.length ? (i - AGES.length) * 0.01 : 0)); });
}
const viewer = { userId: ME };
const fileRow = (f) => { if (!f) return null; const { body, content, versions, ...rest } = f; return rest; };
const fileView = async (ref, v = viewer) => {
  // A new file that is only a suggestion opens on it, as the API does (GET-1425).
  const f = (await brain.getFile(db, WS, ref, v)) ?? (await brain.suggestedFile(db, WS, ref, v));
  if (!f) return null;
  return { ...f, proposals: (await brain.listProposals(db, WS, { path: f.path })).map(brain.proposalOut) };
};
const overview = async (req = null) => {
  await ready;
  const c = callerOf(req);
  const [{ files, folders }, proposals, recent, links] = await Promise.all([brain.listTree(db, WS, c.viewer), brain.listProposals(db, WS), brain.recentChanges(db, WS, c.viewer), brain.brainLinks(db, WS, c.viewer)]);
  return { files, folders, links, root: BRAIN_PATH, personal: (await brain.personalFile(db, WS, c.userId)).path, proposals: proposals.map(brain.proposalOut), proposed: proposals.length, recent, rights: c.rights };
};

export const brainRoutes = [
  ["GET", /^\/api\/brain\/setup$/, () => SETUP],
  ["POST", /^\/api\/brain\/setup$/, () => SETUP],
  ["POST", /^\/api\/brain\/learn$/, async (_m, _q, req) => ({ proposed: 0, merged: 0, skipped: 0, by: {}, ...(await overview(req)) })],
  ["GET", /^\/api\/brain$/, async (_m, _q, req) => overview(req)],
  ["GET", /^\/api\/brain\/changelog$/, async (_m, query, req) => {
    await ready;
    const c = callerOf(req);
    const files = (await brain.brainChangelog(db, WS, c.viewer, { limit: Number(query.get("limit")) || 100 })).map((x) => ({ kind: "file", ...x }));
    // Account updates beside the files (GET-1467), as the API merges them.
    const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
    const accounts = [
      { id: "account:p1", kind: "account", entity_id: "c-meridian", name: "Meridian Analytics", domain: "meridiananalytics.com", created_at: ago(1.2), edits: 3, created: false,
        points: [{ topic: "Security review", text: "Their infosec team wants the SOC 2 report before the pilot starts." }, { topic: "Pricing", text: "Asked for a per-team price, not per seat." }, { topic: "Timeline", text: "Wants to go live before their January kickoff." }] },
      { id: "account:p2", kind: "account", entity_id: "c-cobalt", name: "Cobalt Systems", domain: "cobaltsystems.io", created_at: ago(26), edits: 1, created: true,
        points: [{ topic: "Champion", text: "Marcus owns the RevOps budget and is pushing for a decision this quarter." }] },
    ];
    return { changes: [...files, ...accounts].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) };
  }],
  ["GET", /^\/api\/brain\/recent$/, async (_m, _q, req) => { await ready; return { recent: await brain.recentChanges(db, WS, callerOf(req).viewer) }; }],
  ["GET", /^\/api\/brain\/files$/, async (_m, query, req) => { await ready; return { files: (await brain.listFiles(db, WS, callerOf(req).viewer, { folder: query.get("folder") })).map(fileRow) }; }],
  ["GET", /^\/api\/brain\/file$/, async (_m, query, req) => { await ready; const c = callerOf(req); const f = await fileView(query.get("id") ?? query.get("path"), c.viewer); return f ? { file: f, rights: c.rights } : { __status: 404, error: "not_found" }; }],
  ["GET", /^\/api\/brain\/search$/, async (_m, query, req) => { await ready; return { results: (await brain.searchFiles(db, WS, query.get("q") ?? "", callerOf(req).viewer)).map(fileRow) }; }],
  ["PUT", /^\/api\/brain\/file$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const b = await readBody(req);
    const path = normPath(b.path);
    const existing = path ? await brain.getFile(db, WS, path, c.viewer, { versions: false }).catch(() => null) : null;
    const gate = await gov.requiresProposalForWrite(db, WS, { path, row: existing, nextText: b.text, actor: c.actor, origin: "person" });
    if (gate.required) {
      const r = await brain.propose(db, WS, { path, replace: b.text, title: b.title ?? null, reason: b.reason ?? "Edited shared Brain file" }, c.actor, { origin: "person", requireEvidence: false, match: false });
      return { __status: 202, proposal: brain.proposalOut(r.proposal ?? null), routed_to_proposal: true, reason: gate.reason, skipped: r.skipped ?? null };
    }
    const row = await brain.writeFile(db, WS, { path, text: b.text }, c.actor, { writers: { icp: async () => null }, note: "Edited" });
    return { file: await fileView(row.id, c.viewer) };
  }],
  ["DELETE", /^\/api\/brain\/file$/, async (_m, query, req) => {
    await ready;
    const c = callerOf(req);
    if (!c.rights.write) return { __status: 403, error: "admin_required" };
    try {
      const row = await brain.archiveFile(db, WS, String(query.get("path") ?? ""), c.actor, { writers: { icp: async () => null } });
      return { file: fileRow(brain.fileOf(row)) };
    } catch (err) {
      return { __status: err?.status || 400, error: err?.code || err?.message || "archive_failed" };
    }
  }],
  ["POST", /^\/api\/brain\/file\/restore$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    if (!c.rights.write) return { __status: 403, error: "admin_required" };
    const b = await readBody(req);
    try {
      const row = await brain.restoreFile(db, WS, String(b?.path ?? ""), c.actor, { writers: { icp: async () => null } });
      return { file: fileRow(brain.fileOf(row)) };
    } catch (err) {
      return { __status: err?.status || 400, error: err?.code || err?.message || "restore_failed" };
    }
  }],
  ["POST", /^\/api\/brain\/proposals\/([^/]+)\/(accept|dismiss)$/, async (m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const b = await readBody(req);
    try {
      const r = await brain.decideProposal(db, WS, m[1], m[2], c.actor, {
        writers: { icp: async () => null },
        edits: b?.edits ?? null,
        reason: b?.reason ?? null,
        expectedRevision: b?.expected_revision ?? null,
      });
      return {
        proposal: brain.proposalOut(r.proposal),
        file: r.file ? fileRow(r.file) : null,
        ...(r.pending_review ? {
          pending_review: true,
          revision_changed: !!r.revision_changed,
          approvals_count: r.approvals_count,
          approvals_required: r.approvals_required,
        } : {}),
      };
    } catch (err) {
      return { __status: err?.status || 400, error: err?.code || err?.message || "decision_failed" };
    }
  }],
  ["GET", /^\/api\/brain\/policy$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const [state, reviewers, openGov] = await Promise.all([
      gov.loadApprovalPolicyState(db, WS),
      gov.eligibleReviewers(db, WS),
      brain.listProposals(db, WS, { path: gov.GOVERNANCE_PATH, limit: 1 }).catch(() => []),
    ]);
    const pendingRaw = openGov[0] ?? null;
    const pending = pendingRaw ? {
      ...brain.proposalOut(pendingRaw),
      author_name: pendingRaw.created_by === PEER ? "Jordan Reyes" : "Avery Castellan",
      overdue: gov.isProposalOverdue(pendingRaw, state.policy),
    } : null;
    return {
      policy: state.policy,
      defaults: gov.DEFAULT_APPROVAL_POLICY,
      rules_meta: gov.APPROVAL_RULES_META,
      approval_modes: gov.APPROVAL_MODES,
      dispute_handlings: gov.DISPUTE_HANDLINGS,
      source_path: gov.GOVERNANCE_PATH,
      has_custom_file: state.hasFile,
      pending_proposal: pending,
      can_propose: c.rights.propose,
      can_decide: c.rights.decide,
      current_user_id: c.userId,
      reviewer_count: reviewers.length,
    };
  }],
  ["POST", /^\/api\/brain\/policy\/propose$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const b = await readBody(req);
    const patch = b?.policy && typeof b.policy === "object" ? b.policy : (b ?? {});
    const r = await brain.proposeApprovalPolicy(db, WS, patch, c.actor, { reason: b?.reason ?? "Updated approval policy in Settings" });
    const [state, reviewers, openGov] = await Promise.all([
      gov.loadApprovalPolicyState(db, WS),
      gov.eligibleReviewers(db, WS),
      brain.listProposals(db, WS, { path: gov.GOVERNANCE_PATH, limit: 1 }).catch(() => []),
    ]);
    const pendingRaw = openGov[0] ?? null;
    return {
      __status: 202,
      proposal: brain.proposalOut(r.proposal ?? null),
      skipped: r.skipped ?? null,
      policy: state.policy,
      defaults: gov.DEFAULT_APPROVAL_POLICY,
      rules_meta: gov.APPROVAL_RULES_META,
      approval_modes: gov.APPROVAL_MODES,
      dispute_handlings: gov.DISPUTE_HANDLINGS,
      source_path: gov.GOVERNANCE_PATH,
      has_custom_file: state.hasFile,
      pending_proposal: pendingRaw ? { ...brain.proposalOut(pendingRaw), author_name: pendingRaw.created_by === PEER ? "Jordan Reyes" : "Avery Castellan", overdue: false } : null,
      can_propose: c.rights.propose,
      can_decide: c.rights.decide,
      current_user_id: c.userId,
      reviewer_count: reviewers.length,
    };
  }],
  ["GET", /^\/api\/brain\/skills$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const skills = await skillsMod.listBrainSkills(db, WS, c.viewer);
    return {
      skills,
      members: [
        { user_id: ME, role: "owner", name: "Avery Castellan" },
        { user_id: PEER, role: "admin", name: "Jordan Reyes" },
      ],
      rights: c.rights,
      current_user_id: c.userId,
    };
  }],
  ["POST", /^\/api\/brain\/skills$/, async (_m, _q, req) => {
    await ready;
    const c = callerOf(req);
    const b = await readBody(req);
    const title = String(b?.title ?? "").trim();
    const skillSlug = slug(b?.slug || title) || "skill";
    const path = `brain/skills/${skillSlug}.md`;
    const visibility = b?.visibility === "personal" ? "personal" : "workspace";
    const text = skillsMod.renderSkillFile({
      title,
      owner: b?.owner ?? (visibility === "personal" ? c.userId : null),
      scope: b?.scope || skillSlug,
      version: b?.version || "1.0",
      visibility,
      inputs: b?.inputs ?? [],
      outputs: b?.outputs ?? [],
      acceptance_criteria: b?.acceptance_criteria ?? [],
      body: b?.body ?? "",
    });
    if (visibility === "personal") {
      const existing = db.tables.workspace_context_files.find((f) => f.workspace_id === WS && f.path === path);
      if (existing && (existing.visibility !== "boxes" || existing.created_by !== c.userId)) {
        return { __status: 409, error: "path_taken", detail: "A shared skill already exists at this path." };
      }
      const row = await brain.writeFile(db, WS, { path, text, title }, c.actor, { writers: { icp: async () => null }, note: "Created personal skill", visibility: "boxes" });
      return { __status: 201, skill: skillsMod.parseSkillFile(row), file: fileRow(brain.fileOf(row)) };
    }
    const r = await brain.propose(db, WS, { path, replace: text, title, reason: b?.reason || `New workspace skill: ${title}` }, c.actor, { origin: "person", requireEvidence: false, match: false });
    return { __status: 202, proposal: brain.proposalOut(r.proposal ?? null), skipped: r.skipped ?? null };
  }],
  ["POST", /^\/api\/brain\/brand-check$/, async (_m, _q, req) => {
    await ready;
    const b = await readBody(req);
    return skillsMod.runBrandVerification(db, WS, {
      draft: b?.draft ?? b?.text ?? "",
      assetType: b?.asset_type ?? b?.assetType ?? "general",
      audience: b?.audience ?? "",
    });
  }],
];
