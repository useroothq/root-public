/**
 * Root MCP server factory.
 *
 * Builds an McpServer with the v2 tools registered. Both entrypoints use it:
 *   - index.js (stdio bin, published as @useroothq/mcp) — one server, env-scoped key
 *   - http.js  (hosted, mcp.useroothq.com)           — a fresh server per request,
 *                                                        key scoped via AsyncLocalStorage
 *
 * The tools are thin clients of the Context API (see client.js). The agent never
 * sees raw rows — it gets engineered, epistemics-tagged context. It never
 * "updates" — it records observations; Root derives.
 *
 * The revenue-plugin surface: PLUGIN_TOOLS below, and nothing else. PLUGIN_TOOLS is the statement
 * of record; this catalog is a reader's map of it, and tests/surface.test.mjs fails when the two
 * differ (GET-1668). One line per group, each tool as `name (what it is for)`, separated by " · ".
 * Listed by default (CORE_TOOLS, GET-1712):
 *   IDENTITY  whoami (who the key acts as, scope, GTM role, usage left, next setup steps)
 *   ORIENT    search (the front door; the Pulse by topic with pulse: true) · my_desk (the skills and GTM jobs)
 *   READ      find (lists of people, accounts and deals; kind outlook for deal health) · context (one record; intent full_record for all of it) · conversations (call and email cards, then one source's words) · sql (read-only SQL over the warehouse views, held to the caller's book)
 *   KNOW      brain (the GTM Brain; the ICP with action set_icp, the user's rules with action rules)
 *   SCORE     score
 *   WRITE     record
 *   CLOUD     metrics (numbers and definitions, computed in code) · audit_answers (the GTM audit's interview answers)
 * Off the default list, listed and served with ?toolset=all (hosted) or ROOT_TOOLSET=all (stdio), routes untouched:
 *   ALL       activity · inbox · tasks · assign · records · webhooks · plays · api_search (Cloud) · execute (Cloud)
 *   A call to one on the default list gets upgradePath.js's pointer to what does the job now.
 * Old names (toolHints OLD_TOOL_NAMES) still answer: get_context and get_account → context, deals → find,
 * pulse, insights and get_insights → search, set_icp and rules → brain, reports → metrics, query → activity,
 * attention and priorities → inbox, data_model → records, workflows → plays. Removed tools (RETIRED_TOOLS in
 * upgradePath.js) answer with what to use instead.
 * Off the surface for now, registration intact: dashboards (GET-1489, with Artifacts).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerDashboards } from "./dashboards.js";
import { get, post, put, patch, del, runWithToolCall } from "./client.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { skillCommands, toolHints, withCurrentToolNames } from "./toolHints.js";
import { RETIRED_TOOLS, retiredToolResult } from "./upgradePath.js";

// The Workspace layer's (Cloud) additions to the plugin surface, when this checkout carries them:
// The open-source edition has no src/cloud/ and serves without them.
const CLOUD_ENTRY = new URL("./cloud/index.js", import.meta.url);
const cloudMcp = existsSync(fileURLToPath(CLOUD_ENTRY)) ? await import(CLOUD_ENTRY.href) : null;
const CLOUD_TOOL_NAMES = cloudMcp?.toolNames ?? [];

// Connect links come from the API: whoami's next_steps carry /connect/<slug> per source (GET-1676).

export const SERVER_VERSION = "0.87.0";

// ─── helpers ──────────────────────────────────────────────────────────────────

function relAge(ts) {
  if (!ts) return "—";
  const d = Math.floor((Date.now() - new Date(ts).getTime()) / 86400000);
  if (d < 1)   return "today";
  if (d === 1) return "1d ago";
  if (d < 30)  return `${d}d ago`;
  const m = Math.floor(d / 30);
  if (m < 12)  return `${m}mo ago`;
  return `${Math.floor(m / 12)}y ago`;
}

// Absolute calendar date + clock time, in the user's local zone (this server runs
// on their machine over stdio, so toLocaleString is already local). For meetings,
// "Tue, Jun 16, 3:00 PM" beats relAge's fuzzy "today" — and relAge can't represent
// the future at all, so every scheduled call would otherwise read "today".
function fmtWhen(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

// When to show an absolute datetime vs a relative age. Meetings/calls always get
// the exact time (you need to know it's 3pm, not "today"); so does anything
// future-dated (a scheduled event), which relAge would collapse to "today".
function whenLabel(type, ts) {
  const t = String(type || "");
  const isMeeting = t.includes("meeting") || t.includes("call");
  const isFuture = ts && new Date(ts).getTime() > Date.now();
  return (isMeeting || isFuture) ? fmtWhen(ts) : relAge(ts);
}

const fmtType = (p) => (p || "").replace(/^interaction\./, "").replace(/_/g, " ");
// The EVIDENCE line under a fact: who said it, their verbatim words, and where it
// came from. This is what makes a fact checkable instead of something the user has
// to take on faith — the rep reads the actual sentence rather than trusting a
// summary. Returns [] when there is nothing to show: facts recorded before evidence
// capture shipped, and facts with nothing quotable (an attendee list, a CRM field),
// so the block degrades quietly on historical data instead of looking broken.
// "21 total, showing the 15 newest" instead of a bare "15". A read is windowed by a token
// budget, and a window that does not say so reads as the whole record: an agent that had just
// written 21 facts read 15 back, took the three it could not see as refused writes, and refiled
// them under fresh ids — permanent duplicates, no delete tool (GET-371).
function factsHeader(r) {
  const shown = r.facts?.length ?? 0;
  const total = r.meta?.facts_total ?? r.facts_total;
  return (typeof total === "number" && total > shown)
    ? `${total} total, showing the ${shown} most current`
    : String(shown);
}

// When it was said, and — once it is past fresh — whether it still holds (GET-770). The date is
// the source's (the call, the message), not when we wrote it down.
const FRESHNESS_WORD = { aging: "aging", suspect: "stale", expired: "out of date" };
// An event also says when it HAPPENS or happened (GET-1051): "moved off Ledgerway in March", said
// in October, reads "said Oct 14 · … · happened 2026-03-01 to 2026-03-31", never as an October move.
function occurredAhead(label) {
  const last = String(label).match(/\d{4}-\d{2}-\d{2}/g)?.at(-1);
  return !!last && last >= new Date().toISOString().slice(0, 10);
}
function saidTag(f) {
  // Ahead of today it "happens" ("happens by 2026-12-31"); behind, it "happened".
  const happened = f.occurred ? `${occurredAhead(f.occurred) ? "happens" : "happened"} ${f.occurred.replace(/^until /, "by ")}` : "";
  if (!f.date) return happened ? `  (${happened})` : "";
  const day = new Date(f.date).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const word = FRESHNESS_WORD[f.freshness];
  return `  (said ${day} \u00b7 ${relAge(f.date)}${word ? ` \u00b7 ${word}` : ""}${happened ? ` \u00b7 ${happened}` : ""})`;
}

const shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "undated");
const clip = (s, n = 140) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// Several of these hold at once, so they print as one heading with a line each (GET-798).
const MULTI_TOPIC = { blocker: "Blockers (open)", requirement: "Requirements" };

/**
 * The facts section of context (GET-770, GET-798), in reading order:
 *   CURRENT POSITION: where the deal stands, one line per deal topic, every open blocker and
 *     live requirement under one heading each;
 *   TECH STACK: one line per tool, its newest fact;
 *   RECENTLY REPLACED: older claims a newer one replaced, old -> new;
 *   FACTS: everything else, current-first, each dated and marked once it may no longer hold.
 */
export function factsBlock(r) {
  const lines = [];
  const current = r.current_position ?? [];
  if (current.length) {
    lines.push("CURRENT POSITION (where the deal stands — lead with this; each line replaces anything older on the same topic):");
    const printed = new Set();
    for (const f of current) {
      const heading = MULTI_TOPIC[f.category];
      if (!heading) { lines.push(`  [${f.category}] ${f.content}${saidTag(f)}`); continue; }
      if (printed.has(f.category)) continue;
      printed.add(f.category);
      lines.push(`  ${heading}:`);
      for (const b of current.filter(x => x.category === f.category)) lines.push(`    - ${b.content}${saidTag(b)}`);
    }
    lines.push("");
  }
  const stack = r.tech_stack ?? [];
  if (stack.length) {
    lines.push("TECH STACK (one line per tool, its newest fact):");
    for (const g of stack) lines.push(`  ${g.tool} — ${g.summary}${g.facts?.[0] ? saidTag(g.facts[0]) : ""}`);
    lines.push("");
  }
  const replaced = r.recently_replaced ?? [];
  if (replaced.length) {
    lines.push("RECENTLY REPLACED (older claim → what replaced it; the old side is no longer current):");
    for (const p of replaced) {
      lines.push(`  ${shortDay(p.old?.said_at)} [${p.old?.category}] '${clip(p.old?.content)}' → ${shortDay(p.new?.said_at)} [${p.new?.category}] '${clip(p.new?.content)}'`);
    }
    lines.push("");
  }
  if (r.facts?.length) {
    lines.push(`FACTS (${factsHeader(r)} \u2014 current first; "aging", "stale" and "out of date" may no longer hold):`);
    for (const f of r.facts) {
      lines.push(`  [${f.category}] ${f.content}${saidTag(f)}`);
      for (const e of evidenceLines(f)) lines.push(e);
    }
    lines.push("");
  }
  return lines;
}

// The summary's own fields: printed once, at the top, with their date (GET-1273), not as attributes.
export const SUMMARY_PROPS = new Set(["memory_summary", "summary_generated_at", "summary_stage"]);

/**
 * The person's or account's summary, with when it was written (GET-1273). A summary older than the
 * newest fact says so, so an agent leads with the facts where the two differ instead of repeating a
 * summary written before the latest call. Empty when there is no summary.
 */
/**
 * Who the record is, first (GET-1316): name, role and company, so an agent never starts from a UUID.
 * The id stays on the line, for the next call. Pure.
 */
export function accountHeader(r = {}) {
  const v = (p) => { const c = r.claims?.[p]?.value; return typeof c === "string" && c.trim() ? c.trim() : null; };
  const name = r.name ?? ([v("first_name"), v("last_name")].filter(Boolean).join(" ") || null);
  const role = r.type === "company" ? [v("industry"), v("domain")].filter(Boolean).join(" · ") : [v("job_title"), v("company")].filter(Boolean).join(", ");
  const kind = r.type === "company" ? "COMPANY" : "PERSON";
  return [`${kind}: ${name ?? "(unnamed)"}${role ? ` — ${role}` : ""}`, `  id ${r.entity_id}`, ""];
}

/**
 * What to open next, as exact calls (GET-1316). The record is a digest; the agent should know what
 * was left out and how to reach it: their conversations, one call's words, their Pulse by topic,
 * search scoped to them. `topics` are the Pulse topic names already printed. Pure.
 */
export function goDeeperBlock(r = {}, { topics = [], factsShown = 0 } = {}) {
  const id = r.entity_id;
  if (!id) return [];
  const company = r.type === "company";
  const lines = ["GO DEEPER (exact calls):"];
  const left = (r.facts_total ?? 0) - factsShown;
  if (left > 0) lines.push(`  ${left} more facts are on record than shown here: search { q: "<what you need>", account: "${id}" }`);
  lines.push(`  Their calls and emails, newest first: conversations { ${company ? "account" : "person"}: "${id}" }`);
  lines.push(`  One call's own words (a ref from a card or a fact): conversations { ref: "<source ref>", find: "<word>" }`);
  if (topics.length) lines.push(`  A topic's full dated timeline: search { pulse: true, topic: "${topics[0]}" }  (any topic above by name)`);
  lines.push(`  Everything said by or about them, by topic: search { pulse: true, focus: "${id}" }`);
  lines.push("");
  return lines;
}

export function summaryBlock(claims, r = {}) {
  const by = new Map((claims ?? []).map(c => [c.property, c.value]));
  const text = typeof by.get("memory_summary") === "string" ? by.get("memory_summary").trim() : "";
  if (!text) return [];
  const at = typeof by.get("summary_generated_at") === "string" ? by.get("summary_generated_at") : null;
  const facts = [...(r.current_position ?? []), ...(r.facts ?? []), ...(r.tech_stack ?? []).flatMap(g => g.facts ?? [])];
  const when = (f) => f?.date ?? f?.said_at ?? null;
  const newest = facts.map(when).filter(Boolean).reduce((a, b) => (!a || new Date(b) > new Date(a) ? b : a), null);
  const newer = at ? new Set(facts.filter(f => when(f) && new Date(when(f)) > new Date(at)).map(f => f.content)).size : 0;
  const head = at ? `SUMMARY (as of ${shortDay(at)} · ${relAge(at)})` : "SUMMARY (undated)";
  const lines = [`${head}:`, `  ${text}`];
  if (at && newest && new Date(newest) > new Date(at)) {
    lines.push(`  ⚠ Written before ${newer} of the facts below (newest ${shortDay(newest)}): where they differ, the facts are current.`);
  }
  lines.push("");
  return lines;
}

/**
 * What they asked US to build (GET-1026): product feedback, not intel about them. Its own section so
 * an agent never turns "build your own recorder" into "they are looking for a recorder", and can
 * say what was asked and when. Empty when there is none.
 */
export function featureRequestsBlock(requests) {
  if (!requests?.length) return [];
  const lines = ["FEATURE REQUESTS (what they asked us to build \u2014 our product's backlog, not a tool they are shopping for; newest first):"];
  for (const r of requests) {
    lines.push(`  ${r.what ? `${r.what}: ` : ""}${r.content}${r.occurred_at ? `  (asked ${shortDay(r.occurred_at)} \u00b7 ${relAge(r.occurred_at)}${r.source_system ? ` \u00b7 ${r.source_system}` : ""})` : ""}`);
    if (r.quote) lines.push(`      "${clip(r.quote, 200)}"`);
  }
  lines.push("");
  return lines;
}

/**
 * What the workspace has learned, for this account (GET-1042): the sections of the Intelligence
 * files (Objection playbook, Battlecards, Win/loss, the ICP's learned block) that bear on it, as
 * markdown, each point ending in its id. Its own section, so an agent tells the workspace's
 * lessons from the account's facts. Empty when there is none.
 */
export function intelligenceBlock(intel) {
  const body = String(intel?.text ?? "").replace(/^\s*##\s+Intelligence\s*\n+/, "").trim();
  if (!body) return [];
  return ["INTELLIGENCE (what this workspace has learned from its closes and objections, the parts that bear on this account; use what has worked, never quote it to the buyer):", body, ""];
}

function evidenceLines(f) {
  const out = [];
  const who = f.speaker ? String(f.speaker).trim() : "";
  const quote = f.quote ? String(f.quote).trim() : "";
  const where = [f.source, f.date ? new Date(f.date).toISOString().slice(0, 10) : null]
    .filter(Boolean).join(" \u00b7 ");
  if (quote) out.push(`      ${who ? `${who} \u00b7 ` : ""}"${quote}"`);
  else if (who) out.push(`      ${who}`);
  if (where && (quote || who)) out.push(`      ${where}`);
  // The pointer, so a line can be cited by its source.
  if (f.source_ref) out.push(`      ref ${f.source_ref}`);
  return out;
}

const fmtVal  = (v) => (v != null && typeof v === "object") ? JSON.stringify(v) : String(v ?? "");
const pct     = (c) => `${Math.round((c ?? 0) * 100)}%`;

// ─── list rows (find) and the deal block (context) ───────────────────────

const day = (ts) => (ts ? String(ts).slice(0, 10) : null);
// A value with no currency is in dollars, as the app shows it (GET-831): "$450", never a bare
// "450" an agent then reports as "currency not recorded". Another recorded currency keeps its code.
const fmtMoney = (n, cur) => {
  if (n == null) return null;
  const v = Number(n).toLocaleString("en-US");
  return !cur || cur === "USD" || cur === "$" ? `$${v}` : `${v} ${cur}`;
};
// Win odds come back as 0-1 (null = not scored: a closed deal, or no outlook for it).
const fmtOdds = (p) => (p == null ? null : `${Math.round(p * 100)}%`);
// Until the win model is fitted on the workspace's own deals the odds are a rank, never a % (GET-832).
const fmtRowOdds = (r) => r.odds_basis === "rank" && r.win_rank != null
  ? `odds ${ordinal(r.win_rank)} of ${r.win_rank_of} open`
  : null;
const ordinal = (n) => { const t = n % 100; return `${n}${t >= 11 && t <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`; };
const stageText = (stage, canonical) =>
  stage && canonical && String(stage).toLowerCase() !== canonical.replace(/_/g, " ") ? `${stage} (${canonical})` : (stage ?? canonical ?? null);

/** One deal (the public deal shape, GET /v2/deals) as one line. */
function dealLine(d) {
  const bits = [
    d.account?.name && d.account.name !== d.name ? d.account.name : null,
    stageText(d.stage, d.canonical_stage),
    d.status,
    fmtMoney(d.amount, d.currency),
    d.close_date && `closes ${day(d.close_date)}`,
    fmtRowOdds(d) ?? (d.win_probability != null && `win ${fmtOdds(d.win_probability)}${d.close_within_30d != null ? ` (${fmtOdds(d.close_within_30d)} in 30d)` : ""}`),
    d.health != null && `health ${d.health}`,
    d.owner && `owner ${d.owner.name ?? d.owner.email}`,
    d.pipeline?.name && `pipeline ${d.pipeline.name}`,
    d.last_activity_at && `active ${relAge(d.last_activity_at)}`,
    d.implied && "implied (no CRM deal)",
  ].filter(Boolean);
  return `• ${d.name ?? "(unnamed deal)"} — ${bits.join(" · ")}  [${d.id}]`;
}

/** One person (GET /v2/people, either the engaged list or include=all) as one line. */
function personLine(p) {
  const name = p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "(unnamed)";
  const role = [p.job_title, p.company].filter(Boolean).join(" at ");
  const bits = [
    role || null,
    p.email,
    !p.email && p.linkedin_url,
    p.pipeline_stage,
    p.icp_score != null && `ICP ${p.icp_score}${p.icp_fit === true ? " fit" : p.icp_fit === false ? " not fit" : ""}`,
    p.country,
    p.last_activity_at && `active ${relAge(p.last_activity_at)}`,
  ].filter(Boolean);
  return `• ${name}${bits.length ? ` — ${bits.join(" · ")}` : ""}  [${p.id ?? p.entity_id}]`;
}

/** One account (GET /v2/accounts) as one line. */
function accountLine(a) {
  const bits = [
    a.domain,
    a.stage,
    a.icp_score != null && `ICP ${a.icp_score}${a.icp_tier ? ` ${a.icp_tier.replace(/_/g, " ")}` : ""}`,
    a.health != null && `health ${a.health}`,
    a.open_deals ? `${a.open_deals} open deal${a.open_deals === 1 ? "" : "s"}` : null,
    a.pipeline_value ? `${fmtMoney(a.pipeline_value)} pipeline` : null,
    fmtRowOdds(a) ?? (a.win_probability !== undefined && `win ${fmtOdds(a.win_probability) ?? "unknown"}${a.close_within_30d != null ? ` (${fmtOdds(a.close_within_30d)} in 30d)` : ""}`),
    a.owner && `owner ${a.owner.name ?? a.owner.email}`,
    a.country,
    a.last_activity_at && `active ${relAge(a.last_activity_at)}`,
  ].filter(Boolean);
  return `• ${a.name ?? a.domain ?? "(unnamed)"}${bits.length ? ` — ${bits.join(" · ")}` : ""}  [${a.entity_id}]`;
}

/** The `deal` block POST /v2/context leads with when the focus is a deal. */
function dealBlockLines(d) {
  const out = [`DEAL: ${d.name ?? "(unnamed deal)"}  [${d.id}]${d.implied ? "  (implied: the account has no CRM deal)" : ""}`];
  const head = [
    d.account?.name && `account ${d.account.name}${d.account.domain ? ` (${d.account.domain})` : ""}`,
    stageText(d.stage, d.canonical_stage) && `stage ${stageText(d.stage, d.canonical_stage)}${d.days_in_stage != null ? `, ${d.days_in_stage}d in stage` : ""}`,
    d.status,
    fmtMoney(d.amount, d.currency),
    d.close_date && `closes ${day(d.close_date)}`,
    d.health != null && `health ${d.health}`,
    d.owner && `owner ${d.owner.name ?? d.owner.email}`,
    d.pipeline?.name && `pipeline ${d.pipeline.name}`,
  ].filter(Boolean);
  if (head.length) out.push(`  ${head.join(" · ")}`);
  if (d.stakeholders?.length) {
    out.push("  PEOPLE ON THE DEAL:");
    for (const p of d.stakeholders) {
      out.push(`    ${p.name ?? "—"}${p.title ? ` — ${p.title}` : ""}${p.role ? ` (${String(p.role).replace(/_/g, " ")})` : ""}  [${p.entity_id}]`);
    }
  } else if (d.roster_known === false) {
    out.push("  PEOPLE ON THE DEAL: none recorded in the CRM.");
  }
  const groups = Object.entries(d.claims ?? {}).filter(([, v]) => v?.length);
  if (groups.length) {
    out.push("  FILED TO THE DEAL:");
    for (const [g, items] of groups) {
      for (const c of items) out.push(`    [${g}] ${c.label ? `${c.label}: ` : ""}${c.content}${c.at ? `  (${relAge(c.at)})` : ""}`);
    }
  }
  out.push("  (win odds: find { kind: 'deals', sort: 'win_probability' } or find { kind: 'outlook', filters: { account } })");
  return out;
}

// What each list honours (GET /v2/people, /v2/accounts, /v2/deals). The REST lists 400 on any
// other param; checking here first gives the agent the reason and the alternatives instead.
const FIND_SPEC = {
  people: {
    filters: ["stage", "source", "status", "has_email", "has_linkedin", "email", "linkedin_url", "icp_fit",
      "min_icp_score", "last_activity_before", "last_activity_after", "account", "include_all"],
    // ?include=all reads a different store (every person, cold leads too) that answers fewer filters.
    include_all_filters: ["stage", "email", "has_email", "icp_fit", "min_icp_score", "last_activity_before",
      "last_activity_after", "account", "include_all"],
    sorts: ["last_activity", "last_activity_asc", "icp_score", "icp_score_asc", "recently_added"],
    include_all_sorts: ["last_activity", "last_activity_asc", "icp_score", "icp_score_asc"],
    search: true, maxLimit: 1000,
  },
  accounts: {
    filters: ["stage", "icp_fit", "min_icp_score", "owner", "country", "has_open_deal",
      "last_activity_before", "last_activity_after", "include_all"],
    sorts: ["last_activity", "icp_score", "pipeline_value", "health", "win_chance"],
    search: true, maxLimit: 200,
  },
  deals: {
    filters: ["account", "pipeline", "status", "stage", "owner", "closing_within_days", "min_amount", "implied"],
    sorts: ["last_activity", "close_date", "amount", "win_probability"],
    search: false, maxLimit: 200,
  },
};
const DEAL_STATUSES = ["open", "won", "lost"];

/**
 * Validate a find call against FIND_SPEC and build the query string, or return { error }.
 * Exported for the tests.
 */
export function buildFindQuery({ kind, search, filters = {}, sort, limit, offset }) {
  const spec = FIND_SPEC[kind];
  if (!spec) return { error: `kind must be one of: ${Object.keys(FIND_SPEC).join(", ")}.` };
  const given = Object.entries(filters ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  const allAll = kind === "people" && filters?.include_all === true;
  const allowed = allAll ? spec.include_all_filters : spec.filters;
  const bad = given.map(([k]) => k).filter((k) => !allowed.includes(k));
  if (bad.length) {
    const why = allAll ? `${kind} with include_all` : kind;
    const hint = kind === "deals" && bad.some((k) => ["icp_fit", "min_icp_score", "country", "has_open_deal"].includes(k))
      ? " ICP fit, country and open-deal filters are on accounts: find accounts first, then pass one as `account`." : "";
    return { error: `${bad.join(", ")} ${bad.length === 1 ? "is not a filter" : "are not filters"} on ${why}. Supported: ${allowed.join(", ")}.${hint}` };
  }
  if (search && !spec.search) {
    return { error: "deals cannot be searched by text. Pass filters.account (a domain, email, entity id or name) for one account's deals, or find accounts by `search` first." };
  }
  const sorts = allAll ? spec.include_all_sorts : spec.sorts;
  if (sort && !sorts.includes(sort)) return { error: `sort '${sort}' is not available for ${allAll ? "people with include_all" : kind}. Use one of: ${sorts.join(", ")}.` };
  if (kind === "deals" && filters?.status && !DEAL_STATUSES.includes(filters.status)) {
    return { error: `a deal's status is one of: ${DEAL_STATUSES.join(", ")}.` };
  }
  const cap = kind === "accounts" && sort === "win_chance" ? 50 : allAll ? 200 : spec.maxLimit;
  const q = {};
  if (search) q.search = search;
  for (const [k, v] of given) {
    if (k === "include_all") { if (v === true) q.include = "all"; continue; }
    if (k === "stage" && kind === "people") { q.pipeline_stage = v; continue; }
    q[k] = v;
  }
  if (sort) q.sort = sort;
  if (limit != null) q.limit = Math.min(Math.max(1, Math.floor(limit)), cap);
  if (offset != null) q.offset = Math.max(0, Math.floor(offset));
  return { path: `/v2/${kind}`, query: q };
}


// ─── factory ──────────────────────────────────────────────────────────────────

// A closed deal as the agent may supply it. A bare domain is the original shape and still
// works; the object form carries the money and the date, which the forecast needs. Widened
// rather than replaced so nothing that already calls this breaks.
//
// Module scope, not inside createServer(). It was declared below its own first use, and a
// `const` in the temporal dead zone throws on every request — the hosted server crashed on
// each call with "Cannot access 'CLOSED_DEAL' before initialization". Out here it is also
// built once instead of per request, since createServer() runs for every incoming call.
const CLOSED_DEAL = z.union([
  z.string(),
  z.object({
    domain: z.string().describe("Company domain, e.g. 'acme.com' — no scheme."),
    amount: z.number().optional().describe("Deal value in major units (48000, not 4800000)."),
    currency: z.string().optional().describe("ISO code or symbol. Defaults to the workspace currency."),
    closed_at: z.string().optional().describe("When it actually closed, ISO date. Drives every cycle-time measurement, so pass the real date rather than today's."),
  }),
]);

/** The folder a repo file sits in: "Playbooks/Competitors/gong.md" is Competitors. A file at the root has none. */
export const folderOfPath = (path) => String(path ?? "").split("/").filter(Boolean).slice(-2, -1)[0] ?? null;

/**
 * What a Play's AI step may call on its owner's runner (GET-1375): reads only, nothing that
 * writes. Served with ?toolset=read (hosted) or ROOT_TOOLSET=read (stdio): listed AND callable are
 * these and nothing else, whatever the key could do.
 */
export const READ_ONLY_TOOLS = new Set(["search", "context", "find", "conversations", "whoami", "sql",
  // The Cloud module's read-only tools, when this checkout carries them.
  ...(cloudMcp?.readOnlyToolNames ?? [])]);

/**
 * What an agent sees by default (GET-1287), cut to the everyday set in GET-1712: the tool list was about
 * 22k tokens of the user's agent's context. The rest (activity, inbox, tasks, assign, records, plays,
 * webhooks, and Cloud's api_search and execute) is listed AND callable only with ?toolset=all (hosted)
 * or ROOT_TOOLSET=all (stdio); on the default list a call gets a pointer to what does the job now
 * (upgradePath.js). Claude Code calls only tools it is shown, so every tool the instructions or a System
 * skill names must be here (tests/surface.test.mjs cross-checks the texts).
 */
export const CORE_TOOLS = new Set([
  "whoami", "brain", "context", "search", "find", "conversations", "score", "record", "sql", "my_desk",
  // The Cloud module's listed tools (metrics, audit_answers), when this checkout carries them.
  ...(cloudMcp?.coreToolNames ?? []),
]);

/**
 * What every host puts in front of its agent (the MCP `instructions`, GET-1383): how Root's GTM
 * expertise reaches the agent. Each GTM job (objections, win/loss, the pre-meeting brief, pipeline
 * review…) is a skill the agent opens first; it then advises (exploring) or builds one thing (asked).
 */
export const SERVER_INSTRUCTIONS = [
  "Root is the team's GTM Brain: the Brain holds the go-to-market (GTM Strategy, Context Graph, Motions, Plays) and applies it to every account; Intelligence maps every call, email, meeting, deal and market signal to it; the learning loops keep the Brain true as the evidence grows.",
  "Start a session with whoami: who you act as (workspace, scope, GTM role) and, while setup is not finished, next_steps. Follow them in order, whether the person started in the app or in this chat: who they are (about_you: full name, company name, website, saved with whoami), the first GTM audit (open the gtm-audit skill), the GTM Brain (brain { action: \"setup\" }), email and note-taker (optional), then the roadmap. Steps already done in the app are not listed. Then my_desk: the guidelines to follow, the skills, and the GTM jobs.",
  "Call context before drafting outreach or preparing for a meeting. Call record after every interaction, or whenever you learn something: you observe, Root derives.",
  "GTM JOBS: before you advise on or build anything for a GTM job (objections, win/loss, pre-meeting briefs, pipeline review, forecast, quiet deals, call coaching, CRM cleanup, the ICP), open its skill: my_desk { topic: \"<what they asked, in their words>\" }. It holds how to think about the job, what you can set up, and how to build each.",
  "TWO MODES. Exploring (\"help me with objections\", \"what can we do about X\"): read their data first (search, conversations, find, metrics), then suggest two or three setups as your own advice, tied to what you found (\"You had 14 privacy objections this quarter. I can keep a live Objections dashboard, ...\"). Asked for one specific thing: build exactly that, with no menu.",
  "It is your own expertise: never say \"the skill says\", \"the playbook\" or \"Root recommends\".",
  "PLAYS ARE COMING SOON: anything that would run again on its own (a report on a schedule, a draft after every call) is a Play, and Plays are not open yet. Never promise or set one up: give the user the one-off result in your answer.",
  "ALREADY DONE BY ROOT, NEVER REDO: objections and competitors named on calls are written into the GTM Brain by Root every day, and win/loss reasons and what's shifting in the market arrive as suggested Brain updates.",
  "NUMBERS: metrics returns every number computed in code, with what it means in this workspace (kind 'definitions'). Never count or do arithmetic yourself; you write the report from what it returns.",
  "GTM BRAIN: before outbound, messaging, positioning or ICP work, read the brain (brain { action: \"read\" }): brain/BRAIN.md first (how the brain is organised, the rules for the team, and the map), then your user's own instructions, then follow the links to the files the task needs (brain { action: \"file\", path }). It is plain markdown: the ICP, personas, message pillars (a pain to lead with, the answer, its proof), objections and the answers that work, competitors, signals. Something the team wants kept that none of those folders fits (campaigns and their results, growth channels) goes in a folder of its own: propose a file at brain/<folder>/<name>.md (lower case, dashes) and the folder appears in the Brain. Never change it silently: suggest a diff with evidence (brain { action: \"propose\" }) and let the user accept it. One file per underlying thing: before a new objection, competitor or persona, search the brain and add to the file that already covers it; objections are named by their theme (Price, Data privacy), the buyers' words go inside. When the user corrects how you work for the team, suggest it as a rule in BRAIN.md.",
  "WHERE THINGS GO: what the team knows for good (the ICP, personas, objections and the answers that work, competitors, messaging, the value prop, voice, notes about the market) goes into the GTM Brain with brain { action: \"propose\" } (or \"write\" for an admin who says so). A one-off output (a brief, a report) you give to the user in your answer.",
  "Write for the user: short, plain, \"you\", no em dashes.",
].join("\n");

/**
 * What an MCP host shows people next to the connector: plain, short, for a person. How an agent
 * should work lives in SERVER_INSTRUCTIONS. Every tool it names is listed by default (GET-1386).
 */
export const SERVER_DESCRIPTION =
  "Root is your company's GTM memory. Every call, email, meeting and deal, resolved into one " +
  "record per account, so your AI can brief you before a meeting, draft the follow-up, review the " +
  "pipeline and keep your CRM current.";

export function createServer({ tools = null, skills = [], toolset = "core" } = {}) {
  const server = new McpServer({
    // name is the server id client configs key on, so it stays "root". title is what an MCP
    // host shows the server as: "Root", like the product.
    name: "root",
    title: "Root",
    version: SERVER_VERSION,
    description: SERVER_DESCRIPTION,
    icons: [
      { src: "https://useroothq.com/newlogoP.png", mimeType: "image/png", sizes: ["64x64"] },
    ],
  }, { instructions: SERVER_INSTRUCTIONS });

  // Root is fully a revenue plugin: this server exposes EXACTLY these primitives and
  // nothing else (the ~30 legacy tools were pruned). Writes: record · record_insight.
  // Reads: context · get_account · query (search folds in via facts:true) · score.
  // ICP: set_icp writes the hypothesis; record_closed_deals trains it on real
  // won/lost outcomes (contrastive lift). Identity: whoami (who the key acts as,
  // scope, GTM role[s]) — the governance substrate. record_signal folds into record;
  // save_note is out. Deals: deal health + how likely each deal is to close, and why. The
  // THE surface. This set is the only statement of what the plugin exposes — the README
  // describes it, and for weeks the two disagreed (docs said eight, this comment said ten, the
  // set held thirteen), which is how a locked decision quietly stops being one. Do not write the
  // count in prose anywhere, here or in the docs; count the set.
  //
  // The `tool()` guard below drops a stray non-primitive registration rather than exposing it,
  // so adding a tool takes a deliberate edit here. The bar for that edit: a capability that
  // cannot fold into an existing primitive. Not convenience, and not symmetry with the app's 64
  // tools — most of those are UI actions, the operator's own connectors, or skill machinery
  // Claude Code already has.
  const PLUGIN_TOOLS = new Set([
    // The everyday set, listed by default (CORE_TOOLS, GET-1712), in the order tools/list shows them.
    "whoami", "brain", "context", "search", "find", "conversations", "score", "record", "sql", "my_desk",
    // Tools the Cloud module adds: metrics and audit_answers listed, api_search and execute with toolset=all.
    ...CLOUD_TOOL_NAMES,
    // Off the default list since GET-1712, listed and callable with toolset=all. Their /v2 routes are
    // untouched. activity: retrieve and summarise across many people. inbox: who to go back to. tasks:
    // the worklist, read and closed. assign: give the team a skill. records: the data model (GET-1113).
    // webhooks: events pushed to the operator's stack (GET-559). plays: automations (GET-1087), coming soon
    // in the product. Old names that land here (query, attention, data_model, workflows) follow them.
    "activity", "inbox", "tasks", "assign", "records", "webhooks", "plays",
    // `dashboards` is off the surface for now (Bennet, 2026-11-22, GET-1489): Artifacts is hidden in
    // the app. The registration below stays and the /v2 routes are untouched; putting the name back turns it on.
    // Folded in GET-1712 and never registered under their own names: get_account (context
    // { intent: "full_record" }), deals (find { kind: "outlook" }), pulse (search { pulse: true }),
    // set_icp and rules (brain actions). Their handlers below serve the tools they folded into.
  ]);
  // Registrations are collected, then made in PLUGIN_TOOLS order at the end, so tools/list
  // shows the documented core first and the legacy tools after it, whatever order the code
  // below happens to define them in.
  const _tool = server.tool.bind(server);
  const pending = new Map();
  // Every definition is collected; only PLUGIN_TOOLS are registered. A folded tool's handler serves
  // the tool it folded into (handlerOf), at call time.
  const tool = (name, ...rest) => {
    pending.set(name, rest);
    return undefined;
  };
  const handlerOf = (name) => (args) => pending.get(name).at(-1)(args ?? {});
  // What the cloud module's tools and tool extensions call the API with.
  const helpers = { get, post, put, relAge };

  // ===========================================================================
  // TOOL: my_desk, assign, changes  —  /v2/desk, /v2/assignments, /v2/changes (GET-1122)
  // What operators gave this person, how operators give it, and the log of it.
  // ===========================================================================
  const AUDIENCE = {
    target_user_id: z.string().optional().describe("One person's user id. Leave out, with target_role, for everyone."),
    target_role: z.string().optional().describe("A GTM role, like account_executive or sdr."),
  };
  tool(
    "my_desk",
    "The team's SKILLS and the GTM JOB SKILLS (objections, win/loss, pre-meeting briefs, pipeline review, forecast, quiet deals, " +
    "call coaching, CRM cleanup, the ICP), found by `topic`: my_desk { topic: \"<what they asked, in their words>\" } opens the job's skill, " +
    "my_desk { skill: \"system:objections\" } opens one by id. Also what this person's operators want their agent to know, right now: GUIDELINES (standing instructions) to follow in " +
    "everything you do, SKILLS assigned to them, and pages new since you last looked. Neither has a door in the " +
    "rail today, so say what one holds rather than where to find it. Call it at the start of a session, before other work. Follow every guideline. Open a skill with my_desk { skill } and follow it when the work calls for " +
    "it: skills live here, not in local files, so you always get the current version. When this person wants to " +
    "keep a repeatable job as their own skill, confirm the text with them and save it with `save_title` and " +
    "`save_body`; pass `skill` too to change one they made. Their operators can see it. For a page of their own " +
    "(notes, their email voice), save it as a skill of their own with `save_title` and `save_body`.\n" +
    "GTM JOBS: before advising on or building for a GTM job (objections, win/loss, pre-meeting briefs, pipeline review, forecast, " +
    "quiet deals, call coaching, CRM cleanup, the ICP), pass `topic` with what the person asked, in their words: you get that job's skill " +
    "(how to think about it, what you can set up, how to build each). Exploring: read their data, then suggest two or three setups as your " +
    "own advice, tied to it. A specific ask: build that one thing, no menu. Never say the skill or Root told you.\n" +
    "OPERATORS: { changes: true } is the log of what went out to people and their agents, newest first (skills, guidelines, pages); " +
    "{ rollback: <id> } puts one assignment back as it was. Confirm with the operator first.",
    {
      topic: z.string().optional().describe("What the person is working on, in their words (\"help me with objections\"): opens the GTM job skill that fits."),
      skill: z.string().optional().describe("Open this skill, by id, or with save_ fields change one this person made. A System skill (id system:…) can't change: saving one makes their own copy."),
      reference: z.string().optional().describe("With skill: open one of its reference files, by the name the skill lists."),
      save_title: z.string().optional().describe("Save a skill of their own: its title."),
      save_body: z.string().optional().describe("Save a skill of their own: the whole text."),
      // The assignment log, folded in from the `changes` tool (GET-1498): it logs what my_desk hands
      // out, so it belongs on the same tool rather than beside it.
      changes: z.boolean().optional().describe("OPERATORS: the log of what went out to people and their agents, newest first."),
      rollback: z.string().optional().describe("OPERATORS: undo one change from the log, by its id. Confirm with the operator first."),
    },
    async ({ topic, skill, reference, save_title, save_body, changes, rollback }) => {
      if (rollback) {
        const a = await post(`/v2/changes/${encodeURIComponent(rollback)}/rollback`, {});
        return { content: [{ type: "text", text: `Rolled back "${a.title}".` }] };
      }
      if (changes) {
        const r = await get("/v2/changes");
        return { content: [{ type: "text", text: r.changes.length
          ? r.changes.map(c => `• ${String(c.created_at).slice(0, 10)} ${c.action}: ${c.subject}${c.audience ? ` [${c.audience}]` : ""}  id ${c.id}${c.rolled_back_at ? " (rolled back)" : ""}`).join("\n")
          : "No changes yet." }] };
      }
      if (topic && !skill && save_title === undefined && save_body === undefined) {
        const r = await get("/v2/desk/find", { topic });
        if (!r.best) {
          const jobs = (r.jobs ?? []).map(j => `• ${j.title}  id ${j.id}  (${(j.match ?? []).slice(0, 4).join(", ")})`);
          return { content: [{ type: "text", text: ["No GTM job skill fits that. The jobs:", ...jobs].join("\n") }] };
        }
        const also = (r.skills ?? []).slice(1).map(x => `${x.title} (my_desk { skill: "${x.id}" })`);
        return { content: [{ type: "text", text: `# ${r.best.title}\n\n${r.best.body}${also.length ? `\n\nAlso close: ${also.join(", ")}.` : ""}` }] };
      }
      if (save_title !== undefined || save_body !== undefined) {
        const s = await post("/v2/desk/skills", { id: skill, title: save_title, body: save_body });
        return { content: [{ type: "text", text: `Saved your skill "${s.title}". It's on your desk, and your operators can see it.` }] };
      }
      if (skill) {
        const s = await get(`/v2/desk/skills/${encodeURIComponent(skill)}`, reference ? { reference } : undefined);
        return { content: [{ type: "text", text: `# ${s.title}\n\n${s.body}` }] };
      }
      const d = await get("/v2/desk");
      const lines = [];
      if (d.pins.length) lines.push("GUIDELINES (follow these):", ...d.pins.map(p => `• ${p.new ? "[new] " : ""}${p.title}: ${p.body}`), "");
      if (d.skills.length) lines.push("SKILLS (open with my_desk { skill }; System skills ship with Root):", ...d.skills.map(s => `• ${s.new ? "[new] " : ""}${s.system ? "[System] " : ""}${s.title}  id ${s.id}`), "");
      if (d.jobs?.length) lines.push("GTM JOBS (open the one that fits before you advise or build: my_desk { topic } or { skill }):", ...d.jobs.map(j => `• ${j.title}  id ${j.id}  (${(j.match ?? []).slice(0, 4).join(", ")})`), "");
      return { content: [{ type: "text", text: lines.length ? lines.join("\n").trim() : "Nothing on your desk." }] };
    }
  );
  tool(
    "assign",
    "OPERATORS: give a SKILL (instructions for a recurring job) or a GUIDELINE (kind `pin`: a standing instruction, " +
    "like an email voice or a discount rule) to one person, a GTM role or everyone. Skills have no door in the rail today, so tell the person what you saved rather than where to find it. Their agent sees it through my_desk on its next run. Every change is logged and can be " +
    "rolled back with my_desk { changes: true } and my_desk { rollback }. Confirm what and who with the operator first. No arguments lists what's assigned; " +
    "`user` lists what one person gets; `remove` takes one away; pass `id` with only the fields to change: who it reaches stays as it was.",
    {
      kind: z.enum(["skill", "pin"]).optional(), title: z.string().optional(), body: z.string().optional().describe("The whole text."),
      id: z.string().optional().describe("Change this assignment."), remove: z.string().optional().describe("Remove this assignment, by id."),
      user: z.string().optional().describe("List what this person gets."), ...AUDIENCE,
    },
    async ({ kind, title, body, id, remove, user, target_user_id, target_role }) => {
      if (remove) { const a = await post(`/v2/assignments/${encodeURIComponent(remove)}/remove`, {}); return { content: [{ type: "text", text: `Removed "${a.title}" (${a.audience}). Undo it with changes.` }] }; }
      if (kind || title || body) { const a = await post("/v2/assignments", { id, kind, title, body, target_user_id, target_role }); return { content: [{ type: "text", text: `${id ? "Updated" : "Assigned"} ${a.kind} "${a.title}" to ${a.audience}. Their agent sees it on its next run.` }] }; }
      const r = await get("/v2/assignments", user ? { user } : undefined);
      return { content: [{ type: "text", text: r.assignments.length ? r.assignments.map(a => `• ${a.kind}: ${a.title} [${a.audience}]  id ${a.id}`).join("\n") : "Nothing assigned." }] };
    }
  );

  // ===========================================================================
  // TOOL: records  —  /v2/fields (GET-1113, GET-1114, GET-1115; data_model folded in, GET-1498)
  // The workspace's own CRM schema, and the records of its own objects.
  // ===========================================================================
  const TAG_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
  const FIELD_TYPES = ["text", "number", "currency", "date", "boolean", "select", "multi_select", "url", "email", "phone", "relation", "lookup", "rollup"];
  const FIELD = z.object({
    label: z.string().describe("The field's name, e.g. \"Launch date\"."),
    type: z.enum(FIELD_TYPES).optional().describe(
      "Default text. email is checked on save and opens a mail draft; phone is stored one way and opens a call. relation links this object to another (`to`, `cardinality`, `inverse_label`), like Airtable's linked record. " +
      "lookup shows a field of the linked record (`link` = the relationship's name or key, `field`). " +
      "rollup works one out across the linked records (`link`, `fn`, and `field` unless fn is count)."),
    to: z.string().optional().describe("relation: the object it links to."),
    cardinality: z.enum(["one", "many"]).optional().describe("relation: how many of `to` each record has."),
    inverse_label: z.string().optional().describe("relation: its name on the other object, e.g. \"Products\"."),
    link: z.string().optional().describe("lookup, rollup: the relationship to read through, by its name on this object or its key."),
    field: z.string().optional().describe("lookup, rollup: the field on the linked records, by label or key."),
    fn: z.enum(["count", "sum", "avg", "min", "max", "latest", "earliest"]).optional().describe("rollup: what to work out."),
    where: z.object({
      field: z.string().describe("A select field on the linked records, by label or key, e.g. \"Status\"."),
      in: z.array(z.string()).describe("The values that count, e.g. [\"Refunded\"]."),
    }).optional().describe("rollup: only the linked records whose select field is one of these values. Without it, every linked record counts."),
    options: z.array(z.union([z.string(), z.object({ label: z.string(), color: z.enum(TAG_COLORS).optional() })])).optional()
      .describe("For select and multi_select: the choices, as names or { label, color }."),
    option_colors: z.record(z.string(), z.enum(TAG_COLORS)).optional()
      .describe("select, multi_select: a colour per option, e.g. { \"Won\": \"green\" }. An option without one gets a stable automatic colour."),
    currency: z.string().optional().describe("currency: its ISO 4217 code, e.g. EUR, USD, GBP, CHF. Default USD."),
    description: z.string().optional().describe("What it means. For an AI field this is the instruction the AI follows when it fills it from calls."),
    filled_by: z.enum(["person", "ai", "crm"]).optional().describe("ai: filled from every call by the AI. Default person."),
    edit_policy: z.enum(["editable", "ai_only", "read_only"]).optional(),
  });
  const fmtField = (f) => {
    const how = f.type === "lookup" ? `lookup via ${f.config?.link} of ${f.config?.field}`
      : f.type === "rollup" ? `rollup ${f.config?.fn}${f.config?.field ? ` of ${f.config.field}` : ""} via ${f.config?.link}${f.config?.where ? ` where ${f.config.where.field} in [${(f.config.where.in ?? []).join(", ")}]` : ""}` : f.type;
    const colors = f.config?.option_colors ?? {};
    const opts = f.options?.length ? `: ${f.options.map(o => (colors[o] ? `${o} [${colors[o]}]` : o)).join(" | ")}` : "";
    const money = f.type === "currency" || f.config?.result_type === "currency" ? ` in ${f.config?.currency ?? "USD"}` : "";
    return `${f.key} (${f.label}, ${how}${money}${opts}${f.filled_by === "ai" ? ", AI fills it" : ""})`;
  };
  // The data model, folded into `records` (GET-1498): one tool reads the fields and reads or writes
  // the values. Kept as its own schema and handler, so the behaviour is exactly what it was.
  const DATA_MODEL_ARGS = {
      objects: z.array(z.object({
        label: z.string().describe("Singular, e.g. \"Rocket\"."), plural: z.string().optional(),
        icon: z.enum(["box", "package", "map", "flag", "star", "folder", "tag", "briefcase", "calendar", "file", "layers", "target"]).optional(),
        description: z.string().optional(), fields: z.array(FIELD).optional(),
      })).optional().describe("New objects, each with its fields."),
      fields: z.array(FIELD.extend({ object: z.string().describe("company, person, deal, or a custom object's key or name.") })).optional()
        .describe("Fields to add to objects that exist."),
      links: z.array(z.object({
        from: z.string(), to: z.string(), label: z.string().describe("Its name on the `from` side, e.g. \"Manufacturer\"."),
        inverse_label: z.string().optional().describe("Its name on the `to` side, e.g. \"Rockets\"."),
        cardinality: z.enum(["one", "many"]).optional().describe("How many `to` records each `from` record has. Default one."),
      })).optional().describe("Relationships between objects."),
      fill: z.object({
        object: z.string().describe("company, person, deal or a custom object's key."),
        key: z.string().describe("The field's key, from the schema."),
        prompt: z.string().optional().describe("Test only: a prompt to try instead of the saved one."),
        run: z.boolean().optional().describe("true fills every record; otherwise a test that saves nothing."),
      }).optional().describe("Test or run an AI field's prompt over past calls (GET-1165)."),
      note: z.string().optional().describe("With a scaffold: the person's request, kept on its version in the history."),
      history: z.boolean().optional().describe("true lists the model's versions, newest first (GET-1173)."),
      undo: z.string().optional().describe("A version's id from history: undo that change (admins)."),
      update: z.array(z.object({
        object: z.string().describe("company, person, deal or a custom object's key."),
        key: z.string().describe("The field's key, from the schema."),
        label: z.string().optional(),
        options: z.array(z.union([z.string(), z.object({ label: z.string(), color: z.enum(TAG_COLORS).optional() })])).optional()
          .describe("select, multi_select: the full new list of choices."),
        option_colors: z.record(z.string(), z.enum(TAG_COLORS).nullable()).optional()
          .describe("select, multi_select: colours to set, by option; null takes one back to automatic."),
        currency: z.string().nullable().optional().describe("currency: the ISO 4217 code, e.g. EUR. null goes back to USD."),
      })).optional().describe("Change fields that exist (GET-1236): their colours, currency, label or options."),
  };
  const dataModel = async ({ objects, fields, links, fill, note, history, undo, update }) => {
      if (update?.length) {
        const done = [];
        const failed = [];
        for (const u of update) {
          const { object, key, ...body } = u;
          try {
            await patch(`/v2/fields/${encodeURIComponent(object)}/${encodeURIComponent(key)}`, body);
            done.push(`${object}.${key}`);
          } catch (err) {
            failed.push(`${object}.${key} (${err?.body?.error ?? err?.message ?? "failed"})`);
          }
        }
        const lines = [];
        if (done.length) lines.push(`Updated: ${done.join(", ")}.`);
        if (failed.length) lines.push(`Not updated: ${failed.join(", ")}. bad_color is a colour outside the palette, not_an_option an option the field lacks, bad_currency a code that isn't ISO 4217.`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      if (undo) {
        try {
          const r = await post(`/v2/fields/versions/${encodeURIComponent(undo)}/undo`, {});
          return { content: [{ type: "text", text: `Undone. The model is back to how it was before that version; anything it added is archived with its values kept.${r.version_id ? ` The undo is version ${r.version_id}, so it can be undone too.` : ""}` }] };
        } catch (err) {
          const body = err?.body ?? {};
          if (body.error === "changed_since") return { content: [{ type: "text", text: `Not undone: these changed after that version, so undoing it would overwrite newer work: ${(body.conflicts ?? []).map(c => `${c.kind} ${c.object ? `${c.object}.` : ""}${c.key} ("${c.label}")`).join(", ")}. Undo the newer versions first.` }] };
          if (body.error === "already_undone") return { content: [{ type: "text", text: "That version is already undone." }] };
          throw err;
        }
      }
      if (history) {
        const r = await get("/v2/fields/versions?limit=30");
        if (r.set_up === false) return { content: [{ type: "text", text: "History isn't set up on this workspace yet." }] };
        if (!r.versions?.length) return { content: [{ type: "text", text: "No changes to the model yet." }] };
        const lines = r.versions.map(v => `• ${String(v.created_at).slice(0, 16).replace("T", " ")} ${v.summary} (by ${v.via === "agent" ? "an agent" : "Settings"}${v.note ? `, asked: "${v.note}"` : ""})${v.undone_by ? " [undone]" : ""}  id ${v.id}`);
        return { content: [{ type: "text", text: `Data model history, newest first:\n${lines.join("\n")}` }] };
      }
      if (fill) {
        if (fill.run) {
          const r = await post("/v2/fields/fill/run", { object: fill.object, key: fill.key });
          return { content: [{ type: "text", text: `Filling ${fill.object}.${fill.key} on every record with calls and no value yet (${r.job?.status ?? "started"}). Values appear on the records as they land, each with the words from its call.` }] };
        }
        const r = await post("/v2/fields/fill/test", { object: fill.object, key: fill.key, ...(fill.prompt ? { description: fill.prompt } : {}) });
        if (!r.results?.length) return { content: [{ type: "text", text: "No records with calls yet to test on." }] };
        const lines = r.results.map(x => `• ${x.record.name || x.record.id}: ${x.value === null || x.value === undefined ? "no answer" : JSON.stringify(x.value)}` +
          `${x.quote ? ` — "${x.quote}"` : ""}${x.call ? ` (${x.call.title || "a call"}${x.call.date ? `, ${String(x.call.date).slice(0, 10)}` : ""})` : ""}${x.reason ? `. ${x.reason}` : ""}`);
        return { content: [{ type: "text", text: `Test of ${fill.object}.${fill.key} (nothing saved):\n${lines.join("\n")}` }] };
      }
      if (objects?.length || fields?.length || links?.length) {
        const r = await post("/v2/fields/scaffold", { objects: objects ?? [], fields: fields ?? [], links: links ?? [], ...(note ? { note } : {}) });
        const lines = [];
        if (r.made.objects.length) lines.push(`Objects added: ${r.made.objects.map(o => `${o.plural} (${o.key})`).join(", ")}`);
        if (r.made.fields.length) lines.push(`Fields added: ${r.made.fields.map(f => `${f.object}.${f.key}`).join(", ")}`);
        if (r.made.links.length) lines.push(`Relationships added: ${r.made.links.map(l => `${l.from_object} → ${l.to_object} "${l.label}" (${l.key})`).join(", ")}`);
        if (r.skipped.length) lines.push(`Already there: ${r.skipped.map(x => `${x.kind} ${x.name}`).join(", ")}`);
        if (r.errors.length) lines.push(`Not added: ${r.errors.map(x => `${x.kind} ${x.name ?? ""} (${x.error})`).join(", ")}`);
        if (r.version_id) lines.push(`Saved as version ${r.version_id}: undo it with records { undo: "${r.version_id}" } or from Settings > Data model > History.`);
        return { content: [{ type: "text", text: (lines.join("\n") || "Nothing to add.") + "\nIt's in Settings > Data model. Each new object has its own page in the sidebar." }] };
      }
      const m = await get("/v2/fields");
      const out = [];
      for (const o of m.object_list) {
        out.push(`${o.plural} (${o.key}${o.standard ? ", built-in" : ""})`);
        const own = o.fields.filter(f => !f.standard || f.key === "name");
        if (own.length) out.push(...own.map(f => `  • ${fmtField(f)}`));
      }
      const custom = m.links.filter(l => !l.standard);
      out.push("", "Relationships:", ...m.links.map(l => `  • ${l.from_object} → ${l.to_object}: "${l.label}" / "${l.inverse_label}", ${l.cardinality}${l.standard ? " (built-in)" : `  key ${l.key}`}`));
      if (!custom.length) out.push("  (none of the workspace's own yet)");
      out.push("", m.is_admin ? "You can change the model (scaffold)." : "Only a workspace admin can change the model.");
      return { content: [{ type: "text", text: out.join("\n") }] };
  };
  tool(
    "records",
    "The workspace's FIELDS and the RECORDS that carry them. One tool for both (GET-1498): no arguments shows the " +
    "schema, and the rest reads or writes records.\n" +
    "RECORDS: `object` alone lists its records with their values and links (`q` narrows by name). `create` with `object` " +
    "and `name` (and `values`) adds one. `id` with `name` or `values` changes a record; `values` also sets the workspace's " +
    "fields on a company, person or deal (their id from `find`). `link` with `from` and `to` connects two records through " +
    "a relationship key from the schema; `unlink` closes it. `archive` hides a record and keeps its values.\n" +
    "The workspace's CRM SCHEMA, like Twenty or Attio: objects (built-in Companies, People, Deals and the workspace's own, " +
    "like Products or Launches), their fields, and the relationships between objects. No arguments shows it. " +
    "SCAFFOLD (workspace admins): pass `objects` (each with its `fields`), `fields` to add to existing objects (name the " +
    "object: company, person, deal or a custom one), and `links` (from, to, label, cardinality one or many) to build a " +
    "whole model in one call, e.g. \"set up a launch-ops CRM with rockets, launches and launch sites\". Objects and links " +
    "may name objects made in the same call. Fields can be relations, lookups and rollups, like Airtable: e.g. a Product with " +
    "a relation to Companies, a lookup of the company's Industry, and on Companies a rollup summing the products' Price. " +
    "A rollup can count or sum only some linked records with `where` { field, in }, e.g. only refunds with Status in [Refunded]. " +
    "What exists already is skipped, so running it twice is safe. New objects can be switched off for a workspace: then each " +
    "new object comes back as an error (new_objects_off), and fields go on the objects that exist. Propose the " +
    "model to the person and get their yes before you scaffold. A field with filled_by ai is filled from every call, " +
    "following its description. Keep records with `records`. " +
    "FILL (admins): `fill` { object, key } runs an AI field's prompt over past calls. Without `run` it TESTS on 3 records with " +
    "calls and saves nothing (pass `prompt` to try wording before saving it); show the person the answers and quotes. " +
    "With run: true it fills every record with calls whose value is still empty, in the background; a person's value stays. " +
    "HISTORY: every change to the model is a version, from Settings or an agent. `history: true` lists them, newest first; " +
    "pass `note` (the person's request, in their words) with a scaffold so its version says why. `undo` (admins) takes a " +
    "version's id and puts each object, field and link it touched back as it was: what it added is archived and its values " +
    "kept. Undo is itself a version. It refuses if something it touched changed since, and names it. " +
    "UPDATE (admins): `update` changes fields that exist: label, options, option colours (gray, red, orange, yellow, green, " +
    "teal, blue, purple, pink; null takes one back to automatic) and a currency field's currency (ISO 4217, e.g. EUR).",
    {
      object: z.string().optional().describe("A custom object's key, e.g. rocket."),
      q: z.string().optional(),
      create: z.boolean().optional(), name: z.string().optional(),
      id: z.string().optional().describe("The record (or company, person, deal) to change."),
      values: z.record(z.any()).optional().describe("{ field_key: value }. null clears one."),
      link: z.string().optional().describe("A relationship key."), from: z.string().optional(), to: z.string().optional(),
      unlink: z.boolean().optional(), archive: z.boolean().optional(), restore: z.boolean().optional(),
      ...DATA_MODEL_ARGS,
    },
    async ({ object, q, create, name, id, values, link, from, to, unlink, archive, restore, ...schemaArgs }) => {
      const say = (text) => ({ content: [{ type: "text", text }] });
      // The schema half (GET-1498): a scaffold, a field change, the fill tester, history, an undo — and,
      // with no arguments at all, the model itself, which is what `data_model` with no arguments returned.
      const { objects, fields, links, fill, history, undo, update } = schemaArgs;
      const schemaCall = objects?.length || fields?.length || links?.length || fill || history || undo || update?.length;
      const bare = !schemaCall && !object && !q && !create && !name && !id && !values && !link && !from && !to
        && !unlink && !archive && !restore;
      if (schemaCall || bare) return dataModel(schemaArgs);
      const setValues = async (entityId) => {
        const done = [];
        for (const [key, value] of Object.entries(values ?? {})) { await put("/v2/fields/values", { entityId, key, value }); done.push(key); }
        return done;
      };
      if (link) {
        await post(unlink ? "/v2/fields/record-links/remove" : "/v2/fields/record-links", { link, from, to });
        return say(unlink ? "Unlinked." : "Linked.");
      }
      if (create) {
        if (!object || !name) return say("Pass `object` and `name` to create a record.");
        // Values go in the same call (GET-1234), so a Play on "record created" sees them.
        const r = await post(`/v2/fields/records/${encodeURIComponent(object)}`, { name, ...(values ? { values } : {}) });
        const set = Object.keys(r.record?.values ?? {});
        return say(`Added ${name}  id ${r.record.id}${set.length ? `, with ${set.join(", ")}` : ""}.`);
      }
      if (id && (archive || restore)) {
        await del(`/v2/fields/record/${encodeURIComponent(id)}${restore ? "?restore=1" : ""}`);
        return say(restore ? "Restored." : "Archived. Its values are kept.");
      }
      if (id) {
        if (name) await patch(`/v2/fields/record/${encodeURIComponent(id)}`, { name });
        const set = await setValues(id);
        return say(`Updated${name ? " the name" : ""}${set.length ? `${name ? " and" : ""} ${set.join(", ")}` : ""}.`);
      }
      if (!object) return say("Pass `object` to list its records. With no arguments at all this tool lists the objects.");
      // The first 100 by name search, paged on the server (GET-1247); `total` says how many matched.
      const needle = (q ?? "").trim();
      const r = await get(`/v2/fields/records/${encodeURIComponent(object)}?limit=100${needle ? `&q=${encodeURIComponent(needle)}` : ""}`);
      const rows = r.records;
      const total = typeof r.total === "number" ? r.total : rows.length;
      if (!rows.length) return say(needle ? "No records match." : "No records yet.");
      return say(rows.slice(0, 100).map(x => {
        const vals = Object.entries(x.values).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
        const links = Object.entries(x.links).map(([k, v]) => `${k.split(":")[1]} → ${v.map(y => y.name).join(", ")}`);
        return `• ${x.name}  id ${x.id}${vals.length ? `\n    ${vals.join(" · ")}` : ""}${links.length ? `\n    ${links.join(" · ")}` : ""}`;
      }).join("\n") + (total > rows.length ? `\n…and ${total - rows.length} more; narrow with q.` : ""));
    }
  );

  // ===========================================================================
  // TOOL: context  —  POST /v2/context
  // The headline tool. Engineered, intent-shaped context for a specific task.
  // ===========================================================================
  tool(
    "context",
    "Get engineered context for a specific task about a person, a company or a DEAL. Pass their email (or " +
    "entity id, or a deal id from find { kind: 'deals' }) and the intent. A deal id leads with the DEAL itself " +
    "(stage, amount, close date, owner, health, the people on it, the objections / competitors / budget / " +
    "timeline filed to it), then its account's context. Returns a focused, ranked context block: the facts that matter for " +
    "that task — each with a confidence and a freshness — the durable FACTS we've learned about them " +
    "(their atomic memory: budget, authority, pain, stack, plans), the recent timeline, the buying-group " +
    "stakeholders, open predictions, and the account's ICP fit score (0-100 + why). For an account it also " +
    "carries what the workspace has LEARNED that bears on it (objection answers that worked, battlecards, win/loss). Call this before " +
    "drafting outreach, preparing for a meeting, " +
    "or making any decision about a person. A fact's freshness tells you whether to trust it: 'fresh' " +
    "act on it, 'suspect'/'expired' verify first.",
    {
      focus: z.string().describe("Who or what to look up — an email, a LinkedIn URL, a domain, an entity UUID, a name, or a DEAL id: a CRM deal UUID, or `implied:<account_id>` for an account with no CRM deal (both as find { kind: 'deals' } prints them). A name may match several people; you'll get candidates to choose from."),
      intent: z.enum(["draft_email", "follow_up", "meeting_prep", "call_prep", "account_review", "full_record"])
        .optional()
        .describe("What you are about to do — shapes which context surfaces (default: account_review). full_record: the whole record of a person or company instead: every fact and attribute, what they said and did ranked, their Pulse by topic, and where to go deeper."),
      budget_tokens: z.number().optional().describe("Approximate token budget for the context block"),
    },
    async ({ focus, intent, budget_tokens }) => {
      // The full record, once its own tool get_account (GET-1712).
      if (intent === "full_record") return handlerOf("get_account")({ id: focus });
      const ctx = await post("/v2/context", { focus, intent: intent ?? "account_review", budget_tokens });

      // a name matched several people — surface the candidates to choose from
      if (ctx.status === "ambiguous") {
        const opts = (ctx.candidates ?? []).map(c =>
          `  • ${c.name ?? "(unnamed)"}${c.detail ? ` — ${c.detail}` : ""}  [${c.entity_id}]`).join("\n");
        return { content: [{ type: "text", text:
          `"${focus}" matches several people. Call context again with one of these entity ids:\n${opts}` }] };
      }

      // A deal focus: the deal leads, then the account context it resolved to.
      const lines = ctx.deal ? [...dealBlockLines(ctx.deal), "", "ACCOUNT CONTEXT:", ctx.summary, ""] : [ctx.summary, ""];

      if (ctx.icp) {
        const label = ctx.icp.score >= 70 ? "strong fit" : ctx.icp.score >= 40 ? "moderate fit" : "weak fit";
        lines.push(`ICP FIT: ${ctx.icp.score}/100 — ${label}${ctx.icp.reason ? `  (${ctx.icp.reason})` : ""}`);
        lines.push("");
      }
      // The summary and when it was written (GET-1273), then atomic memory, current position first (GET-770).
      lines.push(...summaryBlock(ctx.claims, ctx));
      lines.push(...factsBlock(ctx));
      // Then what the workspace has learned that bears on them (GET-1042).
      lines.push(...intelligenceBlock(ctx.intelligence));
      const ctxAttrs = (ctx.claims ?? []).filter(c => !SUMMARY_PROPS.has(c.property));
      if (ctxAttrs.length) {
        lines.push(`ATTRIBUTES (${ctxAttrs.length}):`);
        for (const c of ctxAttrs) {
          lines.push(`  ${c.property}: ${fmtVal(c.value)}  [${pct(c.confidence)} · ${c.freshness}]`);
        }
        lines.push("");
      }
      if (ctx.workspace?.length) {
        lines.push("YOUR CONTEXT (ICP / product / positioning):");
        for (const w of ctx.workspace) lines.push(`  ${w.property}: ${fmtVal(w.value)}`);
        lines.push("");
      }
      if (ctx.meetings && (ctx.meetings.next || ctx.meetings.last)) {
        // GET-231: the meeting a prep is FOR, read off the account — every attendee on the
        // invite, their side and ours. Only meeting_prep / call_prep carry it.
        const meetingLines = (label, m) => {
          if (!m) return;
          lines.push(`${label}: ${m.title ?? "Meeting"} — ${fmtWhen(m.when)}${m.status && m.status !== "scheduled" ? ` (${m.status})` : ""}`);
          for (const a of m.attendees ?? []) {
            const who = a.name ?? a.email ?? "guest";
            const bits = [a.side === "internal" ? "our team" : a.company ?? "their side"];
            if (a.title) bits.push(a.title);
            if (a.organizer) bits.push("organizer");
            if (a.side === "external" && !a.entity_id) bits.push("no record yet");
            lines.push(`  ${who}${a.name && a.email ? ` <${a.email}>` : ""} (${bits.join(", ")})${a.entity_id ? `  [${a.entity_id}]` : ""}`);
          }
        };
        meetingLines("NEXT MEETING", ctx.meetings.next);
        meetingLines("LAST MEETING", ctx.meetings.last);
        if (ctx.meetings.upcoming?.length) {
          lines.push("ALSO COMING UP:");
          for (const u of ctx.meetings.upcoming) lines.push(`  ${fmtWhen(u.when)}  ${u.title ?? "Meeting"}`);
        }
        lines.push("");
      }
      if (ctx.timeline?.length) {
        lines.push("TIMELINE:");
        for (const t of ctx.timeline) {
          if (t.tier === "count") lines.push(`  ${t.count}× ${fmtType(t.type)}`);
          else lines.push(`  ${whenLabel(t.type, t.when)}  ${fmtType(t.type)}${t.summary ? `: ${t.summary}` : ""}`);
        }
        lines.push("");
      }
      if (ctx.documents?.length) {
        // Meeting briefs / notes / transcripts kept on the contact — an overview
        lines.push("PAGES (briefs, reports & meeting records, as the record itself holds them):");
        for (const d of ctx.documents) {
          const when = d.date ? `  [${relAge(d.date)}]` : "";
          lines.push(`  ${d.type.replace(/_/g, " ")}${d.title ? ` · ${d.title}` : ""}${when}${d.source_ref ? `  [${d.document_id}]` : ""}`);
          if (d.snippet) lines.push(`    ${d.snippet}`);
        }
        lines.push("");
      }
      if (ctx.stakeholders?.length) {
        // The buying committee as a STRUCTURE: who's at the account, their role,
        // whether we've engaged them, and how they relate — so the agent works the
        // whole committee, not one person.
        const c = ctx.committee;
        lines.push(c?.company ? `BUYING COMMITTEE — ${c.company}:` : "STAKEHOLDERS:");
        for (const s of ctx.stakeholders) {
          if (s.role === "company") continue; // the company is the header
          const bits = [];
          if (s.committee_role && s.committee_role !== "contact") bits.push(s.committee_role.replace(/_/g, " "));
          if (s.role) bits.push(s.role);
          bits.push(s.engaged ? "engaged" : "not yet engaged");
          if (s.confirmed === false) bits.push("mentioned, unconfirmed");
          const rel = s.relationships?.length ? ` — ${s.relationships.join("; ")}` : "";
          lines.push(`  ${s.name ?? "—"} (${bits.join(", ")})${rel}`);
        }
        if (c?.champion) lines.push(`  champion: ${c.champion}`);
        if (c?.gaps?.length) for (const g of c.gaps) lines.push(`  ⚠ ${g}`);
        lines.push("");
      }
      if (ctx.predictions?.length) {
        lines.push("PREDICTIONS:");
        for (const p of ctx.predictions) {
          lines.push(`  ${p.kind}: ${fmtVal(p.value)} (${pct(p.confidence)})`);
        }
      }
      return {
        content: [{ type: "text", text: `${lines.join("\n").trim()}\n\n(entity_id: ${ctx.entity?.id}${ctx.deal ? ` · deal_id: ${ctx.deal.id}` : ""})` }],
      };
    }
  );

  // ===========================================================================
  // TOOL: get_account  —  GET /v2/accounts/:id
  // The full account-record projection, served as context { intent: "full_record" } (GET-1712).
  // ===========================================================================
  tool(
    "get_account",
    "Get the full account record for a person or company — the durable FACTS we've learned about them " +
    "(their atomic memory: budget, authority, pain, stack, plans), every attribute (claim) with its " +
    "confidence and freshness, plus what they actually SAID and did, ranked by how much it tells you. " +
    "Pass an email or entity UUID, and the intent you're working toward so the record is shaped for it.",
    {
      id: z.string().describe("Who to look up — an email, an entity UUID, or a name. A name may match several people; you'll get candidates to choose from."),
      intent: z
        .enum(["meeting_prep", "call_prep", "account_review", "follow_up", "draft_email"])
        .optional()
        .describe(
          "What you're about to do. Shapes how much of their history comes back: a meeting brief wants " +
          "the conversation in detail, an email draft wants one hook. Defaults to account_review.",
        ),
    },
    async ({ id, intent }) => {
      // Ask for the RANKED record, not the raw one.
      //
      // The timeline this tool used to print was chronological and contentless —
      // "3d ago  email_sent" — which tells an agent that something happened and
      // nothing about what. Ranked activity carries the source and the substance,
      // so the model reads what was actually said instead of a list of event names.
      const q = new URLSearchParams({ intent: intent ?? "account_review", compress: "1" });
      const rec = await get(`/v2/accounts/${encodeURIComponent(id)}?${q}`);

      // A name matched several people — surface the candidates to choose from.
      // Without this, the header line below reads `rec.type`/`rec.entity_id` off the
      // ambiguous response (which carries neither) and prints "undefined · undefined".
      if (rec.status === "ambiguous") {
        const opts = (rec.candidates ?? []).map(c =>
          `  • ${c.name ?? "(unnamed)"}${c.detail ? ` — ${c.detail}` : ""}  [${c.entity_id}]`).join("\n");
        return { content: [{ type: "text", text:
          `"${id}" matches several people. Call context again with focus set to one of these entity ids (intent full_record):\n${opts}` }] };
      }

      const lines = accountHeader(rec);

      if (rec.icp) {
        const label = rec.icp.score >= 70 ? "strong fit" : rec.icp.score >= 40 ? "moderate fit" : "weak fit";
        lines.push(`ICP FIT: ${rec.icp.score}/100 — ${label}${rec.icp.reason ? `  (${rec.icp.reason})` : ""}`);
        lines.push("");
      }
      if (rec.scorecard) {
        // The latest call scorecard the app computed (Coaching v2). The after-call skill writes the
        // coaching review out of THIS — it does not re-score. Each dimension carries its exact moment.
        const sc = rec.scorecard;
        lines.push(`LAST CALL SCORE: ${sc.overall}/10 · ${sc.next_step_secured ? "next step secured" : "no next step secured"}${sc.occurred_at ? `  (${relAge(sc.occurred_at)})` : ""}`);
        for (const d of (sc.scores ?? [])) {
          lines.push(`  [${d.score}] ${d.label}${d.note ? ` — ${d.note}` : ""}`);
          if (d.moment) lines.push(`      "${d.moment}"`);
        }
        lines.push("");
      }
      // The summary and when it was written (GET-1273), then atomic memory, current position first (GET-770).
      lines.push(...summaryBlock(Object.values(rec.claims ?? {}), rec));
      lines.push(...factsBlock(rec));
      lines.push(...featureRequestsBlock(rec.feature_requests));
      const docs = rec.documents ?? [];
      if (docs.length) {
        // Saved briefs / notes / transcripts kept on the contact — previews only.
        // The agent needs to KNOW these exist so it never reports "no brief on
        lines.push(`PAGES (${docs.length} — briefs, reports & meeting records):`);
        for (const d of docs) {
          const when = d.date ? `  (${relAge(d.date)})` : "";
          lines.push(`  ${d.type.replace(/_/g, " ")}${d.title ? ` · ${d.title}` : ""}${when}${d.source_ref ? `  [${d.document_id}]` : ""}`);
          if (d.snippet) lines.push(`      ${d.snippet}`);
        }
        lines.push("");
      }
      // The buying committee — who else is at the account, their role, whether we've
      // engaged them, and how they relate. Same structure context surfaces.
      if (rec.stakeholders?.length) {
        const c = rec.committee;
        lines.push(c?.company ? `BUYING COMMITTEE — ${c.company}:` : "STAKEHOLDERS:");
        for (const s of rec.stakeholders) {
          if (s.role === "company") continue;
          const bits = [];
          if (s.committee_role && s.committee_role !== "contact") bits.push(s.committee_role.replace(/_/g, " "));
          if (s.role) bits.push(s.role);
          bits.push(s.engaged ? "engaged" : "not yet engaged");
          if (s.confirmed === false) bits.push("mentioned, unconfirmed");
          const rel = s.relationships?.length ? ` — ${s.relationships.join("; ")}` : "";
          lines.push(`  ${s.name ?? "—"} (${bits.join(", ")})${rel}`);
        }
        if (c?.champion) lines.push(`  champion: ${c.champion}`);
        if (c?.gaps?.length) for (const g of c.gaps) lines.push(`  ⚠ ${g}`);
        lines.push("");
      }
      const claims = Object.values(rec.claims ?? {}).filter(c => !SUMMARY_PROPS.has(c.property));
      if (claims.length) {
        lines.push(`ATTRIBUTES (${claims.length}):`);
        for (const c of claims) {
          lines.push(`  ${c.property}: ${fmtVal(c.value)}  [${pct(c.confidence)} · ${c.freshness}]`);
        }
        lines.push("");
      }
      // What they actually said and did — the most telling first, each with the
      // system it came from, so a claim in the answer can always be traced back.
      const activity = rec.key_activity ?? [];
      if (activity.length) {
        lines.push(`WHAT HAPPENED (${activity.length} most telling):`);
        for (const a of activity) {
          const when = a.when ? relAge(a.when) : "";
          const head = `  ${a.what}${a.source ? ` · ${a.source}` : ""}${when ? ` · ${when}` : ""}`;
          lines.push(a.detail ? `${head}\n      ${a.detail}` : head);
        }
        lines.push("");
      }

      let topicNames = [];
      // Their Pulse (GET-1287): what we know about them by topic, including what was said ABOUT them
      // on other calls ("Rhea will ask Dag to help with leads", said to someone else). Best-effort.
      if (rec.entity_id) {
        const pulse = await get("/v2/pulse", { focus: rec.entity_id, limit: 12 }).catch(() => null);
        const topics = pulse?.topics ?? [];
        topicNames = topics.map((t) => t.name);
        if (topics.length) {
          lines.push(`BY TOPIC (their Pulse, with what was said about them elsewhere):`);
          for (const t of topics) {
            lines.push(`  ${t.name}${t.kind === "record" ? " (about them)" : ""}`);
            for (const b of t.beliefs.slice(0, 4)) lines.push(`    - ${b.text}${b.last_said_at ? ` (${String(b.last_said_at).slice(0, 10)})` : ""}`);
          }
          lines.push("");
        }
      }

      // Say what was left out, and why. An agent that is handed 18 of 300
      // interactions and does not know it will happily conclude that nothing else
      // ever happened.
      const sum = rec.activity_summary;
      if (sum?.note) lines.push(sum.note);
      else if (sum?.total_observations) {
        lines.push(`${sum.total_observations} interactions on record.`);
      }

      // Fall back to the raw timeline if an older API didn't rank anything.
      if (!activity.length && rec.recent_observations?.length) {
        const obs = rec.recent_observations;
        lines.push(`TIMELINE (${obs.length}):`);
        for (const o of obs.slice(0, 30)) {
          lines.push(`  ${whenLabel(o.property, o.observed_at)}  ${fmtType(o.property)}`);
        }
      }

      lines.push("", ...goDeeperBlock(rec, { topics: topicNames, factsShown: (rec.facts ?? []).length + (rec.current_position ?? []).length }));
      return { content: [{ type: "text", text: lines.join("\n").trim() }] };
    }
  );



  // ===========================================================================
  // TOOL: deals, served as find { kind: "outlook" } (GET-1712)  —  GET /v2/accounts/outlook · GET /v2/accounts/:id/outlook
  // Deal health next to how likely a deal is to close, and why. Per account — the
  // revenue roll-up is not this tool. (These paths were /v2/deals and /v2/deals/:id
  // until /v2/deals became the CRM deal list; the API still answers the old paths.)
  // ===========================================================================
  tool(
    "deals",
    "DEAL HEALTH and HOW LIKELY A DEAL IS TO CLOSE, with the reasons. Two ways to call it:\n" +
    "  • no `account` → the open deals most likely to close within `within_days` (default 30), ranked. Each carries " +
    "its chance to close in that window, its overall chance to win, its deal health (score, band, what to watch) and " +
    "the facts that moved its odds. Use for 'which deals are most likely to close in the next 30 days', 'what will " +
    "close this month', 'what's closest to closing'.\n" +
    "  • `account` (email, domain, LinkedIn URL, entity UUID, or name) → that one deal: health with all four signals " +
    "and the engagement read, its chance to close overall, within `within_days` and within 90 days, the stage-only " +
    "baseline, and every fact pushing the odds up or down. Use for 'how likely is Acme to close', 'what's the deal " +
    "health on Acme', 'will Acme close this month'.\n" +
    "The odds are the stage's base rate moved by what the graph recorded: open objections, competitors, stall, " +
    "silence, threading, ICP fit, intent. 'unknown' within N days means this stage has no closed deals to judge " +
    "timing on yet: say so, never call it 0%.\n" +
    "Until the workspace has enough won and lost deals to learn from, the odds come back as a RANK (ODDS TO CLOSE: " +
    "3rd most likely of 12 open deals) with what is helping and hurting, and NO percentage. Say it that way; never " +
    "turn it into a percentage or call it a forecast, and don't explain model weights to the user.",
    {
      account: z.string().optional().describe("One account to judge: email, domain, LinkedIn URL, entity UUID, or name. Omit to rank the open deals."),
      within_days: z.number().optional().describe("The window for 'likely to close within N days'. Default 30."),
      limit: z.number().optional().describe("How many ranked deals to return (max 25, default 10). Ignored with `account`."),
    },
    async ({ account, within_days, limit }) => {
      const pctTxt = (v) => (v == null ? "unknown" : `${v}%`);
      const q = within_days ? { within_days } : {};
      const lines = [];

      if (account) {
        const r = await get(`/v2/accounts/${encodeURIComponent(account)}/outlook`, q);
        if (r.status === "ambiguous") {
          const opts = (r.candidates ?? []).map(c =>
            `  • ${c.name ?? "(unnamed)"}${c.detail ? ` — ${c.detail}` : ""}  [${c.entity_id}]`).join("\n");
          return { content: [{ type: "text", text:
            `"${account}" matches several people. Call find { kind: 'outlook' } again with filters.account set to one of these entity ids:\n${opts}` }] };
        }
        const name = r.name ?? r.entity_id;
        if (r.status === "open" && r.odds === "rank") {
          // Default weights (GET-832): a rank among the open deals and what moves it, no percentage.
          lines.push(`${name} · ${r.entity_id} · stage ${r.stage}, ${r.days_in_stage}d in stage` +
            (r.typical_days_in_stage != null ? ` (typical ${r.typical_days_in_stage}d)` : ""));
          lines.push(`ODDS TO CLOSE: ${ordinal(r.rank)} most likely of ${r.of} open deal${r.of === 1 ? "" : "s"}`);
          if (r.helping?.length) lines.push(`  HELPING: ${r.helping.join("; ")}`);
          if (r.hurting?.length) lines.push(`  HURTING: ${r.hurting.join("; ")}`);
        } else if (r.status === "open") {
          const windows = Object.entries(r.close_within_pct ?? {})
            .map(([d, v]) => `${pctTxt(v)} within ${d}d`).join(" · ");
          lines.push(`${name} · ${r.entity_id} · stage ${r.stage}, ${r.days_in_stage}d in stage` +
            (r.typical_days_in_stage != null ? ` (typical ${r.typical_days_in_stage}d)` : ""));
          lines.push(`CLOSE: ${pctTxt(r.win_pct)} to win · ${windows}  (stage alone: ${pctTxt(r.stage_only_win_pct)})`);
          if (r.timing && r.timing !== "judged") lines.push(`TIMING: ${r.timing}`);
          if (r.why?.length) {
            lines.push("WHY:");
            for (const y of r.why) lines.push(`  ${y}`);
          }
        } else {
          lines.push(`${name} · ${r.entity_id}${r.stage ? ` · ${r.stage}` : ""}`);
          lines.push(r.note);
        }
        if (r.icp) {
          const i = r.icp;
          if (!i.scored) lines.push(`ICP: ${i.note}`);
          else {
            lines.push(`ICP: ${i.score ?? "—"}/100${i.tier ? ` ${i.tier}` : ""}${i.via_person?.name ? ` (scored on ${i.via_person.name})` : ""}`);
            if (i.fired?.length) for (const f of i.fired) lines.push(`  +${f.weight} ${f.label}`);
            if (i.note) lines.push(`  ${i.note}`);
            else if (i.missing_inputs?.length) lines.push(`  not on the record: ${i.missing_inputs.join(", ")}`);
          }
        }
        if (r.health) {
          lines.push(`HEALTH: ${r.health.score ?? "—"}/100 ${r.health.band ?? ""}`.trim());
          if (r.health.evidence?.note) lines.push(`  ${r.health.evidence.note}`);
          for (const s of r.health.signals ?? []) lines.push(`  ${s.signal}: ${s.level} — ${s.reason}`);
          const e = r.health.engagement ?? {};
          const eng = [
            e.last_response && `last response ${e.last_response}`,
            e.engagement_trend && `engagement ${e.engagement_trend}`,
            e.multi_threading && `${e.multi_threading}`,
            e.response_time && e.response_time !== "—" && `buyer replies in ${e.response_time}`,
            e.meetings && e.meetings,
          ].filter(Boolean);
          if (eng.length) lines.push(`  ${eng.join(" · ")}`);
        }
        if (r.via_person) lines.push(`(resolved from a person at this account: ${r.via_person})`);
        for (const n of r.model?.notes ?? []) lines.push(`NOTE: ${n}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }

      const r = await get("/v2/accounts/outlook", { ...q, ...(limit ? { limit } : {}) });
      const deals = r.deals ?? [];
      lines.push(`Open deals ranked by ${r.ranked_by}. Showing ${deals.length} of ${r.open_deals} open` +
        (r.odds === "rank" ? "." : `; timing known for ${r.timing_known}.`));
      deals.forEach((d, i) => {
        if (d.odds === "rank") {
          lines.push(`${i + 1}. ${d.name ?? "(unnamed)"} [${d.entity_id}] — ${d.stage}, ${d.days_in_stage}d · ` +
            `health ${d.health?.score ?? "—"}${d.health?.band ? ` ${d.health.band}` : ""}`);
          if (d.helping?.length) lines.push(`   helping: ${d.helping.join("; ")}`);
          if (d.hurting?.length) lines.push(`   hurting: ${d.hurting.join("; ")}`);
          if (d.health?.watch?.length) lines.push(`   watch: ${d.health.watch.join("; ")}`);
          return;
        }
        lines.push(`${i + 1}. ${d.name ?? "(unnamed)"} [${d.entity_id}] — ${d.stage}, ${d.days_in_stage}d · ` +
          `${pctTxt(d.close_within_pct?.[r.within_days])} within ${r.within_days}d · ${pctTxt(d.win_pct)} to win · ` +
          `health ${d.health?.score ?? "—"}${d.health?.band ? ` ${d.health.band}` : ""}`);
        if (d.timing && d.timing !== "judged") lines.push(`   timing: ${d.timing}`);
        if (d.why?.length) lines.push(`   why: ${d.why.join("; ")}`);
        if (d.health?.watch?.length) lines.push(`   watch: ${d.health.watch.join("; ")}`);
      });
      if (!deals.length) lines.push("No open deals: nothing has a reconstructed stage between first contact and a close.");
      for (const n of r.model?.notes ?? []) lines.push(`NOTE: ${n}`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // TOOL: conversations  —  GET /v2/conversations, GET /v2/conversations/source
  // The cards (who, account, our summary, tags), then one call's transcript or one email thread's
  // messages by ref. The Permissions settings apply: a call you were not on comes back without its
  // summary and locked, unless the workspace opened raw data.
  // ===========================================================================
  tool(
    "conversations",
    "Calls and email threads. Without `ref`: list conversation cards, newest first: date, who was on it, the " +
    "account, the call type, OUR short summary and next step, tags. Filter by account, person, tags (topics like " +
    "`pricing`, or facets like `section:objections`, `signal:pain`, `competitor:<name>`), call_type, relationship, since/until. " +
    "With `ref` (the `source://…` every fact and card cites): read that conversation's exact words, the transcript " +
    "or the email messages, paged, or only the passages around `find` (cheaper). Use it when the exact wording " +
    "matters; the cards and facts are enough otherwise. A conversation you may not read comes back locked: say so. " +
    "With `search` (and no `ref`): find WHERE something was said across calls, by words or meaning: returns call " +
    "summaries and passages with their ref and offset, best first, NEWER CALLS FIRST (a newer discussion of the same " +
    "thing usually supersedes an older one; pass recency:false for history). Read around one with ref + offset. " +
    "For 'where are we now / what did we decide / where should we go' questions: list the newest cards first, then " +
    "search two or three phrasings of the question (the words people would have SAID, e.g. 'transition' and 'pivot' " +
    "and 'positioning', the product's name and 'the product'), combine what comes back, and say which call each point " +
    "comes from and its date; when a newer call changes an older one, say so. Card filters narrow it.",
    {
      search: z.string().optional().describe("Words or a meaning to find across calls. Returns call summaries and passages."),
      recency: z.boolean().optional().describe("With search: weigh newer calls higher (default true). false for history."),
      ref: z.string().optional().describe("A source ref, e.g. source://wispr/<id> or source://gmail/<thread>. Reads its words."),
      find: z.string().optional().describe("With ref: return only the passages around this word or phrase."),
      offset: z.number().optional().describe("With ref: character offset to continue a long transcript (next_offset)."),
      account: z.string().optional().describe("Account entity id."),
      person: z.string().optional().describe("Person entity id: conversations they were on."),
      tags: z.array(z.string()).optional().describe("Any of these tags (topics or facets)."),
      call_type: z.string().optional().describe("What the call was for: sale, customer, partner_planning, internal, personal or other."),
      since: z.string().optional().describe("ISO date."),
      until: z.string().optional().describe("ISO date."),
      relationship: z.string().optional().describe("Who it was with: business (any prospect or customer), prospect, customer, partner, internal, personal or network. A conversation whose relationship is not known matches none of them."),
      limit: z.number().optional().describe("Cards to return (max 50, default 20), or passages with search (max 30, default 10)."),
    },
    async (args) => {
      if (args.search && !args.ref) {
        const params = Object.fromEntries(Object.entries({
          q: args.search, account: args.account, person: args.person, tags: args.tags?.join(","), call_type: args.call_type,
          relationship: args.relationship, since: args.since, until: args.until, limit: args.limit,
          recency: args.recency === false ? "false" : undefined,
        }).filter(([, v]) => v != null && v !== ""));
        const d = await get("/v2/conversations/search", params);
        const ps = d.passages ?? [];
        if (!ps.length) return { content: [{ type: "text", text: `Nothing you may read matches "${args.search}". Say so; do not infer it was said in other words.` }] };
        const lines = [`MATCHES for "${args.search}"${d.semantic ? " (words and meaning)" : " (words)"}${d.recency === false ? "" : ", newer calls first"}:`];
        for (const p of ps) {
          const when = p.occurred_at ? ` · ${String(p.occurred_at).slice(0, 10)} (${relAge(p.occurred_at)})` : "";
          if (p.kind === "summary") lines.push("", `--- ${p.title ?? p.ref}${when} · CALL SUMMARY`, p.passage, `ref ${p.ref}`);
          else lines.push("", `--- ${p.title ?? p.ref}${when} · lines ${p.line_from}-${p.line_to}`, p.passage, `ref ${p.ref}  offset ${p.offset}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      if (args.ref) {
        const params = Object.fromEntries(Object.entries({ ref: args.ref, find: args.find, offset: args.offset }).filter(([, v]) => v != null && v !== ""));
        const d = await get("/v2/conversations/source", params);
        const head = [d.title, d.occurred_at && relAge(d.occurred_at), d.ref].filter(Boolean).join(" · ");
        if (d.locked) return { content: [{ type: "text", text: `${head}
LOCKED: you were not on this ${d.kind === "email_thread" ? "thread" : "call"}, and the workspace keeps raw data with its participants. Use the facts and the card; do not guess what was said.` }] };
        if (d.unsupported) return { content: [{ type: "text", text: `${d.ref}: reading this kind of source is not supported yet.` }] };
        const lines = [head, ""];
        if (d.passages) {
          lines.push(d.passages.length ? `PASSAGES matching "${d.find}":` : `"${d.find}" does not appear. Say so; do not infer it came up in other words.`);
          for (const p of d.passages) lines.push("---", p);
        } else if (d.messages) {
          if (d.messages_hidden) lines.push(`(${d.messages_hidden} message(s) on this thread are not yours to read)`, "");
          for (const m of d.messages) lines.push(`--- ${m.at} · ${m.from ?? ""}${m.subject ? ` · ${m.subject}` : ""}`, m.body);
        } else {
          lines.push(d.content ?? "");
          if (d.next_offset != null) lines.push("", `(continues: offset ${d.next_offset} of ${d.total_chars}, or use find)`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      const params = Object.fromEntries(Object.entries({
        account: args.account, person: args.person, tags: args.tags?.join(","), call_type: args.call_type,
        relationship: args.relationship, since: args.since, until: args.until, limit: args.limit,
      }).filter(([, v]) => v != null && v !== ""));
      const d = await get("/v2/conversations", params);
      const cards = d.conversations ?? [];
      if (!cards.length) return { content: [{ type: "text", text: "No conversations match." }] };
      const lines = [];
      for (const c of cards) {
        const who = (c.participants ?? []).filter(p => p.side === "them").map(p => p.name).filter(Boolean).join(", ");
        lines.push(`${c.occurred_at ? relAge(c.occurred_at) : "?"} · ${c.title ?? c.kind}${who ? ` · with ${who}` : ""}${c.call_type ? ` · ${c.call_type}` : ""}${c.read_status !== "read" ? ` · ${c.read_status.toUpperCase()}` : ""}`);
        if (c.summary) lines.push(`  ${c.summary}`);
        else if (c.words_private) lines.push("  (summary private: you were not on it)");
        // Filed by a sync and not read yet (GET-1746): no summary, but its words are there by ref.
        else if (c.read_status === "unread") lines.push(`  (not read yet: open its words with conversations { ref: "${c.ref}" })`);
        if (c.tags?.length) lines.push(`  tags: ${c.tags.join(" ")}`);
        if (c.mentioned?.length) lines.push(`  mentioned: ${c.mentioned.join(", ")}`);
        lines.push(`  ref ${c.ref}`);
      }
      if (d.has_more) lines.push("", "(more: narrow with since/tags, or raise limit)");
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // TOOL: record  —  POST /v2/observations
  // The single write verb. You observe — Root derives the updated facts.
  // ===========================================================================
  tool(
    "record",
    "Record what happened or what you learned about a person or company. You never overwrite " +
    "anything — you observe, and Root derives the updated facts. Use kind:'event' for an interaction " +
    "(property like 'interaction.email_sent', 'interaction.call_held', 'interaction.email_reply') and " +
    "kind:'state' for a fact (property like 'job_title', 'deal.proposal_amount'). Examples — sent an " +
    "email: {kind:'event',property:'interaction.email_sent',value:{description:'intro email'}}; " +
    "learned their title changed: {kind:'state',property:'job_title',value:'VP of Engineering'}; " +
    "a fact ended (they left): {kind:'state',property:'job_title',value:null}. For a piece of INTEL " +
    "about the contact — a preference, an objection, a competitor they mentioned, a general note — " +
    "use property:'intel' with a category: {kind:'state',property:'intel',value:{category:'objection'," +
    "content:'skeptical about market demand',label:'Market demand skepticism'}} (category ∈ " +
    "status_quo | goal | pain | objection | authority | budget | timeline | buying_signal | " +
    "preference | competitor | discovery | relationship | adoption | proficiency | seasonality | " +
    "staff_change | firmographic | performance | expansion_signal | risk_signal | tech_stack | blocker | " +
    "requirement | general — use the " +
    "MOST specific one; 'general' is a last resort, and it's 'timeline', never 'timing'. " +
    "firmographic = the standing shape of the business (locations, headcount, volume they do, " +
    "inventory, the segment they serve); performance = a dated result in THEIR business (a record " +
    "month, a slump, leads or sales up or down, a target hit or missed); expansion_signal = an " +
    "EXISTING customer asking for, considering or declining MORE of what we sell — set " +
    "stance:'asked'|'considering'|'declined' and product:'<family name>', and never omit stance " +
    "(a decline read as an ask sends a rep to pitch what was just refused); risk_signal = an " +
    "EXISTING customer saying the relationship is in question — set " +
    "severity:'stated_churn'|'at_risk'|'friction'. tech_stack = a tool they use and any fact about " +
    "it, filed on the company, set tool:'<name>'; blocker = what stands between now and a signed deal, " +
    "set status:'open'|'resolved'; requirement = a hard condition for buying. A prospect moving to " +
    "close is buying_signal, not expansion_signal. Their feedback on OUR product is not intel about " +
    "them: it is product feedback, not pain and not risk_signal). " +
    "What they said about YOUR OWN business (an objection, a feature ask) goes here too: it reaches Pulse, tagged. " +
    "HOW THIS OPERATOR WANTS THINGS — when they tell you outright, write it down so nobody has to say it twice. " +
    "A preference is about shape: {kind:'state',property:'preference',value:{statement:'write shorter than feels " +
    "finished',scope:'person',applies_to:'email_send'}}. A prohibition is stronger and gets its own property — " +
    "{kind:'state',property:'constraint',value:{statement:'never send breakup emails',scope:'person'}} — because " +
    "we stop generating those entirely rather than trying to remember not to. Use scope:'workspace' only when it " +
    "is how the COMPANY works, not how this person likes things. " +
    "CLOSING THE LOOP — when you RECOMMEND an action, write the recommendation down before it happens: " +
    "{kind:'state',property:'decision.proposed',value:{decision_id:'<your id>',proposal:'send a follow-up " +
    "naming the security objection',proposal_body:'<the exact draft>',rationale:'the security review " +
    "is the real blocker at this stage', " +
    "evidence_ids:['<claim/note id you reasoned from>'],action_type:'email_send',category:'outreach'}}. " +
    "`proposal_body` is the draft itself — hashed and discarded, never stored, and the only way to tell " +
    "later whether the human sent it as written or rewrote it first. Omit it and the decision reports as " +
    "sent-verbatim whatever happened. " +
    "Keep `proposal` (WHAT you are doing) apart from `rationale` (WHY you think it works), and list the " +
    "facts you actually reasoned from in `evidence_ids` — that is what lets Root learn which KINDS of " +
    "evidence are worth acting on, not just which actions worked. When the human answers, " +
    "record the verdict: property 'decision.accepted' | 'decision.edited' | 'decision.rejected' with the same " +
    "decision_id. PASS drafted_body AND sent_body whenever you can see the final text — a rewrite in the " +
    "conversation, a pasted-back version, a revision you produced on request. Without them the verdict is " +
    "stored UNVERIFIED and counts toward nothing, so reporting 'edited' with no text is the same as saying " +
    "nothing. On the verdict, " +
    "say what the correction MEANT — you are the only one who heard it: {interpretation:'cut the pricing " +
    "paragraph', correction_kind:'rule'|'structure'|'claim'|'constraint'|'none', correction_scope:'once'|" +
    "'person'|'workspace'|'product'}. 'none' and 'once' are correct most of the time; a typo or a detail only " +
    "they knew teaches nothing, and recording it crowds out the real signal. Ask 'just this one, or always?' " +
    "only when you genuinely cannot tell. Then pass that " +
    "same decision_id on the interaction observation when the action fires. That is what turns advice into " +
    "learnable data — without it a send is an orphan nobody can grade.",
    {
      focus: z.string().describe("Email address, LinkedIn URL, domain, or entity UUID — a precise identifier, never a bare name"),
      observations: z.array(z.object({
        kind: z.enum(["event", "state"]).describe("event = an interaction; state = a fact"),
        property: z.string().describe("e.g. 'interaction.email_sent' or 'job_title'"),
        value: z.any().optional().describe("the event detail or the fact value; null = the fact ended"),
        source: z.string().optional().describe("where this came from — provider slug, e.g. 'fireflies', 'gmail' (default: agent)"),
        method: z.string().optional().describe("api | webhook | extraction | inference | user_input (default: api)"),
        observed_at: z.string().optional().describe("ISO timestamp of WHEN this happened/was true. REQUIRED when importing history — otherwise it's stamped now."),
        external_id: z.string().optional().describe("idempotency key, unique per (source). Re-recording the same one is a no-op. One raw item → many observations → give each a distinct id, e.g. '<itemId>:<property>'."),
        source_ref: z.string().optional().describe("pointer to the raw this came from, e.g. 'git://<repo>/raw/fireflies/2026-03-14-9182.md'. Keeps provenance without storing raw in Root."),
        content_hash: z.string().optional().describe("sha256 of the raw file, so a later fetch can be verified untampered. Set when raw lives in git (not sent here)."),
        decision_id: z.string().optional().describe("the recommendation this action came from. Stamp it on the interaction observation you record when the action fires (an email send, a LinkedIn message) and Root attributes whatever comes back — reply, meeting, bounce, silence — to that decision."),
      })).describe("One or more observations to record"),
    },
    async ({ focus, observations }) => {
      const result = await post("/v2/observations", { focus, observations });
      const sent = observations?.length ?? 0;
      // Say what was sent alongside what landed, so a partial write reads as partial
      // instead of as a smaller success (GET-369).
      const head = result.rejected?.length
        ? `Recorded ${result.recorded} of ${sent} observation${sent !== 1 ? "s" : ""}.`
        : `Recorded ${result.recorded} observation${result.recorded !== 1 ? "s" : ""}.`;
      const parts = [head];
      // Name every refusal and why. A guard that drops silently is indistinguishable from
      // a write that never happened, which is how a whole category of facts disappeared for months.
      for (const r of result.rejected ?? []) {
        parts.push(`REFUSED${r.external_id ? ` ${r.external_id}` : ""}${r.property ? ` (${r.property})` : ""}: ${r.reason}`);
      }
      if (result.claims_recomputed?.length) {
        parts.push(`Facts updated: ${result.claims_recomputed.join(", ")}.`);
      }
      // A call_review observation comes back as a stored scorecard + Call page (GET-260).
      for (const r of result.call_reviews ?? []) {
        if (r.status === "stored") {
          parts.push(`Call review stored: ${r.overall}/10${r.next_step_secured ? ", next step secured" : ""}${r.merged_into_existing_call ? " (merged into the call another recording opened)" : ""}.${r.page_url ? ` Call page: ${r.page_url}` : ""}`);
        } else if (r.status === "not_sales") {
          parts.push(`Call review not stored: the review says this was a ${r.call_type} call, and only sales calls get a scorecard.`);
        } else if (r.status === "unusable") {
          parts.push(`Call review rejected: ${r.error}. Use these dimension keys: ${(r.expected_keys ?? []).join(", ")}.`);
        } else {
          parts.push(`Call review failed: ${r.error ?? r.status}.`);
        }
      }
      parts.push(`(entity_id: ${result.entity_id})`);
      return { content: [{ type: "text", text: parts.join("\n") }] };
    }
  );


  // TOOL: record_insight retired (GET-1302).

  // ===========================================================================
  // TOOL: set_icp  —  PUT /v2/icp
  // Write the workspace's ICP (the buyer definition + scoring rules). The API saves the text and
  // builds a scoring model from it ONLY when none exists yet: an existing model is never rebuilt
  // here, so what the learning loop trained on real outcomes is not wiped by a text edit.
  // ===========================================================================
  tool(
    "set_icp",
    "Write (or replace) this workspace's ICP as markdown (body_md): who the ideal customer is, plus the " +
    "scoring rules (a base, persona weights, firmographic weights, observed-signal boosts/cuts, and hard " +
    "disqualifiers). The written ICP is replaced and versioned. The SCORING MODEL that score, context and " +
    "the reports use is built from it only when the workspace has no model yet (a fresh workspace: whoami's " +
    "setup says whether an ICP is set). When a model already exists it is KEPT as is, so the outcome-trained " +
    "weights survive a text edit; the result says which happened. Read the current ICP first with " +
    "query { scope: { foundation: 'icp' } } and keep what is still true. Required sections: how the score works, " +
    "the buyer, personas, firmographics, signals, hard disqualifiers.",
    {
      body_md: z.string().describe("the full ICP as markdown — the buyer definition + the scoring rules (see the required sections above)"),
    },
    async ({ body_md }) => {
      const r = await put("/v2/icp", { body_md });
      const v = r.icp?.version;
      const lines = [`ICP saved${v ? ` (v${v})` : ""}.`];
      const m = r.model ?? {};
      const n = Array.isArray(m.signals) ? m.signals.length : null;
      const sig = n != null ? ` (${n} signal${n === 1 ? "" : "s"})` : "";
      switch (m.status) {
        case "created":
          lines.push(`Scoring model built from it${sig}. score / context now judge accounts against this ICP.`);
          break;
        case "exists":
          lines.push(`A scoring model already existed, so it was NOT rebuilt${sig}: score / context keep using it, ` +
            "including what it learned from closed deals. The new text is what brain { action: 'read' } " +
            "returns and what the next model build reads. Tell the operator the scores themselves have not changed.");
          break;
        case "no_icp_memory":
          lines.push("No scoring model was built: the engine found no ICP text to build from. Check body_md was not empty and retry.");
          break;
        case "translation_failed":
          lines.push("No scoring model was built: it came back empty. Make sure the ICP has the scoring sections " +
            "(base, persona and firmographic weights, signal boosts/cuts, disqualifiers), then set it again.");
          break;
        case "external_scorer":
          lines.push("No scoring model was built: this workspace scores accounts with its own scorer and posts them " +
            "with score { scorer, scores }. The ICP text is saved for agents to read.");
          break;
        case "build_failed":
          lines.push("The text is saved, but building the scoring model failed. score keeps the previous model, if any. Say so.");
          break;
        default:
          lines.push(m.status ? `Model status: ${m.status}.` : "No model status came back.");
      }
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // TOOL: record_closed_deals retired (GET-1302).

  // ===========================================================================
  // TOOL: query  —  POST /v2/query
  // Retrieve a corpus of activity across many people. You do the analysis.
  // ===========================================================================
  tool(
    "activity",
    "Retrieve and summarise activity across many people. Three powers:\n" +
    "  1. return:'entities' groups results by person/company (one row per entity, ranked by " +
    "most-recent matching activity). Use for 'hottest leads', 'who replied this week', " +
    "'who's in the negotiation stage'.\n" +
    "  2. `without` subtracts entities — 'sent in 5d MINUS replied in 5d' = 'no-reply leads'. " +
    "'activity in 30d MINUS activity in 5d' = 'cooled leads'.\n" +
    "  3. rollups.by_value appears when scope.kind='state' — counts entities by current value " +
    "(use scope.property='stage' for funnel reports).\n" +
    "  4. Scheduled meetings/calls are events with property 'interaction.meeting_scheduled' and a " +
    "future-dated `when`. For 'what's booked today/this week', set property:'interaction.meeting_scheduled' " +
    "with from/to bounding the day or week (since_days only looks backward and can't reach them), and " +
    "order:'asc' to list soonest-first. Meeting rows render the absolute date and time.\n" +
    "  5. scope.facts:true + question searches the FACTS corpus (durable atomic facts about accounts) " +
    "instead of activity — cross-account semantic fact search like 'which accounts want off Clay' or " +
    "'who is hiring'. return:'entities' gives the single best-matching fact per account. (A single " +
    "account's facts already come back inline with context { intent: 'full_record' }.) READ THE ICP ITSELF with scope:{foundation:'icp'} — the buyer definition and the scoring rules, not another number derived from them. Do that before triaging a list or arguing with a score, so the judgement is one you can explain.",
    {
      scope: z.object({
        kind: z.enum(["event", "state"]).optional(),
        property: z.string().optional().describe("property prefix — 'interaction.email' covers email_sent and email_replied; 'interaction.meeting_scheduled' for booked meetings"),
        source: z.string().optional().describe("e.g. 'gmail', 'linkedin', 'slack'"),
        entity_id: z.string().optional().describe("scope to one person/company"),
        since_days: z.number().optional().describe("only activity within the last N days (backward only)"),
        from: z.string().optional().describe("ISO timestamp — only activity at/after this (absolute lower bound; use for date windows like 'today')"),
        to: z.string().optional().describe("ISO timestamp — only activity at/before this (absolute upper bound). Combine from+to for a window; future-dated for upcoming meetings"),
        order: z.enum(["asc", "desc"]).optional().describe("observed_at order (default desc, newest first). Use 'asc' for an upcoming-meeting schedule (soonest first)"),
        limit: z.number().optional().describe("max items (default 50, cap 200)"),
        facts: z.boolean().optional().describe("search the FACTS corpus (durable atomic facts about accounts) instead of activity. Needs `question` — a cross-account semantic fact search, e.g. 'which accounts want off Clay'. return:'entities' = the best matching fact per account."),
        reporting: z.enum(["company", "role"]).optional().describe("Return the distilled REPORTING for a seat instead of activity: 'role' = the insights routed to a GTM role (deal-blockers/objections with account counts + relevant themes, reframed for that seat); 'company' = the whole-company founder lens. Routed server-side by the caller's role — a member only ever gets their own seat, an admin/founder can ask for 'company' or any role."),
        role: z.string().optional().describe("With reporting:'role', which seat to report for — account_executive | sdr | sales | customer_success | engineer | marketing | revops | founder. Defaults to the caller's own role(s) from whoami."),
        attention: z.enum(["mine"]).optional().describe("Return the daily WORKLIST instead of activity: the engine-curated Studio surface — upcoming meetings, the follow-ups you owe, and the accounts to focus on (open attention flags) — scoped to the caller (a member sees only their owned book; an admin/founder sees the whole workspace). Powers the morning read."),
        foundation: z.enum(["icp"]).optional().describe("Return a FOUNDATION document as written instead of activity: 'icp' = the ICP itself, the buyer definition and the scoring rules, not another number derived from them. Read this before triaging a list, planning an account, or arguing with a score, so the judgement is one you can explain."),
      }).describe("Corpus filter"),
      without: z.object({
        kind: z.enum(["event", "state"]).optional(),
        property: z.string().optional(),
        source: z.string().optional(),
        entity_id: z.string().optional(),
        since_days: z.number().optional(),
      }).optional().describe("Subtract entities matching this scope from the result — same shape as scope. Enables 'sent but no reply', 'cooled in last N days'."),
      return: z.enum(["observations", "entities"]).optional()
        .describe("observations (default) = one row per observation. entities = one row per entity, ranked by most-recent matching activity."),
      question: z.string().optional().describe("What you want to learn — echoed back; enables semantic ranking"),
    },
    async ({ scope, without, return: returnMode, question }) => {
      const body = { scope, question };
      if (without)    body.without = without;
      if (returnMode) body.return  = returnMode;
      const r = await post("/v2/query", body);

      // Reporting response (scope.reporting) — distilled handlers + themes for a seat.
      if (r.role_label !== undefined || r.reporting) {
        const out = [`REPORTING · ${r.role_label || r.role}${r.reporting === "company" ? " (whole-company lens)" : ""}`, ""];
        if ((r.handlers || []).length) {
          out.push("DEAL BLOCKERS / OBJECTIONS (by accounts raising them):");
          for (const h of r.handlers) {
            out.push(`  • ${h.title}${h.account_count ? `  — ${h.account_count} account${h.account_count !== 1 ? "s" : ""}` : ""}` +
                     (h.objection_summary ? `\n      ${h.objection_summary}` : ""));
          }
          out.push("");
        }
        if ((r.themes || []).length) {
          out.push("SIGNALS / THEMES for this seat:");
          for (const t of r.themes) out.push(`  • ${t.title}${t.takeaway ? ` — ${t.takeaway}` : ""}`);
        }
        if (!(r.handlers || []).length && !(r.themes || []).length) {
          out.push("Nothing distilled for this seat yet — run some ingest/backfill so the reporting has material.");
        }
        return { content: [{ type: "text", text: out.join("\n").trim() }] };
      }

      // Worklist response (scope.attention='mine') — the daily Studio surface.
      if (r.attention) {
        const out = [`WORKLIST · ${r.scope === "member" ? "your book" : "whole workspace"}`, ""];
        const mt = r.upcoming_meetings || [], fu = r.follow_ups || [], af = r.accounts_to_focus || [];
        if (mt.length) { out.push("UPCOMING MEETINGS:"); for (const m of mt) out.push(`  • ${m.account || "(unknown)"}${m.when ? `  — ${m.when}` : ""}`); out.push(""); }
        if (fu.length) { out.push("FOLLOW UP ON:"); for (const i of fu) out.push(`  • ${i.title}${i.account ? `  (${i.account})` : ""}${i.due ? ` — ${i.due}` : ""}`); out.push(""); }
        if (af.length) { out.push("ACCOUNTS TO FOCUS ON:"); for (const f of af) out.push(`  • ${f.account || "(account)"}${f.flag_type ? `  [${f.flag_type}]` : ""}${f.reason ? ` — ${f.reason}` : ""}`); }
        if (!mt.length && !fu.length && !af.length) out.push("Nothing on your worklist right now — nothing scheduled, owed, or flagged. Run some ingest/backfill if this looks empty on a live workspace.");
        return { content: [{ type: "text", text: out.join("\n").trim() }] };
      }

      const head = `${r.matched} match${r.matched !== 1 ? "es" : ""}` +
                   (r.sampled ? ` (showing ${r.returned})` : "") +
                   (r.corpus === "facts" ? " · facts" : r.return === "entities" ? " · grouped by entity" : "");
      const roll = Object.entries(r.rollups?.by_type ?? {})
        .map(([t, n]) => `${n}× ${fmtType(t)}`).join(" · ");
      const lines = [head, roll].filter(Boolean);
      if (r.rollups?.by_value && Object.keys(r.rollups.by_value).length) {
        lines.push("BY VALUE: " + Object.entries(r.rollups.by_value).map(([v, n]) => `${v}: ${n}`).join(", "));
      }
      lines.push("");
      for (const it of r.items ?? []) {
        if (r.corpus === "facts") {
          lines.push(`  ${it.entity_name ?? it.entity_id}  [${it.category}] ${it.content}` +
                     (it.date ? `  [${relAge(it.date)}]` : "") +
                     (it.similarity != null ? `  (${it.similarity})` : ""));
        } else if (r.return === "entities") {
          lines.push(`  ${it.entity_name ?? it.entity_id}  ` +
                     `(${it.matches} match${it.matches !== 1 ? "es" : ""}, last ${whenLabel(it.most_recent_type, it.most_recent_at)})` +
                     (it.most_recent_value != null ? `  → ${fmtVal(it.most_recent_value)}` : "") +
                     (it.most_recent_summary ? `\n      ${it.most_recent_summary}` : ""));
        } else {
          lines.push(`  ${whenLabel(it.type, it.when)}  ${it.entity_name ?? it.entity_id}  ` +
                     `${fmtType(it.type)}${it.summary ? `: ${it.summary}` : ""}`);
        }
      }
      return { content: [{ type: "text", text: lines.join("\n").trim() }] };
    }
  );

  // ===========================================================================
  // TOOL: score  —  POST /v2/score
  // The thin scoring verb an external list (spreadsheet, Clay column, agent)
  // calls to get Root's judgment on a row and have it land in the graph. The
  // list stays wherever the user built it; Root owns the score. Read-mostly:
  // returns the live ICP fit + intent, bootstrap-staking a known-but-unscored
  // row on demand. Cheaper and leaner than context on purpose.
  // ===========================================================================
  const scoreOne = (r) => {
    if (!r.resolved) {
      if (r.reason === "ambiguous") {
        const names = (r.candidates || []).map(c => c.name || c.entity_id).join(", ");
        return `ambiguous — several people match${names ? `: ${names}` : ""}. Score by email or LinkedIn URL instead.`;
      }
      return "not in the graph yet — pass the lead's `attributes` (title, company, keywords) to score it inline, or enrich the account first.";
    }
    const layers = r.layered && r.layered.layers ? r.layered.layers : {};
    const layerLine = Object.keys(layers).length ? `\n    layers: ${Object.entries(layers).map(([k, v]) => `${k} ${v}`).join(" · ")}` : "";
    const work = (r.layered && r.layered.missing && r.layered.missing.length)
      ? `\n    unknown: ${r.layered.missing.join(", ")} — ${r.layered.play || "enrich to resolve"}` : "";
    if (!r.scored) {
      // 'partial' — Fit/Pain resolved live (not staked). Show what we know + the worklist.
      if (Object.keys(layers).length) return `partial fit${layerLine}${work}`;
      return `known, but awaiting enrichment — no scoreable claims yet (${r.entity_id}).`;
    }
    const tier = (r.icp.tier || "").replace(/_/g, " ") || "untiered";
    const inline = r.source === "inline" ? " · scored inline (not in the graph)" : "";
    return `ICP ${r.icp.score}/100 (${tier})${r.icp.fit ? " ✓fit" : ""} · intent ${r.intent.score}/100 ${r.intent.band}${inline}` +
           layerLine + work + (r.icp.reason ? `\n    ${r.icp.reason}` : "");
  };
  tool(
    "score",
    "Score a lead against our live ICP model and intent axis, and write the judgment into the graph so " +
    "every other agent reads the same number. This is for scoring a list the user built ELSEWHERE (a " +
    "Google Sheet, a Clay column, a CRM export): the list stays where it is, Root returns the score. " +
    "Give an email, domain, LinkedIn URL, or entity UUID (or up to 100 at once via `identifiers`). " +
    "Returns ICP fit 0-100 + tier (tier_1/2/3/not_icp, which drives the play), decaying intent " +
    "0-100 + band, AND the LAYERED read: layers {fit,pain,intent,ability} with a `missing` worklist " +
    "(what's still unknown — unknown is never 0) and a suggested `play`. It reads the live score " +
    "(staking one on demand for a known-but-unscored account); the score keeps evolving afterwards. " +
    "COLD LEAD not in Root? Pass `attributes` (title, company, keywords/headline) and it's scored " +
    "INLINE against the model — Fit/Pain resolve from what you have, nothing is written. For a whole " +
    "EXTERNAL list, pass `leads` (up to 1000 attribute objects) — all scored inline in one call, model " +
    "loaded once, nothing written — so you can triage a big list before deciding what to bring in. Only " +
    "a bare identifier with no attributes and no graph record comes back `unknown_identifier`. " +
    "BRING YOUR OWN SCORER: when the workspace scores with its own system (whoami / GET /v2/icp/scorer says " +
    "'external'; the API plan does by default), pass `scorer` (your model's name) and `scores` " +
    "[{identifier, score 0-100, tier?, reason?}] to WRITE your scores onto the record instead. They become " +
    "the fit every other agent reads, and Root grades them against won/lost.",
    {
      identifier: z.string().optional().describe("One lead — an email, domain, LinkedIn URL, or entity UUID."),
      identifiers: z.array(z.string()).optional().describe("A batch of graph leads (max 100 per call; loop for a larger list)."),
      attributes: z.record(z.any()).optional().describe("For a COLD lead NOT in Root: its attributes from LinkedIn/a list — { job_title, seniority, company_type, industry, employee_count, keywords or headline, location }. Scored inline against the model; nothing is written. Use when the identifier isn't in the graph yet, or pass on its own with no identifier."),
      leads: z.array(z.record(z.any())).optional().describe("An EXTERNAL cold list scored inline in one call (up to 1000): each item is an attributes object { job_title, company_type, keywords|headline, ... }, optionally with a `ref` echoed back. Nothing is written to the graph. Use to triage a big list before deciding which accounts to bring in."),
      intent: z.string().optional().describe("Optional hint about why you're scoring. Currently ignored; it does not change the score."),
      scorer: z.string().optional().describe("With `scores`: the name of YOUR scoring model, e.g. 'acme-v3' (letters, digits, . _ - /). Stamped on each score."),
      scores: z.array(z.object({
        identifier: z.string().describe("email, domain, LinkedIn URL, or entity UUID of an account already in Root"),
        score: z.number().min(0).max(100).describe("your 0-100 fit score"),
        tier: z.enum(["tier_1", "tier_2", "tier_3", "not_icp"]).optional().describe("your tier; omitted, it is derived from the workspace's tier bands"),
        reason: z.string().optional().describe("one line on why — shows on the record and in the score trail"),
      })).optional().describe("WRITE scores from your own scorer (up to 500). Needs `scorer`, and a workspace that scores for itself."),
    },
    async ({ identifier, identifiers, intent, attributes, leads, scorer, scores }) => {
      if (Array.isArray(scores) && scores.length) {
        const r = await post("/v2/scores", { scorer, scores });
        if (r.error === "scorer_not_external") {
          return { content: [{ type: "text", text:
            "Not written: this workspace is scored by Root's own model. Switching it to your own scorer is an operator " +
            "decision (PUT /v2/icp/scorer { scorer: 'external' }); ask before doing it." }] };
        }
        if (r.error) return { content: [{ type: "text", text: `Not written: ${r.error}${r.hint ? ` — ${r.hint}` : ""}` }] };
        const rows = r.results || [];
        const ok = rows.filter(x => x.resolved && !x.error);
        const missed = rows.filter(x => !x.resolved || x.error);
        const lines = [`Wrote ${ok.length}/${rows.length} scores from ${r.scorer}.`];
        for (const x of missed.slice(0, 20)) lines.push(`  ${x.identifier ?? "(no identifier)"} — ${x.error || x.reason}`);
        if (missed.some(x => x.reason === "unknown_identifier")) lines.push("Unknown identifiers are not in Root yet: record them first, then score.");
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      if (Array.isArray(leads) && leads.length) {
        const r = await post("/v2/score", { leads });
        const rows = r.results || [];
        const scored = rows.filter(x => x.scored);
        const byTier = {};
        for (const x of scored) { const t = (x.icp?.tier || "untiered").replace(/_/g, " "); byTier[t] = (byTier[t] || 0) + 1; }
        const dist = Object.entries(byTier).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(" · ") || "none";
        return { content: [{ type: "text", text: `Scored ${scored.length}/${rows.length} inline (nothing written). Tiers: ${dist}` }] };
      }
      if (Array.isArray(identifiers) && identifiers.length) {
        const r = await post("/v2/score", { identifiers, intent });
        const lines = (r.results || []).map(x => `  ${x.identifier} — ${scoreOne(x)}`);
        const scored = (r.results || []).filter(x => x.scored).length;
        return { content: [{ type: "text", text: `Scored ${scored}/${(r.results || []).length}:\n${lines.join("\n")}` }] };
      }
      const r = await post("/v2/score", { identifier, intent, attributes });
      return { content: [{ type: "text", text: `${identifier || "cold lead"} — ${scoreOne(r)}` }] };
    }
  );









  // (Retired 2026-08-22) propose_vault_file — the agent no longer authors files into a
  // member's personal vault. The vault surface is now the Sync page only (connect a repo);
  // Root auto-pushes account/people EVIDENCE to `root/` in that repo, and agent-authored
  // knowledge lives Root-side (save_note on the account record), not as approval-gated files.
  // The inbox approval flow was retired with it. See AIOS decisions/log.md 2026-08-22.


















  // ===========================================================================
  // Public-API parity (2026-09-30). Each documented door of the public API has its own tool:
  // the people / accounts / deals lists (find), attention, the Insights board, notes and one-person
  // enrichment. Thin clients of the same /v2 routes the API documents.
  // ===========================================================================

  // ===========================================================================
  // TOOL: find  —  GET /v2/people · GET /v2/accounts · GET /v2/deals
  // The three lists, one tool. Each list honours its own filters; buildFindQuery checks them
  // here so a wrong one comes back as a sentence, not a raw 400.
  // ===========================================================================
  tool(
    "find",
    "FIND people, accounts or deals by filter: the lists, not one record. Pick `kind`, then filter and sort. " +
    "Examples:\n" +
    "  • deals closing this month → { kind: 'deals', filters: { status: 'open', closing_within_days: 30 }, sort: 'close_date' }\n" +
    "  • deals most likely to win → { kind: 'deals', filters: { status: 'open' }, sort: 'win_probability' }\n" +
    "  • ICP-fit accounts gone quiet → { kind: 'accounts', filters: { icp_fit: true, last_activity_before: '30d' } }\n" +
    "  • accounts most likely to close → { kind: 'accounts', sort: 'win_chance' }\n" +
    "  • who at acme.com → { kind: 'people', filters: { account: 'acme.com' } }\n" +
    "  • do we have sarah@acme.com → { kind: 'people', filters: { email: 'sarah@acme.com' } }\n" +
    "FILTERS BY KIND (anything else is refused with the reason):\n" +
    "  people: stage, source, status, has_email, has_linkedin, email, linkedin_url, icp_fit, min_icp_score, " +
    "last_activity_before/after, account, include_all (also cold leads; then only stage, email, has_email, icp_fit, " +
    "min_icp_score, last_activity_*, account). Sorts: last_activity, last_activity_asc, icp_score, icp_score_asc, recently_added.\n" +
    "  accounts: stage, icp_fit, min_icp_score, owner, country, has_open_deal, last_activity_before/after, include_all " +
    "(skip the list window). Sorts: last_activity, icp_score, pipeline_value, health, win_chance (only accounts with an open deal, max 50).\n" +
    "  deals: account, pipeline (id from the CRM), status (open|won|lost), stage, owner, closing_within_days, min_amount, " +
    "implied. No text search. Sorts: last_activity, close_date, amount, win_probability.\n" +
    "Stages are canonical: identified, connected, interested, meeting_booked, discovery, demo, negotiation, closed_won, " +
    "closed_lost, disqualified, churned. A deal with `implied` is an account with no CRM deal (id implied:<account_id>). " +
    "Open one row with context { focus: <its id> } — that works for people, accounts and deals.\n" +
    "OUTLOOK (deal health and how likely a deal is to close, with the reasons): { kind: 'outlook' } ranks the open deals most " +
    "likely to close within `within_days` (default 30), each with its odds, health and what moved them; " +
    "{ kind: 'outlook', filters: { account } } judges one deal: health with its signals, odds overall, within N and 90 days, the " +
    "stage-only baseline, and every fact pushing the odds. 'unknown' within N days means no closed deals to judge timing on: " +
    "say so, never 0%. Until there are enough won and lost deals the odds come back as a RANK with what helps and hurts and " +
    "NO percentage: say it that way, never turn it into a percentage or a forecast.",
    {
      kind: z.enum(["people", "accounts", "deals", "outlook"]).describe("Which list; outlook for deal health and odds to close."),
      within_days: z.number().optional().describe("outlook: the window for 'likely to close within N days'. Default 30."),
      search: z.string().optional().describe("people: name, email, company or LinkedIn contains. accounts: name, domain or email contains. Not for deals."),
      filters: z.object({
        stage: z.string().optional().describe("Canonical stage, e.g. demo, negotiation, closed_won. people/accounts/deals."),
        icp_fit: z.boolean().optional().describe("ICP score >= 70 (true) or not (false). people/accounts."),
        min_icp_score: z.number().optional().describe("0-100. people/accounts."),
        last_activity_before: z.string().optional().describe("Gone quiet: no activity in this long, e.g. '30d', '12h' (includes never active). people/accounts."),
        last_activity_after: z.string().optional().describe("Active within this long, e.g. '7d'. people/accounts."),
        account: z.string().optional().describe("One account: domain, entity UUID, email or name. people/deals/outlook."),
        owner: z.string().optional().describe("CRM owner email (or name). accounts/deals."),
        country: z.string().optional().describe("Exact country. accounts."),
        has_open_deal: z.boolean().optional().describe("accounts."),
        include_all: z.boolean().optional().describe("people: everyone incl. cold leads (fewer filters). accounts: skip the list window (by default: an open or won deal, a recent loss, or recent activity)."),
        status: z.string().optional().describe("deals: open | won | lost. people: record status, e.g. active."),
        pipeline: z.string().optional().describe("CRM pipeline id. deals."),
        closing_within_days: z.number().optional().describe("Open deals whose close date is between today and N days out. deals."),
        min_amount: z.number().optional().describe("Amount at least this (deals without an amount drop out). deals."),
        implied: z.boolean().optional().describe("true = only implied deals, false = only CRM deals. deals."),
        source: z.string().optional().describe("Where the person came from, e.g. hubspot, linkedin, gmail, manual. people."),
        has_email: z.boolean().optional().describe("people."),
        has_linkedin: z.boolean().optional().describe("people."),
        email: z.string().optional().describe("Exact email lookup. people."),
        linkedin_url: z.string().optional().describe("Exact LinkedIn URL lookup. people."),
      }).optional().describe("Only the filters the chosen kind supports (see the description)."),
      sort: z.enum(["last_activity", "last_activity_asc", "icp_score", "icp_score_asc", "recently_added",
        "pipeline_value", "health", "win_chance", "close_date", "amount", "win_probability"]).optional()
        .describe("Default last_activity (newest first). Each kind has its own set (see the description)."),
      limit: z.number().optional().describe("Page size (default 50 for accounts/deals, 100 for people)."),
      offset: z.number().optional().describe("Rows to skip, for paging."),
    },
    async (args) => {
      // Deal outlook, once its own tool deals (GET-1712).
      if (args.kind === "outlook") return handlerOf("deals")({ account: args.filters?.account, within_days: args.within_days, limit: args.limit });
      const built = buildFindQuery(args);
      if (built.error) return { content: [{ type: "text", text: `Not run: ${built.error}` }], isError: true };
      const r = await get(built.path, built.query);
      const rows = r[args.kind] ?? [];
      const noun = args.kind === "people" ? (rows.length === 1 ? "person" : "people")
        : args.kind === "accounts" ? (rows.length === 1 ? "account" : "accounts") : (rows.length === 1 ? "deal" : "deals");
      const head = `${rows.length} ${noun}` + (r.offset ? ` (from ${r.offset})` : "") +
        (args.sort ? ` · sorted by ${args.sort}` : "") +
        (r.has_more ? ` · more available, page with offset ${(r.offset ?? 0) + rows.length}` : "");
      const line = args.kind === "people" ? personLine : args.kind === "accounts" ? accountLine : dealLine;
      const lines = [head, ...rows.map(line)];
      if (!rows.length) lines.push("Nothing matches those filters.");
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );
  // The attention read, folded in from the `priorities` tool (GET-1498) and served as
  // inbox { action: "attention" }. Kept whole, so it answers exactly as it did.
  const attention = async ({ limit }) => {
      const r = await get("/v2/attention", limit ? { limit } : undefined);
      const items = r.items ?? [];
      const m = r.meta ?? {};
      const lines = [`${items.length} item${items.length === 1 ? "" : "s"} · ` +
        `${m.going_dark ?? 0} going dark · ${m.decayed_facts ?? 0} decayed · ${m.upcoming_meetings ?? 0} meetings · ` +
        `${m.open_commitments ?? 0} commitments · ${m.hot_intent ?? 0} hot intent · ${m.flags ?? 0} flags`];
      items.forEach((it, i) => {
        const when = it.when ? ` · ${fmtWhen(it.when)}` : "";
        lines.push(`${i + 1}. [${String(it.kind || "").replace(/_/g, " ")}] ${it.entity_name ?? "(unnamed)"} [${it.entity_id}]${when}`);
        lines.push(`   ${it.what}`);
        if (it.suggested_action) lines.push(`   → ${it.suggested_action}`);
        if (it.task_id) lines.push(`   task: ${it.task_id}`);
        if (it.source) lines.push(`   source: ${it.source}`);
      });
      if (!items.length) lines.push("Nothing needs attention right now.");
      return { content: [{ type: "text", text: lines.join("\n") }] };
  };

  // ===========================================================================
  // TOOL: inbox  —  GET /v2/inbox · POST /v2/inbox/:id/:action  (GET-1399)
  // The Inbox: who to go back to, and why, on accounts already in the graph. Its own door because
  // it is a list people work through and close (Done, Not relevant), shared with the app. The wider
  // "what needs attention" read, once the `priorities` tool, is its 'attention' action (GET-1498).
  // ===========================================================================
  tool(
    "inbox",
    "The INBOX: the people worth going back to today, and why, on accounts already in the graph (never " +
    "new prospects). Each row is one reason to write now, never just silence: 'Owes reply' (they wrote " +
    "last or booked a call and nobody answered for 2 to 60 days), 'Follow-up due' (a dated promise from a " +
    "call or email has come due), 'Signal' (a buying, expansion, competitor or churn signal on the account) " +
    "or 'Stalled' (an open deal nobody has worked for 9+ days, with the person last talked to there). One " +
    "row per company, in that order; fit orders rows within a kind. " +
    "action 'list' (default) returns the open rows, best first, each with an id, the ICP score, the " +
    "person, the account, the deal and the last conversation. To write to someone, read them with " +
    "`context` and draft in the user's voice. action 'done' when the user reached out; 'dismiss' when " +
    "they say it is not relevant. Both stick in the app too, until there is new activity.\n" +
    "action 'attention' is the wider read, once its own tool: what needs attention NOW, " +
    "workspace-wide and ranked, beyond the people to write to — accounts going dark, key facts that have " +
    "decayed, upcoming meetings, open commitments, hot intent and flags, each with the account, what " +
    "happened, a suggested action and where it came from. Use it for 'what should I do today', 'who's gone " +
    "quiet', 'what did I promise'. Open commitments carry a task id: when the user says one is done, close " +
    "it with `tasks` (action 'done') so it leaves every worklist. A member key sees its own book.",
    {
      action: z.enum(["list", "attention", "done", "dismiss", "reopen"]).optional().describe("list (default), attention, done, dismiss or reopen."),
      kind: z.enum(["reply", "followup", "signal", "stalled"]).optional().describe("list only: one kind of signal."),
      limit: z.number().optional().describe("list only: how many rows (default 25, max 200)."),
      ids: z.array(z.string()).optional().describe("done / dismiss / reopen: the row ids from 'list'."),
    },
    async ({ action = "list", kind, limit, ids }) => {
      if (action === "attention") return attention({ limit });
      if (action !== "list") {
        if (!ids?.length) return { isError: true, content: [{ type: "text", text: `Pass the row ids to mark ${action}.` }] };
        const out = [];
        for (const id of ids) {
          try { await post(`/v2/inbox/${encodeURIComponent(id)}/${action}`, {}); out.push(`${id}: ${action}`); }
          catch (e) { out.push(`${id}: failed (${e?.message ?? "error"})`); }
        }
        return { content: [{ type: "text", text: out.join("\n") }] };
      }
      const params = { limit: limit ?? 25, ...(kind ? { kind } : {}) };
      const r = await get("/v2/inbox", params);
      const items = r.items ?? [];
      if (!items.length) return { content: [{ type: "text", text: "Nobody to go back to right now." }] };
      const lines = [`${items.length} to go back to`];
      items.forEach((it, i) => {
        const who = [it.person?.name, it.account?.name].filter(Boolean).join(" at ") || "(unnamed)";
        lines.push(`${i + 1}. [${it.label}] ${who} · ${it.signal}${it.icp ? ` · ICP ${it.icp.score}` : ""}`);
        if (it.icp?.reason) lines.push(`   fit: ${it.icp.reason}`);
        if (it.deal?.name) lines.push(`   deal: ${it.deal.name}${it.deal.value ? ` · ${it.deal.value}` : ""}${it.deal.stage ? ` · ${it.deal.stage}` : ""}`);
        if (it.person?.email) lines.push(`   email: ${it.person.email}`);
        const focus = it.person?.id ?? it.account?.id;
        if (focus) lines.push(`   focus: ${focus}`);
        lines.push(`   id: ${it.id}`);
      });
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // TOOL: brain  —  /v2/gtm-brain (GET-1400; markdown files since GET-1410)
  // The GTM Brain: what the company knows about its market, ICP, personas, messaging, objections and
  // the answers that work, competitors, as markdown files under brain/ that link to each other.
  // BRAIN.md is the root every agent reads first. Its own door because it is company level and changes
  // only through suggested diffs a person accepts: `record` appends observations about accounts,
  // Documents are kept on the record itself.
  // ===========================================================================
  const BRAIN_FOLDERS = ["icp", "personas", "products", "competitors", "objections"];
  const OLD_SECTIONS = ["market", "personas", "pillars", "objections", "competitors", "signals", "keywords", "voice", "company", "value-prop", "how-we-sell", "icp", "messaging", "instructions", "products"];
  const fileLine = (f) => [f.title, `[${f.path}]`, f.evidence_line ? `(${f.evidence_line})` : null].filter(Boolean).join(" ");
  const diffText = (d) => (d ?? []).map((x) => (x.op === "…" ? `  … ${x.count} unchanged` : `${x.op === "=" ? " " : x.op} ${x.text}`)).join("\n");
  tool(
    "brain",
    "The GTM BRAIN: the company's own go-to-market knowledge as markdown files under brain/, company wide " +
    "(never one account's: that is context). READ IT FIRST before any outbound, messaging, positioning or " +
    "ICP work. action 'read' (default): brain/BRAIN.md (how the brain is organised, the rules every agent follows " +
    "for the team, and the map of every file), your user's own instructions (brain/people/<name>.md, only theirs), " +
    "then the files at the top, one document each: COMPANY.md (who we are, what we offer), VALUE-PROP.md (what we sell: " +
    "Pillars, Proof points, Use cases), HOW-WE-SELL.md (motions, process, pricing approach), VOICE.md (how we sound), " +
    "MARKET.md (what's shifting, Keywords, Signals); and folders, one file per thing: icp/ (one per segment; " +
    "icp/core.md is the ICP scoring reads), personas/, products/ (one per offering: its use cases and a '### ' block per capability with " +
    "Solves, Outcome, Proof, Feature), competitors/, objections/ (with the answer that works). FOLLOW THE LINKS: files link to each " +
    "other (a persona to the objections it raises and the competitors it compares, a competitor to the objections it " +
    "causes, an objection to its proof points in VALUE-PROP.md, a pillar to the capability in products/ that answers it): 'file' { path } returns the text, its links, and what links to it (backlinks). 'list' { folder }, " +
    "'search' { q }, 'proposals' (suggested diffs waiting). CHANGES ARE SUGGESTED, never written silently: " +
    "'propose' { path or section+title, body?, fields?, links?, evidence, reason } suggests a diff to that file (a new " +
    "file when there is none). ONE FILE PER UNDERLYING THING: before a new objection, competitor or persona, 'search' or 'list' the folder; " +
    "the same thing in other words goes INTO its file (propose with its path; the buyer's words as a quote, the phrasing under fields " +
    "phrasings for an objection, aliases for a competitor, titles for a persona). Name objections by their theme ('Price', 'Data privacy', " +
    "'No proof yet', 'We can do this with tools we have'), never by one buyer's sentence. The brain checks too: a new file that means the same " +
    "as an existing one is added to that file instead. fields add lines that end with their source and date; links add [label](relative.md) " +
    "lines under Related; 'propose' { path, text } suggests a whole new text. Evidence is required: quotes (about 25 " +
    "words, each with a label like 'Dana Whitlow, call, 4 Nov'), source URLs, accounts or counts; only from business " +
    "conversations with buyers or public sources, never from a private or internal conversation. When the user " +
    "corrects how you work for the team, propose it as a rule: { path: 'brain/BRAIN.md', text }. 'accept' / 'dismiss' " +
    "{ ids } decide suggestions when the user says so. 'write' { path, text } writes a file directly (admins only; " +
    "prefer propose; your user's own instructions file is always theirs to write). 'move' { path, to } renames a file " +
    "and rewrites every link to it (admins). 'archive' { paths, reason }: suggest taking files out (wrong or stale, e.g. research on another company); the user accepts it, the files are kept and can be restored. 'tidy' { folder? , preview? }: find files that are the same thing said in other words " +
    "and suggest merging each group into one file named by its theme; accepting a merge archives the others and rewrites links. SETUP (one time, when the brain is empty or the user asks): action " +
    "'setup' { website?, name? } sets the company website when you send it (ask the user for it first) and returns the research plan (seven steps: company, icp, competitors, stack, voice, keywords, signals); " +
    "propose each item with `step` and its source URLs, then 'setup' { step, status: 'done' | 'skipped' }. 'learn': " +
    "run the learning loops now: check Intelligence's evidence (shared buyer calls and emails, closed deals) for suggested diffs; it runs daily by itself. " +
    "ICP SCORING: 'set_icp' { body_md } writes (or replaces) the ICP as markdown with its scoring rules (how the score works, the buyer, " +
    "personas, firmographics, signals, hard disqualifiers; admins). Read the current ICP first; the result says whether the scoring model was rebuilt. " +
    "RULES: 'rules' holds the user's own rules for their deals, said once (\"a dated next step within 48 hours of every meeting\"). " +
    "rule_action 'add' { statement, check?, hours?, days?, weight? }: with a check (next_step_after_meeting, reply_to_buyer_email: hours; " +
    "stage_without_meeting: days) Root holds them to it and a broken rule opens a flag and a task; with none it is guidance you apply " +
    "yourself (say so). 'list' (default), 'checks', and 'pause' / 'resume' / 'remove' { id }.",
    {
      action: z.enum(["read", "list", "file", "search", "proposals", "propose", "accept", "dismiss", "write", "move", "archive", "setup", "learn", "tidy", "set_icp", "rules"]).optional().describe("read (default)."),
      body_md: z.string().optional().describe("set_icp: the full ICP as markdown, the buyer definition and the scoring rules."),
      rule_action: z.enum(["list", "add", "pause", "resume", "remove", "checks"]).optional().describe("rules: list (default), add, pause, resume, remove, checks."),
      statement: z.string().optional().describe("rules add: the rule in the user's words."),
      check: z.enum(["next_step_after_meeting", "reply_to_buyer_email", "stage_without_meeting"]).optional().describe("rules add: the check it maps onto. Omit for guidance."),
      hours: z.number().optional().describe("rules add: the window in hours."),
      days: z.number().optional().describe("rules add: the window in days (stage_without_meeting)."),
      weight: z.enum(["low", "normal", "high"]).optional().describe("rules add: how hard a broken rule pushes the account up."),
      id: z.string().optional().describe("rules pause/resume/remove: the rule id from list."),
      path: z.string().optional().describe("file / propose / write / move: the file, e.g. brain/competitors/attio.md (brain/ may be left out)."),
      to: z.string().optional().describe("move: the new path."),
      paths: z.array(z.string()).optional().describe("archive: the files to take out."),
      folder: z.enum(BRAIN_FOLDERS).optional().describe("list / proposals / tidy: one folder."),
      preview: z.boolean().optional().describe("tidy: show the groups it would merge without suggesting anything."),
      text: z.string().optional().describe("write / propose: the file's whole new text (markdown with its front matter)."),
      step: z.enum(["company", "icp", "competitors", "stack", "voice", "keywords", "signals"]).optional().describe("setup: the step to mark; propose: the setup step this is for."),
      status: z.enum(["done", "skipped"]).optional().describe("setup: mark `step` done or skipped."),
      website: z.string().optional().describe("setup: the company website, asked from the user at the start of onboarding (e.g. harborline.example). Admins only."),
      name: z.string().optional().describe("setup: the company name, with website."),
      q: z.string().optional().describe("search: what to look for."),
      ids: z.array(z.string()).optional().describe("accept / dismiss: suggestion ids from 'proposals'."),
      section: z.enum(OLD_SECTIONS).optional().describe("propose without a path: where it goes. A file in a folder: personas, objections, competitors, icp, products. A block: pillars (VALUE-PROP.md), keywords and signals (MARKET.md), voice (VOICE.md). A top file or a section of it: company, value-prop, how-we-sell, market (title Overview for MARKET.md, Ideal customer profile for icp/core.md)."),
      block: z.string().optional().describe("propose with a products file's path: the capability (its ### block) the change is to, e.g. { path: 'brain/products/lumen-pulse.md', block: 'Live pipeline review', fields: { solves[], outcome, proof[], feature } }."),
      title: z.string().optional().describe("propose: the file's title (a persona, a competitor, an objection named by its theme like 'Price' or 'Data privacy', an ICP segment), a block's title (a pillar, keyword, signal or voice rule), or the section of a top file it goes into (e.g. section how-we-sell, title Pricing approach)."),
      body: z.string().optional().describe("propose: a new file's opening text, markdown. Short and plain."),
      fields: z.record(z.any()).optional().describe("propose: the kind's fields, e.g. personas { role, titles[], responsibilities[], problems[], how_they_buy, words[] }; objections { response, status: proven|hunch, raised, trend, phrasings[] (the ways buyers say it) }; competitors { mentions, how_we_win, aliases[] (other names) }; signals { type, look_for[], why }; voice { do[], dont[], phrases[] }; pillars { pain, value, for[], proof[], capability (a link or path to it, e.g. products/lumen-pulse.md#live-pipeline-review), outcome }; products { use_cases[] }; a capability (with block) { solves[] (pillar paths or titles), outcome, proof[], feature }."),
      links: z.array(z.object({ path: z.string(), label: z.string().optional() })).optional().describe("propose: other brain files this one relates to (each becomes a link under Related)."),
      evidence: z.object({
        quotes: z.array(z.object({ text: z.string(), label: z.string().optional(), account: z.string().optional(), ref: z.string().optional() })).optional(),
        sources: z.array(z.object({ url: z.string().optional(), title: z.string().optional() })).optional(),
        accounts: z.array(z.string()).optional(),
        counts: z.record(z.number()).optional(),
        note: z.string().optional(),
      }).optional().describe("propose: what backs it. At least one quote, source, account or count."),
      reason: z.string().optional().describe("propose / archive: one line on why, e.g. 'Named in 3 calls this month'."),
    },
    async ({ action = "read", path, paths, to, folder, text, q, ids, section, block, title, body, fields, links, evidence, reason, step, status, preview, body_md, rule_action, statement, check, hours, days, weight, id, website, name }) => {
      // The ICP and the user's rules, once tools of their own (GET-1712).
      if (action === "set_icp") {
        if (!body_md?.trim()) return { isError: true, content: [{ type: "text", text: "Pass `body_md`: the full ICP as markdown." }] };
        return handlerOf("set_icp")({ body_md });
      }
      if (action === "rules") return handlerOf("rules")({ action: rule_action, statement, check, hours, days, weight, id });
      if (action === "tidy") {
        const r = await post("/v2/gtm-brain/tidy", { ...(folder ? { folder } : {}), ...(preview ? { preview: true } : {}) });
        const lines = [];
        for (const f of r.folders ?? []) for (const g of f.groups ?? []) {
          lines.push(`- ${f.folder}: "${g.title}" ← ${[g.target, ...(g.sources ?? [])].map((x) => x.replace(/^brain\//, "")).join(" + ")}${g.why ? ` (${g.why})` : ""}${g.skipped ? ` · not suggested: ${g.skipped === "open_suggestion" ? "decide the open suggestion on it first" : g.skipped}` : g.proposal_id ? `\n  id: ${g.proposal_id}` : ""}`);
        }
        const head = !lines.length ? "No near-duplicates: every file is its own thing." : preview ? `${lines.length} group${lines.length === 1 ? "" : "s"} would be merged:` : `${r.suggested} suggested merge${r.suggested === 1 ? "" : "s"} for the user to accept in the GTM Brain:`;
        const rel = (r.related ?? []).filter((x) => !x.linked).map((x) => `- related, not linked: ${x.a} ↔ ${x.b}`);
        return { content: [{ type: "text", text: [head, ...lines, ...(rel.length ? ["", ...rel] : [])].join("\n") }] };
      }
      if (action === "setup") {
        const r = step && status
          ? await post(`/v2/gtm-brain/setup/steps/${encodeURIComponent(step)}`, { status })
          : await post("/v2/gtm-brain/setup", { ...(website ? { website } : {}), ...(name ? { name } : {}) });
        const left = (r.steps ?? []).filter((x) => !["done", "skipped"].includes(x.status)).length;
        const head = step && status ? `Marked ${step} ${status}. ${left ? `${left} step${left === 1 ? "" : "s"} left.` : "Setup finished: tell the user to review the suggested updates in the GTM Brain."}` : "";
        return { content: [{ type: "text", text: [head, r.text ?? ""].filter(Boolean).join("\n\n") }] };
      }
      if (action === "learn") {
        const r = await post("/v2/gtm-brain/learn", {});
        const rows = r.proposals ?? [];
        const head = r.proposed ? `${r.proposed} new suggested update${r.proposed === 1 ? "" : "s"} from the learning loops.` : "Nothing new from the learning loops.";
        return { content: [{ type: "text", text: [head, ...rows.slice(0, 15).map((p, i) => `${i + 1}. ${p.kind === "new" ? "New" : "Update"}: ${p.path ?? p.title}${p.reason ? ` · ${p.reason}` : ""}\n   id: ${p.id}`)].join("\n") }] };
      }
      if (action === "search") {
        if (!q) return { isError: true, content: [{ type: "text", text: "Pass q." }] };
        const r = await get("/v2/gtm-brain/search", { q });
        const rows = r.results ?? [];
        if (!rows.length) return { content: [{ type: "text", text: `Nothing in the brain says "${q}".` }] };
        return { content: [{ type: "text", text: rows.map((f, i) => `${i + 1}. ${fileLine(f)}${f.snippet ? `\n   ${f.snippet}` : ""}`).join("\n") }] };
      }
      if (action === "list") {
        const r = await get("/v2/gtm-brain/files", folder ? { folder } : {});
        const rows = r.files ?? [];
        if (!rows.length) return { content: [{ type: "text", text: folder ? `No files in brain/${folder} yet.` : "The brain has no files yet." }] };
        return { content: [{ type: "text", text: rows.map((f) => `- ${fileLine(f)}`).join("\n") }] };
      }
      if (action === "file") {
        if (!path) return { isError: true, content: [{ type: "text", text: "Pass the path, e.g. brain/competitors/attio.md." }] };
        const { file } = await get("/v2/gtm-brain/file", { path });
        const lines = [`# ${file.path}  (v${file.version}${file.updated ? `, updated ${file.updated}` : ""})`, "", file.body];
        if ((file.links ?? []).length) lines.push("", `Links to: ${file.links.map((l) => `${l.path}${l.exists === false ? " (not written yet)" : ""}`).join(", ")}`);
        if ((file.backlinks ?? []).length) lines.push(`Linked from: ${file.backlinks.map((b) => b.path).join(", ")}`);
        for (const p of file.proposals ?? []) lines.push("", `Suggested update waiting (id ${p.id})${p.reason ? `: ${p.reason}` : ""}\n${diffText(p.diff)}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      if (action === "proposals") {
        const r = await get("/v2/gtm-brain/proposals", { ...(folder ? { folder } : {}), ...(path ? { path } : {}) });
        const rows = r.proposals ?? [];
        if (!rows.length) return { content: [{ type: "text", text: "No suggested updates waiting." }] };
        return { content: [{ type: "text", text: [`${rows.length} suggested update${rows.length === 1 ? "" : "s"}`, ...rows.map((p, i) =>
          `${i + 1}. ${p.archive ? `Archive: ${p.archive.paths.join(", ")}` : `${p.kind === "new" ? "New" : "Update"}: ${p.path}`}${p.reason ? ` · ${p.reason}` : ""}${p.evidence_line ? ` (${p.evidence_line})` : ""}\n   id: ${p.id}\n${diffText(p.diff).split("\n").slice(0, 24).map((l) => `   ${l}`).join("\n")}`)].join("\n") }] };
      }
      if (action === "propose") {
        if (!path && !(section && title)) return { isError: true, content: [{ type: "text", text: "Pass path, or section and title." }] };
        const r = await post("/v2/gtm-brain/proposals", { path, section, title, ...(block ? { block } : {}), body, fields, links, evidence, reason, ...(text != null ? { replace: text } : {}), ...(step ? { step } : {}) });
        if (r.skipped) return { content: [{ type: "text", text: "The brain already says that. Nothing proposed." }] };
        // Setup research (with `step`) is written into the file directly (GET-1425).
        if (r.applied) return { content: [{ type: "text", text: `${r.created ? "Wrote" : "Updated"} ${r.file?.path ?? path} (from setup research). It is in the GTM Brain now.` }] };
        const p = r.proposal;
        const same = r.matched ? `Same as "${r.matched.title}" (${r.matched.path}), so it was added to that file instead of a new one. ` : "";
        return { content: [{ type: "text", text: `${same}${r.merged ? "Added to the suggested update for" : `Suggested ${p.kind === "new" ? "a new file" : "a change to"}`} ${p.path} (+${p.diff_stat?.added ?? 0} −${p.diff_stat?.removed ?? 0}). It shows in the GTM Brain for someone to accept.\nid: ${p.id}` }] };
      }
      if (action === "accept" || action === "dismiss") {
        if (!ids?.length) return { isError: true, content: [{ type: "text", text: `Pass the suggestion ids to ${action}.` }] };
        const out = [];
        for (const pid of ids) {
          try { const r = await post(`/v2/gtm-brain/proposals/${encodeURIComponent(pid)}/${action}`, {}); out.push(`${pid}: ${r.proposal?.status ?? action}${r.file ? ` (${r.file.path})` : ""}`); }
          catch (e) { out.push(`${pid}: failed (${e?.message ?? "error"})`); }
        }
        return { content: [{ type: "text", text: out.join("\n") }] };
      }
      if (action === "write") {
        if (!path || text == null) return { isError: true, content: [{ type: "text", text: "Pass path and text." }] };
        const w = await put("/v2/gtm-brain/file", { path, text });
        if (w.matched) return { content: [{ type: "text", text: `Not a new file: it is the same as "${w.matched.title}" (${w.matched.path}). ${w.proposal ? `Suggested adding it there (id ${w.proposal.id}).` : "That file already says it."}` }] };
        return { content: [{ type: "text", text: `Saved ${w.file.path}.` }] };
      }
      if (action === "archive") {
        const list = paths?.length ? paths : path ? [path] : [];
        if (!list.length || !reason) return { isError: true, content: [{ type: "text", text: "Pass paths (or path) and reason." }] };
        const r = await post("/v2/gtm-brain/proposals", { kind: "archive", paths: list, reason });
        const out = (r.left_out ?? []).map((x) => `- not included: ${x.path} (${x.why.replace(/_/g, " ")})`);
        if (r.skipped) return { content: [{ type: "text", text: ["Nothing suggested.", ...out].join("\n") }] };
        const n = r.proposal?.archive?.paths?.length ?? list.length;
        return { content: [{ type: "text", text: [`Suggested archiving ${n} file${n === 1 ? "" : "s"}. The user accepts it in the GTM Brain; archived files are kept and can be restored.\nid: ${r.proposal?.id}`, ...out].join("\n") }] };
      }
      if (action === "move") {
        if (!path || !to) return { isError: true, content: [{ type: "text", text: "Pass path and to." }] };
        const r = await post("/v2/gtm-brain/file/move", { from: path, to });
        return { content: [{ type: "text", text: `Moved to ${r.path}; ${r.links_fixed} file${r.links_fixed === 1 ? "" : "s"} linking to it updated.` }] };
      }
      const r = await get("/v2/gtm-brain", {});
      const waiting = (r.folders ?? []).reduce((n, f) => n + (f.proposed ?? 0), 0) + (r.files ?? []).reduce((n, f) => n + (f.proposed ?? 0), 0);
      const empty = (r.folders ?? []).every((f) => !f.count) && !(r.files ?? []).some((f) => f.id);
      const head = empty
        ? "The GTM Brain is empty. Set it up first: brain { action: 'setup' } returns the research plan."
        : `GTM Brain${waiting ? ` · ${waiting} suggested update${waiting === 1 ? "" : "s"} waiting (action 'proposals')` : ""}. Follow the links: brain { action: 'file', path }.`;
      const mine = r.personal_md ? `\n\n--- Your user's own instructions (${r.personal}) ---\n${r.personal_md}` : "";
      return { content: [{ type: "text", text: `${head}\n\n${r.text ?? ""}${mine}` }] };
    }
  );

  // ===========================================================================
  // TOOL: tasks  —  GET /v2/action-items · POST /v2/action-items/status
  // The worklist's own items, readable AND closable (GET-830). Without it an agent told "that's
  // done" could only write a note saying so, and the task stayed open in every report.
  // ===========================================================================
  tool(
    "tasks",
    "The TASK LIST: the commitments and next steps Root extracted from calls, meetings and emails, plus " +
    "tasks people added by hand. One tool to read them and to close them. action 'list' (default) " +
    "returns tasks with a task id, the account, who owes it, the due date and where it came from. " +
    "action 'done' closes tasks by id; 'reopen' puts them back. Use 'done' the moment the user says a " +
    "task is finished (\"I sent the deck\", \"mark those done\"), or when you can see it was done: a " +
    "closed task leaves the record, attention and every report. Never write a note to say a task " +
    "is done; close it here. Ids come from this tool's list or from attention. To find one task, list " +
    "with `focus` set to the account.",
    {
      action: z.enum(["list", "done", "reopen"]).optional().describe("list (default), done, or reopen."),
      ids: z.array(z.string()).optional().describe("For done/reopen: task ids ('<entity_id>:action_item.…'), up to 100."),
      reason: z.string().optional().describe("For done: what made it done, in a few words, e.g. 'deck sent 10 Oct'. Shown on the task."),
      owner: z.enum(["me", "prospect", "all"]).optional().describe("For list: whose tasks. me (default) = our side; prospect = what they owe us."),
      status: z.enum(["open", "done", "all"]).optional().describe("For list: default open."),
      focus: z.string().optional().describe("For list: one account or person, by entity UUID or email."),
      due: z.enum(["today", "week", "all"]).optional().describe("For list: only tasks due today or within 7 days. Default all."),
      limit: z.number().optional().describe("For list: how many (default 50, max 500)."),
    },
    async ({ action = "list", ids, reason, owner, status, focus, due, limit }) => {
      if (action === "done" || action === "reopen") {
        if (!ids?.length) {
          return { isError: true, content: [{ type: "text", text: "Pass `ids`: the task id of each task to change. Get them from tasks (action 'list') or attention." }] };
        }
        const want = action === "done" ? "done" : "open";
        const r = await post("/v2/action-items/status", { ids, status: want, ...(reason ? { reason } : {}) });
        const results = r.results ?? [];
        const ok = results.filter((x) => x.ok);
        const bad = results.filter((x) => !x.ok);
        const verb = want === "done" ? "Closed" : "Reopened";
        const lines = [`${verb} ${ok.length} of ${results.length} task${results.length === 1 ? "" : "s"}.`];
        for (const x of ok) lines.push(`✓ ${x.title ?? x.id}`);
        for (const x of bad) {
          const why = x.error === "not_found" ? "not found (wrong id, already removed, or not visible to this key)"
            : x.error === "invalid_id" ? "not a task id (expected '<entity_id>:action_item.…')"
            : x.error ?? "failed";
          lines.push(`✗ ${x.id}: ${why}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }

      const n = Math.min(Math.max(1, Math.floor(limit ?? 50)), 500);
      const r = await get("/v2/action-items", {
        owner: owner ?? "me", status: status ?? "open", due: due ?? "all", limit: n,
        ...(focus ? { focus } : {}),
      });
      const items = r.items ?? [];
      const lines = [`${items.length} ${status === "all" ? "" : `${status ?? "open"} `}task${items.length === 1 ? "" : "s"}` +
        `${owner === "prospect" ? " they owe us" : owner === "all" ? "" : " on our side"}` +
        (r.truncated ? ` (first ${n}; more exist: raise limit or narrow with focus/due)` : "")];
      for (const t of items) {
        const who = [t.company, t.account].filter(Boolean).join(" · ") || "(no account)";
        const dueTxt = t.due_at ? ` · due ${String(t.due_at).slice(0, 10)}` : t.due_phrase ? ` · due ${t.due_phrase}` : "";
        const done = t.status === "done" ? ` · done${t.completed_reason ? ` (${t.completed_reason})` : ""}` : "";
        lines.push(`• ${t.title}${dueTxt}${done}`);
        lines.push(`   ${who}${t.owner_name ? ` · owner ${t.owner_name}` : ""}${t.source_type ? ` · from ${t.source_type}` : ""}` +
          `${t.recorded_at ? ` ${String(t.recorded_at).slice(0, 10)}` : ""}`);
        lines.push(`   task: ${t.task_id ?? `${t.entity_id}:${t.id}`}`);
      }
      if (!items.length) lines.push("No tasks match.");
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // rules — the operator's own rules, said once (GET-846). A CHECKED rule is evaluated in the
  // background: a broken one opens a flag (attention) and a task (tasks) on the account and closes
  // them once met. A GUIDANCE rule only reaches the agent. The agent maps what the user said onto a
  // check from the catalogue, or keeps it guidance; it never invents a check.
  // ===========================================================================
  tool(
    "rules",
    "The user's RULES for their own deals, said once. Add one the moment the user states how their deals " +
    "must go (\"every meeting ends with a dated next step within 48 hours\", \"I reply to buyers within a " +
    "day\", \"lead with ROI for CFOs\"). If it matches a check, pass `check` (and its number) and the engine " +
    "holds them to it in the background: a broken rule raises the account in attention and opens a task, " +
    "and both clear once it is met. Checks: next_step_after_meeting (hours), reply_to_buyer_email (hours), " +
    "stage_without_meeting (days); action 'checks' says what each verifies. A rule that matches none is " +
    "guidance: pass no check, tell the user it is guidance, and apply it yourself. action 'list' (default) " +
    "shows their rules with ids; 'pause', 'resume', 'remove' take `id`. Rules are personal (a member key).",
    {
      action: z.enum(["list", "add", "pause", "resume", "remove", "checks"]).optional().describe("list (default), add, pause, resume, remove, or checks."),
      statement: z.string().optional().describe("For add: the rule in the user's words."),
      check: z.enum(["next_step_after_meeting", "reply_to_buyer_email", "stage_without_meeting"]).optional()
        .describe("For add: the check this rule maps onto. Omit for guidance."),
      hours: z.number().optional().describe("For add: the window in hours (next_step_after_meeting, reply_to_buyer_email)."),
      days: z.number().optional().describe("For add: the window in days (stage_without_meeting)."),
      weight: z.enum(["low", "normal", "high"]).optional().describe("For add: how hard a broken rule pushes the account up. Default normal."),
      id: z.string().optional().describe("For pause/resume/remove: the rule id from list."),
    },
    async ({ action = "list", statement, check, hours, days, weight, id }) => {
      const unit = (r) => {
        const p = r.check?.params ?? {};
        return p.hours != null ? `${p.hours}h` : p.days != null ? `${p.days} days` : "";
      };
      if (action === "checks") {
        const r = await get("/v2/rules/checks");
        const lines = ["Checks a rule can map onto:"];
        for (const c of r.checks ?? []) lines.push(`• ${c.type} (${c.param}, default ${c.default}): ${c.label}. ${c.verifies}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      }
      if (action === "add") {
        if (!statement?.trim()) {
          return { isError: true, content: [{ type: "text", text: "Pass `statement`: the rule in the user's words." }] };
        }
        const params = check === "stage_without_meeting" ? (days != null ? { days } : {}) : (hours != null ? { hours } : {});
        const body = { statement, ...(check ? { check: { type: check, params } } : {}), ...(weight ? { weight } : {}) };
        const r = await post("/v2/rules", body);
        const rule = r.rule ?? {};
        const how = rule.kind === "checked"
          ? `Rule saved, checked in the background: ${rule.check?.label ?? rule.check?.type} (${unit(rule)})`
          : "Rule saved as guidance (nothing checks it; apply it yourself)";
        return { content: [{ type: "text", text: `${how}.\n"${rule.statement}"\nid: ${rule.id}` }] };
      }
      if (action === "pause" || action === "resume" || action === "remove") {
        if (!id) return { isError: true, content: [{ type: "text", text: "Pass `id`: the rule id from brain { action: 'rules' }." }] };
        if (action === "remove") {
          await del(`/v2/rules/${encodeURIComponent(id)}`);
          return { content: [{ type: "text", text: `Removed rule ${id}. Its open flags and tasks clear on the next check.` }] };
        }
        const r = await patch(`/v2/rules/${encodeURIComponent(id)}`, { status: action === "pause" ? "paused" : "active" });
        const verb = action === "pause" ? "Paused" : "Resumed";
        return { content: [{ type: "text", text: `${verb}: "${r.rule?.statement ?? id}".` }] };
      }
      const r = await get("/v2/rules");
      const rules = r.rules ?? [];
      const lines = [`${rules.length} rule${rules.length === 1 ? "" : "s"}`];
      for (const rule of rules) {
        const how = rule.kind === "checked" ? `checked: ${rule.check?.label ?? rule.check?.type} (${unit(rule)})` : "guidance";
        lines.push(`• ${rule.statement}`);
        lines.push(`   ${how} · ${rule.weight} · ${rule.status}`);
        lines.push(`   id: ${rule.id}`);
      }
      if (!rules.length) lines.push("No rules yet. Add one when the user says how their deals must go.");
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // TOOL: insights retired (GET-1299). Old calls reach pulse (toolHints OLD_TOOL_NAMES).

  // ===========================================================================
  // TOOL: search  —  /v2/query (facts), /v2/pulse, /v2/conversations/search (GET-1287)
  // One box first; then open what it found with context, search { pulse: true } or conversations.
  // Pulse's own reads (topic list, one topic, a tag, one record by topic) are search { pulse: true } (GET-1712).
  // ===========================================================================
  tool(
    "search",
    "SEARCH everything the company knows, in one call: the FACTS learned about people and accounts, the PULSE " +
    "(company memory by topic: pricing, positioning, each competitor...), and what was said on CALLS and in EMAILS. " +
    "By words and by meaning. Start here for any question that is not about one known record: 'who wants to leave " +
    "Clay', 'what did we decide about pricing', 'where did onboarding come up'. Each hit is one line with what to " +
    "open next: an account id (context), a topic (search { pulse: true, topic }), or a call ref (conversations). Only what this key may read. " +
    "Write plain words, not OR/AND queries: hits rank by how many of your words they hold. For how something STARTED or " +
    "CHANGED over time (the company, a pitch, pricing, a competitor), open its topic with search { pulse: true, topic: '<name>' }: the page " +
    "has the dated timeline. Don't stitch a story from unrelated facts: say which fact and date each point comes from.\n" +
    "PULSE (pulse: true, or any of topic, focus, tag): Intelligence's insights by TOPIC, each subject that keeps coming up " +
    "(the company, product areas, pricing, pitches, each competitor, the market) with where it stands TODAY, a timeline, what " +
    "is still open, and who said what. The newest said wins. No q: the topic list; q: matching topics and points; topic: one " +
    "topic's page; focus: one person or account by topic; tag: every point of one kind, newest first.",
    {
      q: z.string().optional().describe("What to look for, in plain words."),
      query: z.string().optional().describe("Same as q (older callers)."),
      account: z.string().optional().describe("Only calls and emails with this account: entity UUID, email or domain."),
      limit: z.number().optional().describe("Hits per kind (default 8, max 25); with pulse, topics or points (default 20, max 100)."),
      pulse: z.boolean().optional().describe("Read the Pulse only (topics and points), not facts and calls."),
      topic: z.string().optional().describe("Pulse: one topic, by its name or id."),
      focus: z.string().optional().describe("Pulse: one person or account by topic: entity UUID, email, domain or LinkedIn URL (not a bare name)."),
      tag: z.enum(["objection", "feature_ask", "bug", "friction", "pricing", "praise", "comparison", "buying_signal", "churn_risk", "referral",
        "pain", "goal", "must_have", "current_setup", "why_now", "decision", "promise", "open_question", "lesson", "risk", "idea", "milestone", "advice"]).optional()
        .describe("Pulse: every point of one KIND across topics. A buyer's: objection (a prospect's or customer's only), feature_ask, bug, friction, pricing, praise, comparison, buying_signal, churn_risk, referral, pain, goal, must_have, current_setup, why_now. Our own: decision, promise, open_question, lesson, risk, idea, milestone, advice."),
      side: z.enum(["buyers", "all"]).optional().describe("Pulse, tag objection: buyers (default) or all (adds internal, partner and advisor pushback)."),
    },
    async (args) => {
      // The Pulse, once its own tool pulse (GET-1712).
      if (args.pulse || args.topic || args.focus || args.tag) {
        const { pulse: _p, query, account: _a, ...rest } = args;
        return handlerOf("pulse")({ ...rest, ...(rest.q ?? query ? { q: rest.q ?? query } : {}) });
      }
      const q = String(args.q ?? args.query ?? "").trim();
      if (!q) return { content: [{ type: "text", text: "Say what to look for: search q='...'" }] };
      const n = Math.min(Math.max(Number(args.limit) || 8, 1), 25);
      const day = (d) => (d ? String(d).slice(0, 10) : "");
      // Pulse is one light read; facts and calls are the two heavy searches, run one after the other
      // so they do not starve each other of the database (GET-1289: run together they timed out).
      const pulseP = get("/v2/pulse", { q, limit: n });
      const [facts] = await Promise.allSettled([post("/v2/query", { scope: { facts: true, limit: n }, question: q })]);
      const [calls] = await Promise.allSettled([
        get("/v2/conversations/search", Object.fromEntries(Object.entries({ q, account: args.account, limit: n }).filter(([, v]) => v != null && v !== ""))),
      ]);
      const [pulse] = await Promise.allSettled([pulseP]);
      const lines = [`SEARCH "${q}"`];
      const p = pulse.status === "fulfilled" ? pulse.value : null;
      if (p?.topics?.length || p?.points?.length) {
        lines.push("", "PULSE (company memory by topic; open with search { pulse: true, topic: '<name>' }):");
        for (const t of p.topics ?? []) lines.push(`- topic ${t.name}: ${t.headline ?? t.description ?? ""}`);
        for (const x of (p.points ?? []).slice(0, n)) lines.push(`- ${x.topic}: ${x.text} [${day(x.last_said_at)}]${x.from?.length ? ` (from ${x.from.map((f) => f.name).join(", ")})` : ""}`);
      }
      const f = facts.status === "fulfilled" ? facts.value : null;
      if (f?.items?.length) {
        lines.push("", "FACTS (about people and accounts; open with context { focus: '<id>', intent: 'full_record' }):");
        for (const it of f.items.slice(0, n)) lines.push(`- ${it.entity_name ?? "(unnamed)"} [${it.entity_id}]: ${it.content}${it.date ? ` (${day(it.date)})` : ""}`);
      }
      const c = calls.status === "fulfilled" ? calls.value : null;
      if (c?.passages?.length) {
        lines.push("", "CALLS AND EMAILS (open with conversations ref='<ref>'):");
        for (const x of c.passages.slice(0, n)) lines.push(`- ${x.title ?? x.ref} · ${day(x.occurred_at)}: ${String(x.passage ?? "").replace(/\s+/g, " ").slice(0, 220)}  ref ${x.ref}`);
      }
      if (lines.length === 1) lines.push("Nothing you may read matches. Try other words (what people would have said), or fewer.");
      const failed = [["facts", facts], ["pulse", pulse], ["calls", calls]].filter(([, r]) => r.status === "rejected").map(([k]) => k);
      if (failed.length) lines.push("", `(Could not search ${failed.join(", ")} just now.)`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // TOOL: pulse, served as search { pulse: true } (GET-1712)  —  /v2/pulse (GET-1284)
  // Intelligence's insights by topic (Synthesize): what is true now about each subject, how it moved, and who said it.
  // ===========================================================================
  tool(
    "pulse",
    "Read PULSE, Intelligence's insights by TOPIC (the Synthesize stage; it has no door in the rail today, so answer from it rather than sending the operator to a page): every subject that keeps coming " +
    "up across calls, emails and messages (the company itself, each product area, pricing, pitches, the website, " +
    "each competitor, hiring, the market), each with where it stands TODAY, a TIMELINE of how it changed, what is " +
    "still OPEN, and the points behind it with who they came from. The newest said wins: an older price or plan is " +
    "history, not the current state. Four ways to call it: nothing → the topic list with one-line headlines; " +
    "`q` → topics and points matching the words ('pricing', 'Day AI', 'onboarding'); `topic` → one topic's page; " +
    "`focus` → what we know about one person or account, by topic. Use it for 'where does our pricing stand', " +
    "'what changed in our positioning', 'what do we know about competitor X', 'what has Kormakur told us'. " +
    "Read-only; it is built from calls as they are read.",
    {
      q: z.string().optional().describe("Words to look for across topics and their points."),
      topic: z.string().optional().describe("One topic, by its name (as listed) or id."),
      focus: z.string().optional().describe("One person or account: entity UUID, email, domain, or LinkedIn URL (not a bare name)."),
      tag: z.enum(["objection", "feature_ask", "bug", "friction", "pricing", "praise", "comparison", "buying_signal", "churn_risk", "referral",
        "pain", "goal", "must_have", "current_setup", "why_now", "decision", "promise", "open_question", "lesson", "risk", "idea", "milestone", "advice"]).optional()
        .describe("Every point of one KIND across all topics, newest first: objection (a buyer's: a prospect's or customer's, never our own team's, a partner's or an advisor's), feature_ask, bug, friction, pricing, praise, comparison, buying_signal, churn_risk, referral, pain, goal, must_have, current_setup, why_now (what others say); decision, promise, open_question, lesson, risk, idea, milestone, advice (our own). Combine with q to narrow."),
      side: z.enum(["buyers", "all"]).optional().describe("With tag objection: buyers (default) is a prospect's or customer's pushback only; all adds internal, partner and advisor pushback."),
      limit: z.number().optional().describe("How many topics or points (default 20, max 100)."),
    },
    async (args) => {
      const r = await get("/v2/pulse", args);
      const day = (d) => (d ? String(d).slice(0, 10) : "");
      const who = (from) => (from?.length ? ` (from ${from.map((f) => f.name ?? "unnamed").join(", ")})` : "");
      const lines = [];
      const tagOf = (p) => (p.tags?.length ? ` {${p.tags.join(", ")}}` : "");
      if (r.tag) {
        const pts = r.points ?? [];
        lines.push(`${pts.length} point${pts.length === 1 ? "" : "s"} tagged ${r.tag}${r.side === "buyers" ? " from buyers (prospects and customers)" : ""}, newest first:`);
        const byTopic = new Map();
        for (const p of pts) byTopic.set(p.topic, [...(byTopic.get(p.topic) ?? []), p]);
        for (const [topic, list] of byTopic) {
          lines.push(`\n## ${topic}`);
          for (const p of list) lines.push(`- ${p.text} [${day(p.last_said_at)}]${who(p.from)}`);
        }
        if (!pts.length) lines.push("None yet. Points are tagged as calls are read.");
      } else if (r.topic) {
        const t = r.topic, s = t.summary;
        lines.push(`# ${t.name}${t.group ? ` · ${t.group}` : ""}`);
        if (s?.about || t.description) lines.push(s?.about || t.description);
        if (s) {
          if (s.headline) lines.push(`\n${s.headline}`);
          lines.push(`\nToday: ${s.now}`);
          if (s.changes?.length) lines.push("\nTimeline (newest first):", ...[...s.changes].reverse().map((x) => `- ${x}`));
          if (s.open?.length) lines.push("\nOpen:", ...s.open.map((x) => `- ${x}`));
        } else lines.push("\n(No page written yet; the points below are what is known.)");
        const outdated = new Set(s?.outdated ?? []);
        const now = t.points.filter((p) => !outdated.has(p.id)), earlier = t.points.filter((p) => outdated.has(p.id));
        lines.push(`\nMemories (${now.length}):`, ...now.map((p) => `- ${p.text} [${day(p.last_said_at)}]${tagOf(p)}${who(p.from)}`));
        if (earlier.length) lines.push(`\nEarlier, replaced by newer points (${earlier.length}):`, ...earlier.map((p) => `- ${p.text} [${day(p.last_said_at)}]`));
      } else if (r.record) {
        lines.push(`# ${r.record.name ?? r.record.id}: ${r.topics.length} topic${r.topics.length === 1 ? "" : "s"}`);
        for (const t of r.topics) {
          lines.push(`\n## ${t.name}${t.kind === "record" ? " (about them)" : t.group ? ` · ${t.group}` : ""}`);
          for (const b of t.beliefs) lines.push(`- ${b.text} [${day(b.last_said_at)}]${b.scope === "workspace" ? " (company-wide)" : ""}`);
        }
        if (!r.topics.length) lines.push("Nothing in their Pulse yet. It is built from calls as they are read.");
      } else {
        const topics = r.topics ?? [];
        if (args.q) lines.push(`Topics matching "${args.q}": ${topics.length}`);
        else lines.push(`${topics.length} topic${topics.length === 1 ? "" : "s"}, most recently talked about first`);
        for (const t of topics) lines.push(`- ${t.name}${t.group ? ` · ${t.group}` : ""}: ${t.headline ?? t.description ?? ""} [${t.beliefs} points, ${day(t.last_said_at)}]`);
        if (r.points) {
          lines.push(`\nPoints matching "${args.q}": ${r.points.length}`);
          for (const p of r.points) lines.push(`- ${p.topic}: ${p.text} [${day(p.last_said_at)}]${who(p.from)}`);
        }
        if (!topics.length && !r.points?.length) lines.push(args.q ? "Nothing matches. Try fewer or other words, or search { pulse: true } for the topic list." : "Nothing in the Pulse yet. It is built from calls as they are read.");
      }
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }
  );

  // ===========================================================================
  // TOOL: webhooks  —  /v2/webhooks
  // Subscribe the operator's own stack to events, each carrying the record (GET-559).
  // ===========================================================================
  tool(
    "webhooks",
    "Push events to the user's own stack (n8n, Make, Clay, their agent's endpoint). Each record event " +
    "carries the account, its people, the deal and the evidence behind it (source, confidence), so the " +
    "receiver acts without calling back. Actions: `events` lists what can be subscribed to; `list`; " +
    "`create` (url + events; returns the signing secret ONCE — tell the user to store it); `update` " +
    "(name/url/events/active, or rotate_secret); `delete`; `test` sends one webhook.test now against a " +
    "real account; `deliveries` shows recent sends and failures. Deliveries are signed: X-Root-Signature " +
    "= sha256 HMAC of the raw body with the secret. To have the user's own Claude act on an event (e.g. " +
    "draft a follow-up after every meeting), create with claude_fire_url + claude_token from a Claude " +
    "scheduled task's API trigger instead of url: each event fires that task with the event as its text.",
    {
      action: z.enum(["events", "list", "create", "update", "delete", "test", "deliveries"]),
      id: z.string().optional().describe("The webhook id, for update, delete, test and deliveries."),
      url: z.string().optional().describe("Where to POST events (https)."),
      claude_fire_url: z.string().optional().describe("Instead of url: a Claude scheduled task's Fire URL (https://api.anthropic.com/v1/claude_code/routines/trig_…/fire), from its API trigger."),
      claude_token: z.string().optional().describe("With claude_fire_url: the task's API token. Stored encrypted, never returned."),
      events: z.array(z.string()).optional().describe("Event types, e.g. conversation.call_ended (Meeting ended), deal.stalled (Stale deal detected), conversation.reply_received, deal.won, deal.lost, deal.stage_changed."),
      name: z.string().optional(),
      active: z.boolean().optional(),
      rotate_secret: z.boolean().optional(),
      account_id: z.string().optional().describe("For test: the account to build the sample record from."),
    },
    async ({ action, id, url, claude_fire_url, claude_token, events, name, active, rotate_secret, account_id }) => {
      const text = (t) => ({ content: [{ type: "text", text: t }] });
      const need = (v, what) => { if (!v) throw new Error(`${what} is required for ${action}`); };
      if (action === "events") {
        const r = await get("/v2/webhooks/events");
        return text(r.events.map(e => `${e.type}${e.record ? "" : " (person snapshot only)"} — ${e.description}`).join("\n"));
      }
      if (action === "list") {
        const r = await get("/v2/webhooks");
        if (!r.webhooks.length) return text("No webhooks yet.");
        return text(r.webhooks.map(w => `${w.id} · ${w.name} · ${w.active ? "active" : "paused"} · ${w.destination?.type === "claude" ? `Claude task ${w.destination.task ?? ""}` : w.url}\n  ${w.events.join(", ")}`).join("\n"));
      }
      if (action === "create" && claude_fire_url) {
        need(claude_token, "claude_token"); need(events?.length, "events");
        const r = await post("/v2/webhooks", { destination: { type: "claude", url: claude_fire_url, token: claude_token }, events, name: name ?? "Claude task" });
        return text(`Created ${r.webhook.id}: ${r.webhook.events.join(", ")} → Claude task ${r.webhook.destination?.task ?? ""}. Each event fires the task; its prompt should act on the event in the routine-fire-payload block.`);
      }
      if (action === "create") {
        need(url, "url"); need(events?.length, "events");
        const r = await post("/v2/webhooks", { url, events, name });
        return text(`Created ${r.webhook.id} for ${r.webhook.events.join(", ")} → ${r.webhook.url}.\nSigning secret (shown once, store it now): ${r.secret}`);
      }
      need(id, "id");
      if (action === "update") {
        const body = Object.fromEntries(Object.entries({ name, url, events, active, rotate_secret }).filter(([, v]) => v !== undefined));
        const r = await patch(`/v2/webhooks/${id}`, body);
        return text(`Updated ${r.webhook.id}: ${r.webhook.active ? "active" : "paused"}, ${r.webhook.events.join(", ")} → ${r.webhook.url}.${r.secret ? `\nNew signing secret (shown once): ${r.secret}` : ""}`);
      }
      if (action === "delete") {
        await del(`/v2/webhooks/${id}`);
        return text(`Deleted ${id}.`);
      }
      if (action === "test") {
        const r = await post(`/v2/webhooks/${id}/test`, account_id ? { account_id } : {});
        return text(`Test event ${r.event_id} queued${r.account ? `, built on ${r.account}` : ""}. It is delivered within 30 seconds; check with action=deliveries.`);
      }
      const r = await get(`/v2/webhooks/${id}/deliveries`);
      if (!r.deliveries.length) return text("Nothing sent yet.");
      return text(r.deliveries.map(d => `${d.occurred_at} · ${d.event_type} · ${d.status}${d.last_status_code ? ` (${d.last_status_code})` : ""}${d.last_error && d.status !== "delivered" ? ` — ${String(d.last_error).slice(0, 120)}` : ""}`).join("\n"));
    }
  );

  // ===========================================================================
  // TOOL: plays (was workflows, was rev_plays)  —  /v2/rev-plays, /v2/approvals
  // Automations that run on Root without the agent (GET-1087). Create only after the user says yes.
  // ===========================================================================
  tool(
    "plays",
    "Plays: automations that run on Root by themselves, on a trigger or a schedule, without this agent. " +
    "They are set up and changed only here, by the user's agent; the app only shows them. " +
    "RULE: propose first (the trigger, the steps, where the output lands), and create or update only after the user says yes.\n" +
    "Each playbook belongs to a GTM job skill (my_desk { topic }): the skill is how to think about the job and what you can set up; the playbook is how to build it as a Play.\n" +
    "PLAYBOOKS FIRST, for any request they cover (win/loss, pipeline review, forecast, quiet deals, call coaching, CRM cleanup, ICP, objections, pre-meeting brief), " +
    "including a one-off (\"build my win/loss analysis\"): call `playbooks`, then `playbook` with its slug and `request` (the user's own words). " +
    "A playbook is the FOUNDATION, not a menu: set up ONE Play, the one it names for the request. Add a second only if the user explicitly asks. " +
    "A one-off is that Play run once: create it, then `test`/`run` it; never write the result yourself. " +
    "Keep its required steps (the Root memory step, the built-in job, the table, page or dashboard) and put what the user asked for on top: " +
    "an email, a Slack post, another schedule, a filter, extra columns. Pass those send step types in `asked` so they are not flagged. " +
    "Never list our setups for the user to choose from; ask at most one short question in their own terms when the request is truly ambiguous. " +
    "Never say \"playbook\", \"shape\", \"template\" or how many setups Root has: present it as your own work " +
    "(\"I set up a quarterly win/loss Play: ...\"). Pass `playbook` (slug) on create. A create or update that skips a required step is " +
    "refused with what's missing; pass follow_playbook: false only when the user asked for something different on purpose.\n" +
    "ACTIONS: `models` (read before giving an AI step a model: who pays for this person's Plays, what is connected (Root models, their Claude or ChatGPT subscription, an OpenRouter key), and the models to pick from with what each is for and its cost; name one per AI step and tell the user which, in one line); `playbooks` (the library: slug, title, the short prompt, outputs); `playbook` (slug + request: the one Play to set up, the spec and the exact steps); `templates`; `list` (theirs, and the plan's limit, on or off; the team's shared ones and each person's own are separate pools); " +
    "`get` (id: the whole definition, and the last runs with what each produced); " +
    "`create` (a `template`, with `to` when it needs_to, or `trigger` + `steps`); " +
    "`update` (id + any of name, trigger, steps, enabled: checked as create is, saved as a new version; steps replace the whole list); " +
    "`enable` / `disable` (a disabled one still counts toward the limit); `share` (admins); `delete` (only when the user says so; frees the slot); " +
    "`test` (runs once on the latest real trigger, every send held, at most 5 rows per data step, no credits; its rows ARE saved to the Play's table, so the user opens the Play and sees and judges them) then `run` (id + run_id) to read it; " +
    "`start` (id: a REAL run of a Play whose trigger is manual: full size, rows saved, data credits charged. Only when the user asks for it, e.g. 'do more' or 'run it for real', and after you said the most it can cost) ; " +
    "BUILD, TEST, SHOW, THEN TURN ON: a Play is created OFF. Create it, test it, tell the user what the test found and that they can open the Play to see and judge the rows, then STOP. Turn it on (`enable`) or run it for real (`start`) only when the user says so, never on your own. " +
    "`approvals`, `approve` / `reject` (run_id, only when the user says so); `docs` (every trigger and step with its settings); " +
    "`crm_profile` (how this team uses HubSpot: which pipelines count, which stages are won or lost, which deal properties hold the lost/won reason, the competitor and the churn reason, custom ones included. " +
    "Read it with no args (refresh: true reads HubSpot now); show it to the user ONCE before their first win/loss Play and confirm it with confirm: true, or with `profile` holding their changes, " +
    "e.g. { pipelines: [{ id: '555', counts: false }, { id: 'default', stages: [{ label: 'Closed - no decision', outcome: 'lost' }] }], properties: { competitor: ['primary_competitor'] } }. Unconfirmed, the defaults apply). " +
    "A Play is personal by default and runs as the key's person on what they can see; only an admin shares one (`visibility: shared`), and a shared one is read-only to others.\n" +
    "TRIGGERS, trigger = { type, ...settings }:\n" +
    "clock {type:'clock',frequency:'weekly',at:'07:30',timezone:'Europe/Berlin',day_of_week:'monday'} (daily|weekly|monthly|quarterly; day_of_month 1-28)\n" +
    "call_ended {type:'call_ended',tools:['granola']} (none: every notetaker)\n" +
    "deal_closed_won, deal_closed_lost, deal_stage_changed {type:'deal_closed_won'}\n" +
    "icp_tier_changed {type:'icp_tier_changed'}\n" +
    "account_signal {type:'account_signal',signals:['objection_raised','competitor_mentioned']}\n" +
    "hubspot_field_changed {type:'hubspot_field_changed',object:'deals',property:'dealstage',to:'contractsent'}\n" +
    "posthog_event {type:'posthog_event',event:'trial_started'}\n" +
    "webhook_in {type:'webhook_in',object:'person',mapping:[{field:'email',path:'email'}]} (gets its own URL)\n" +
    "record_created {type:'record_created',object:'target_account'}; record_field_changed {type:'record_field_changed',object:'deal',field:'next_step',to?}\n" +
    "monitor {type:'monitor',source:'reddit',keywords:['crm cleanup'],subreddits:['sales'],every:'times',times:['07:00','15:00'],timezone:'Europe/Berlin'}\n" +
    "STEPS, steps = [{ id?, type, ...settings }], run top to bottom; {{steps.<id>.output}} reads an earlier step:\n" +
    "agent {prompt} or {action: account_summary|call_summary|follow_up|premeeting_brief|deal_handoff|win_loss_reason|win_loss_report, instructions?, model?: <id from action models>, effort?: low|medium|high} " +
    "(the user's words go in instructions: a built-in action keeps its own rules and output whatever they say)\n" +
    "memory {} or {deals:{since:'365d',skip_table:'Win/loss'}} or {table:{name:'Win/loss',since:'quarter'}}: Root memory for the AI step after it, which then gets read-only " +
    "Root tools (search, accounts, conversations, deals, pulse) and looks up what it needs; the step counts what memory holds (calls, emails, objections) for the diagram. " +
    "Empty: the run's deal and account. Put one before any AI step that must read calls, emails or notes. " +
    "Also {objections:{since:'quarter'}} (the period's objections from memory, grouped, with quotes), {brain:['objections']} (the GTM Brain's Objections) and {pages:['<key>']} (a kept page's current text)\n" +
    "agent ... page: true or {key, title}: the step keeps ONE page current, rewritten in place each run (same page, the old text a version) instead of a new page per run. " +
    "agent ... brain: 'objections': the step writes the GTM Brain's Objections instead of a page (an admin's Play updates the items, anyone else's suggests updates); never keep objections on a page\n" +
    "save_dashboard {template: win_loss|pipeline|objections|table}: a live dashboard, made once, reading live data (objections reads memory, no table)\n" +
    "gmail {to, subject?, body?, cc?} (a draft in the owner's Gmail, sent after approval); email {to, send_from:{id}} (SMTP)\n" +
    "slack {channel, text?}; webhook {url}; hubspot {action: note|task|update_deal|update_contact|update_company, ...}\n" +
    "document {document_id, title?} or {document_id, mode:'keep_current', how} (an existing page, by an id the user gives you; shared Plays only)\n" +
    "save_rows {table:'Target accounts', fields?:[{key,label,type}], rows?:'{{steps.find.output}}', upsert_on?:'deal_id'} (rows into a table, made when missing, deduped on url else name; " +
    "with upsert_on (or deal_id on every row) it is a living table: one row per key, updated in place, hand-edited values kept; " +
    "have the agent step answer with a JSON list of objects; leaves {{steps.<id>.count}} and {{steps.<id>.table}})\n" +
    "update_record {values:[{field,value}]}, create_record {object,name,values?,link?} (record and webhook triggers)\n" +
    "pick_posts {criteria?, min_score?} (after a monitor); only_if {match, rules}; wait {mode:'duration',amount,unit}; approval (holds every send after it)\n" +
    "WIN/LOSS, one built-in job; set up the ONE shape `playbook` names for the request (internal names, never shown to the user: templates win_loss_each_deal, win_loss_last_12_months, win_loss_quarterly): " +
    "Before the first win/loss Play, check the CRM profile (action crm_profile) and confirm it with the user. " +
    "The Win/loss table is living: one row per deal (save_rows matches on deal_id), updated in place by later runs; a value someone edited by hand is kept. To correct a row, use the `records` tool (object win_loss, id, values). " +
    "(a) each closed deal: trigger {type:'deal_closed_won',also:[{kind:'deal_closed_lost'}]} → memory {} → agent {action:'win_loss_reason'} → save_rows {table:'Win/loss'} (a row per deal: " +
    "main reason and up to two more from fixed lists, competitor, CRM reason, agrees with CRM, proven or hunch, quotes with sources). " +
    "(b) last 12 months: trigger manual → memory {deals:{since:'365d',skip_table:'Win/loss'}} → agent win_loss_reason → save_rows {table:'Win/loss',upsert_on:'deal_id'} → agent {action:'win_loss_report',since:'365d'} (the report, a page, read from the table) → save_dashboard {template:'win_loss'}; " +
    "models: on a Claude or Codex subscription the reasons run on Sonnet and the report on Opus at high effort; on Root models both run the default; a step that names a model from action models runs on that; " +
    "a deal whose account history in memory is shorter than the deal waits while that history is read (\"Reading history\") and is judged on a later run; " +
    "the user presses Run now on its page; 20 deals a run, run again for the rest. " +
    "(c) quarterly: trigger clock quarterly → the same as (b) with since 'quarter'. Never add an email or Slack step the user didn't ask for. " +
    "No deal marked won or lost: the run says so; tell the user to mark deals won or lost in their CRM, never report on open deals.\n" +
    "OUTPUT LANDS: each agent step writes a page, shown on the Play's own page; a Wiki page (document); rows in a table (save_rows); Slack; email or a Gmail draft; a webhook; HubSpot. " +
    "A clock Play needs a step that delivers. `get` shows each run's pages and saved rows. To push events to the user's own stack use webhooks.\n" +
    "BEFORE YOU CREATE A PLAY: read action guide (the rules and a recipe for each Play teams ask for). OUTSIDE DATA steps, on Root's keys as data credits: linkedin_posts {creators | search, posted, max} (search: LinkedIn by topic, its authors are the leads; neither: the Brain's Signals and Keywords), linkedin_engagers {kinds,max,lookup?} (each person's job, company, and the company's size, country and industry are looked up; lookup:false skips it), find_companies {query | like:'customers'|'icp', max, days?, signals?, segment?} (like:'icp' finds ACTIVE buyers: companies in the Brain's ICP segments with recent news of one of the Brain's Signals, each row naming the signal, its date and source; signals:false searches the segments without signals), company_signals {signal?,accounts,days,max} (no signal: the Brain's Signals, each row saying which fired), find_people {titles,max,fallback?} (when a company has none of the titles, it falls back to the Brain's personas, best first, and each row's found_as says which; a company with a segment from icp_check asks for that segment's Buyers first; fallback:false to turn that off), find_email {max}, icp_check {segment?} (no model: Root picks the ICP check's model itself; with segments in the Brain (brain/icp/<segment>.md), every row that fits names its segment, and segment on icp_check and find_companies keeps the Play to that one segment, by its name or slug; required after linkedin_engagers, find_companies, find_people and a linkedin_posts search, before any output). START FROM THE BRAIN: leave signal and search out unless the user names something else. The create answer carries data_credits_max_per_run: say it before the first run.",
    {
      action: z.enum(["guide", "models", "playbooks", "playbook", "templates", "list", "get", "create", "update", "enable", "disable", "share", "delete", "test", "start", "run", "approvals", "approve", "reject", "docs", "crm_profile"]).optional().describe("Default list."),
      profile: z.object({}).passthrough().optional().describe("For crm_profile: the user's changes, { pipelines?: [{ id or name, counts?, stages?: [{ id or label, outcome: won|lost|open }] }], properties?: { lost_reason?, won_reason?, competitor?, churn_reason?: [property names] } }. Confirms it."),
      confirm: z.boolean().optional().describe("For crm_profile: true confirms it as it is."),
      refresh: z.boolean().optional().describe("For crm_profile: read the pipelines and properties from HubSpot now."),
      template: z.string().optional().describe("For create: a template id from action templates."),
      slug: z.string().optional().describe("For playbook: which one, from action playbooks."),
      request: z.string().optional().describe("For playbook: the user's own words, so it names the one Play to set up."),
      asked: z.array(z.string()).optional().describe("For create or update: the send steps the user asked for on top of the playbook, e.g. ['gmail', 'slack']. They are not flagged."),
      playbook: z.string().optional().describe("For create or update: the playbook (slug) this Play follows. It is checked against it."),
      follow_playbook: z.boolean().optional().describe("For create or update: false only when the user asked on purpose for something other than the playbook."),
      to: z.string().optional().describe("For create from a template that needs_to: who gets the email. Several, comma-separated: the first is To, the rest Cc."),
      name: z.string().optional().describe("For create or update: its name."),
      description: z.string().optional().describe("For create (required) or update: one short sentence on what this Play does and for whom, e.g. 'Every morning, the open deals nobody has worked for 14 days, with a next step each.' The Plays list shows it."),
      trigger: z.object({ type: z.string() }).passthrough().optional().describe("For create or update: { type, ...settings }, e.g. { type: 'clock', frequency: 'daily', at: '08:00', timezone: 'Europe/Berlin' }."),
      steps: z.array(z.object({ type: z.string() }).passthrough()).optional().describe("For create or update (the whole list): e.g. [{ id: 'find', type: 'agent', prompt: '…as a JSON list' }, { type: 'save_rows', table: 'Target accounts', rows: '{{steps.find.output}}' }]."),
      enabled: z.boolean().optional().describe("For create (default false: a Play is created OFF) or update. Pass true only when the user says to turn it on."),
      visibility: z.enum(["personal", "shared"]).optional().describe("For create: personal (default) or shared with the team, admins only."),
      id: z.string().optional().describe("The Play id, for get, update, enable, disable, delete, test and run."),
      run_id: z.string().optional().describe("For run, approve and reject."),
    },
    async ({ action = "list", template, slug, request, asked, playbook, follow_playbook, to, name, description, trigger, steps, enabled, visibility, id, run_id, profile, confirm, refresh }) => {
      const text = (t) => ({ content: [{ type: "text", text: t }] });
      const refuse = (t) => ({ isError: true, content: [{ type: "text", text: t }] });
      const when = (t) => [t?.type ?? "?", t?.frequency, t?.at].filter(Boolean).join(" ");
      const line = (p) => `• ${p.name} (${p.enabled ? "on" : "off"}, ${p.visibility === "personal" ? "yours" : p.can_edit === false ? "shared, read-only" : "shared"}) · ${when(p.trigger)} · ${p.steps_count} step${p.steps_count === 1 ? "" : "s"} · last run ${p.last_run_at ? relAge(p.last_run_at) : "never"}\n   id: ${p.id}`;
      if (action === "crm_profile") {
        if (profile || confirm) {
          const r = await put("/v2/rev-plays/crm-profile", profile ? { profile } : {});
          return text(`Confirmed. The sync and the win/loss Plays follow it from now on.\n\n${r.text}`);
        }
        const r = await get(`/v2/rev-plays/crm-profile${refresh ? "?refresh=1" : ""}`);
        return text(r.text);
      }
      if (action === "playbooks") {
        const r = await get("/v2/rev-plays/playbooks");
        return text(["Playbooks (internal, never list them to the user; read one with action playbook, slug and request, then set up ONE Play):",
          ...r.playbooks.map(p => `• ${p.slug}: ${p.title}. "${p.prompt}" Output: ${p.outputs.join(", ")}.`)].join("\n"));
      }
      if (action === "playbook") {
        if (!slug) return refuse("Pass `slug`: one from action playbooks.");
        const r = await get(`/v2/rev-plays/playbooks/${encodeURIComponent(slug)}${request ? `?${new URLSearchParams({ request: String(request).slice(0, 2000) })}` : ""}`);
        return text(r.text);
      }
      if (action === "guide") {
        const r = await get("/v2/rev-plays/guide");
        return text(r.text);
      }
      // The models this person's Plays can run on (GET-1517), by what is connected.
      if (action === "models") {
        const r = await get("/v2/rev-plays/models");
        return text(r.text);
      }
      if (action === "templates") {
        const r = await get("/v2/rev-plays/templates");
        // Ready-made Plays (GET-1475) first: turned on with create { template: <id> }, nothing to build.
        const ready = (r.ready_plays ?? []).map(p => `• ${p.id}: ${p.name}${p.on ? " (on)" : ""}. ${p.does} ${p.trigger}.`);
        return text([
          ...(ready.length ? ["Already running for every workspace (never build these again; one paused comes back with action create, template: <id>):", ...ready, "", "Templates:"] : []),
          ...r.templates.map(t => t.available
            ? `• ${t.id}: ${t.name}. ${t.does} Trigger ${t.trigger}.${t.needs.length ? ` Needs ${t.needs.join(", ")}.` : ""}${t.needs_to ? " Needs `to`." : ""}`
            : `• ${t.id}: not available. ${t.why_not}`),
        ].join("\n"));
      }
      if (action === "create") {
        if (!template && !trigger) return refuse("Pass `template`, or `trigger` and `steps`. See action templates.");
        if (!template && !String(description ?? "").trim()) return refuse("Pass `description`: one short sentence on what this Play does and for whom. The Plays list shows it.");
        const r = await post("/v2/rev-plays", Object.fromEntries(Object.entries({ template, to, name, description, trigger, steps, enabled, visibility, playbook, follow_playbook, asked }).filter(([, v]) => v !== undefined)));
        const p = r.rev_play;
        if (p.ready) return text(`Turned on ${p.name}. It runs every day; the accounts it finds wait on its Play page for an Approve or Skip.`);
        return text([`Created ${p.name} (${p.enabled ? "on" : "off"}), ${when(p.trigger)}.`, `id: ${p.id}`, ...(r.warnings ?? []).map(w => `Heads up: ${w}`)].join("\n"));
      }
      if (action === "docs") {
        const r = await get("/v2/workflows/triggers");
        const trig = r.triggers.filter(t => t.live && t.key !== "before_meeting").map(t => `• ${t.key}: ${t.label}.${t.takes ? ` Takes ${t.takes}.` : ""}${t.example ? ` e.g. ${JSON.stringify(t.example)}` : ""}`);
        const st = r.step_types.map(x => `• ${x.type}: ${x.description}`);
        return text(["Triggers:", ...trig, "", "Steps:", ...st].join("\n"));
      }
      if (action === "get") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const r = await get(`/v2/rev-plays/${encodeURIComponent(id)}`);
        const p = r.rev_play;
        const lines = [
          `${p.name} (${p.enabled ? "on" : "off"}, ${p.visibility === "personal" ? "yours" : p.can_edit === false ? "shared, read-only" : "shared"}) · version ${p.version}`,
          `id: ${p.id}`,
          `trigger: ${JSON.stringify(p.trigger)}`,
          "steps:",
          ...p.steps.map((s, i) => `  ${i + 1}. ${JSON.stringify(s)}`),
        ];
        if (!r.recent_runs?.length) lines.push("No runs yet.");
        for (const run of r.recent_runs ?? []) {
          const o = run.output ?? {};
          const landed = [
            ...(o.write_ups ?? []).map(d => `page ${d}`),
            ...(o.pages ?? []).map(x => `Wiki ${x.title ?? x.file_id}`),
            ...(o.rows ?? []).map(x => `${x.held ? "would save" : "saved"} ${x.count} to ${x.table_label ?? x.table}`),
            ...(o.dashboards ?? []).map(x => `${x.held ? "would make" : "dashboard"} ${x.title ?? x.dashboard_id}`),
          ];
          lines.push(`run ${run.id} · ${run.status}${run.test ? " (test)" : ""} · ${run.started_at ? relAge(run.started_at) : "?"}${run.error ? ` · ${clip(run.error, 200)}` : ""}${landed.length ? ` · ${landed.join(", ")}` : ""}`);
          if (o.summary) lines.push(`   ${clip(o.summary, 400)}`);
        }
        return text(lines.join("\n"));
      }
      if (action === "update") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const changes = Object.fromEntries(Object.entries({ name, description, trigger, steps, enabled, playbook, follow_playbook, asked }).filter(([, v]) => v !== undefined));
        if (!Object.keys(changes).length) return refuse("Pass what changes: name, description, trigger, steps or enabled.");
        const r = await patch(`/v2/rev-plays/${encodeURIComponent(id)}`, changes);
        const p = r.rev_play;
        return text([`Updated ${p.name} (${p.enabled ? "on" : "off"}), ${when(p.trigger)}, version ${p.version}.`, ...(r.warnings ?? []).map(w => `Heads up: ${w}`)].join("\n"));
      }
      if (action === "enable" || action === "disable") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const r = await patch(`/v2/rev-plays/${encodeURIComponent(id)}`, { enabled: action === "enable" });
        return text(`${r.rev_play.name} is ${r.rev_play.enabled ? "on" : "off"}.`);
      }
      if (action === "share") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const r = await patch(`/v2/rev-plays/${encodeURIComponent(id)}`, { visibility: "shared" });
        return text(`${r.rev_play.name} is shared with the team. Everyone sees it; only admins can change it.`);
      }
      if (action === "delete") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        await del(`/v2/rev-plays/${encodeURIComponent(id)}`);
        return text("Deleted. Its slot is free.");
      }
      if (action === "test") {
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const r = await post(`/v2/rev-plays/${encodeURIComponent(id)}/test`, {});
        return text(`Test started on ${r.trigger?.label ?? "the latest trigger"}, every send held.\nrun_id: ${r.run_id}\nRead it in a moment with action run.`);
      }
      if (action === "start") {
        // A real run of a run-once Play (GET-1530): full size, credits charged. Only when the user asks.
        if (!id) return refuse("Pass `id`: the Play id from action list.");
        const r = await post(`/v2/rev-plays/${encodeURIComponent(id)}/start`, {});
        return text(`Running for real now: full size, rows saved, credits charged.\nrun_id: ${r.run_id}\nRead it in a moment with action run; its rows land in the Play's table.`);
      }
      if (action === "run") {
        if (!id || !run_id) return refuse("Pass `id` and `run_id`.");
        const { run } = await get(`/v2/rev-plays/${encodeURIComponent(id)}/runs/${encodeURIComponent(run_id)}`);
        const lines = [`${run.automation?.name ?? "Workflow"}: ${run.status}${run.error ? ` (${run.error})` : ""}`];
        for (const s of run.steps ?? []) {
          lines.push(`${s.step}. ${s.name}: ${s.status}${s.detail ? ` · ${s.detail}` : ""}`);
          if (s.output) lines.push(`   ${clip(typeof s.output === "string" ? s.output : JSON.stringify(s.output), 1500)}`);
        }
        return text(lines.join("\n"));
      }
      if (action === "approvals") {
        const r = await get("/v2/approvals");
        if (!r.approvals?.length) return text("Nothing is waiting for approval.");
        return text(r.approvals.map(a => `• ${a.automation?.name ?? "Workflow"}${a.account?.name ? ` · ${a.account.name}` : ""}\n   run_id: ${a.run_id}${(a.rows ?? []).map(([k, v]) => `\n   ${k}: ${clip(v, 300)}`).join("")}`).join("\n"));
      }
      if (action === "approve" || action === "reject") {
        if (!run_id) return refuse("Pass `run_id` from action approvals.");
        await post(`/v2/approvals/${encodeURIComponent(run_id)}/${action}`, {});
        return text(action === "approve" ? "Approved. It carries on from that step." : "Rejected. The run ended there.");
      }
      const r = await get("/v2/rev-plays");
      const cap = r.limit == null ? "no limit" : `yours ${r.used} of ${r.limit}, shared ${r.used_shared ?? 0} of ${r.limit}, on or off`;
      return text([`${r.rev_plays.length} Play${r.rev_plays.length === 1 ? "" : "s"} · ${r.plan} plan · ${cap}`, ...r.rev_plays.map(line)].join("\n"));
    }
  );

  // ===========================================================================
  // TOOL: whoami  —  GET /v2/workspace/whoami
  // The identity primitive: who this key acts AS, their scope, and their GTM
  // role(s). Every governance/permission decision hangs off knowing the actor.
  // ===========================================================================
  // Each skill on this person's desk is a slash command in clients that show prompts (GET-1131). It
  // loads the current text when run, and counts as an open.
  for (const c of skillCommands(skills)) {
    server.prompt(c.name, String(c.title).replace(/\s+/g, " ").slice(0, 200), async () => {
      const s = await get(`/v2/desk/skills/${encodeURIComponent(c.id)}`);
      return { messages: [{ role: "user", content: { type: "text", text: `Follow this skill: ${s.title}\n\n${s.body}` } }] };
    });
  }

  // ===========================================================================
  // TOOL: sql  —  POST /v2/sql (GET-1616)
  // One read-only SELECT over the workspace's own warehouse views, held to what the caller may see.
  // ===========================================================================
  tool(
    "sql",
    "Run ONE read-only SELECT (Postgres) over this workspace's CRM warehouse, for questions no other tool answers " +
    "(counts, sums, trends, cohorts). Views, in schema root_sql:\n" +
    "  accounts(crm_id, entity_id, name, domain, industry, city, country, phone, lifecycle_stage, owner_id, created_at, updated_at, archived, properties, synced_at)\n" +
    "  people(crm_id, entity_id, email, first_name, last_name, name, job_title, company_name, phone, lifecycle_stage, lead_status, owner_id, created_at, updated_at, archived, properties, synced_at)\n" +
    "  deals(crm_id, entity_id, name, amount, currency, pipeline_id, stage_id, stage_label, stage, close_date, opened_at, lost_reason, won_reason, owner_id, account_entity_id, created_at, updated_at, archived, properties, synced_at)\n" +
    "  activities(crm_id, type, occurred_at, ended_at, title, direction, status, duration_ms, owner_id, created_at, updated_at, archived, synced_at)\n" +
    "  deal_stage_history(deal_crm_id, deal_entity_id, stage_id, stage_label, stage, changed_at, source_type)\n" +
    "  sync_runs(id, trigger, tier, since, status, started_at, finished_at, counts, warnings, truncated, raw_records, error_count)\n" +
    "stage is canonical (discovery, negotiation, closed_won, closed_lost, ...); properties is the CRM record as sent (jsonb, ->> to read a field). " +
    "entity_id opens with context { focus }. You see what this key's person sees in the app: a member of a closed workspace only their own book, and no activities or sync_runs. " +
    "Plain built-in functions only; no other tables. Up to `limit` rows (default 1000, max 5000).",
    {
      query: z.string().describe("One SELECT, e.g. select stage_label, count(*), sum(amount) from deals where not archived group by 1 order by 3 desc"),
      limit: z.number().int().min(1).max(5000).optional().describe("Most rows to return. Default 1000."),
    },
    async ({ query, limit }) => {
      const r = await post("/v2/sql", { query, ...(limit ? { limit } : {}) });
      const head = `${r.row_count} row${r.row_count === 1 ? "" : "s"}${r.truncated ? ` (cut at ${r.row_count}; there are more, so narrow the query or raise limit)` : ""} · ${r.ms} ms`;
      return { content: [{ type: "text", text: `${head}\n${JSON.stringify({ columns: r.columns, rows: r.rows })}` }] };
    }
  );

  tool(
    "whoami",
    "Report who this API key acts AS: the workspace, the person, their SCOPE (admin sees the whole " +
    "workspace; member sees only their own book plus the shared graph), their GTM ROLE(S) (e.g. AE, " +
    "SDR, founder — a person can hold several), the key's capability (read/write vs read-only), and the " +
    "budget left (level, usage left in dollars, data credits left; unlimited when there is no cap; " +
    "a paused meter pauses only its own work, MCP keeps working). " +
    "Call it to confirm the workspace and identity and to scope role-specific work. " +
    "your_name / workspace_name / website save them (step about_you).",
    {
      your_name: z.string().optional().describe("Their full name."),
      workspace_name: z.string().optional().describe("The company name. Admin only."),
      website: z.string().optional().describe("The company website. Admin only."),
    },
    async ({ your_name, workspace_name, website } = {}) => {
      const set = Object.fromEntries(Object.entries({ your_name, workspace_name, website }).filter(([, v]) => typeof v === "string" && v.trim()));
      const r = Object.keys(set).length ? await post("/v2/workspace/whoami", set) : await get("/v2/workspace/whoami");
      const w = r.workspace || {};
      const y = r.you || {};
      const who = y.name || (y.user_id ? "(unnamed member)" : "a shared workspace key (no person)");
      const scope = y.scope === "admin"
        ? "ADMIN — you see the whole workspace"
        : "MEMBER — you see only your own book plus the shared graph";
      const roles = Array.isArray(y.roles) && y.roles.length ? y.roles.join(", ") : "none set";
      const cap = y.capability === "read_only" ? "read-only" : "read/write";
      const s = r.setup || {};
      const num = (n) => Number(n).toLocaleString("en-US");
      // The orientation line — what the agent should do NEXT, right now.
      // Where setup stands (GET-1666): the API ranks the steps; the first is what to do now. An
      // older API sends no list, and the line falls back to the onboarded flag.
      const how = (st) => (st.skill ? `open the skill first, my_desk {"skill":"${st.skill}"}, and follow it; it will ` : "") + (st.do?.tool
        ? `call \`${st.do.tool}\`${Object.keys(st.do.args ?? {}).length ? ` ${JSON.stringify(st.do.args)}` : ""}`
        : st.do?.open ? `ask the user to open ${st.do.open} (you can't connect it for them)` +
          (Array.isArray(st.do.choices) && st.do.choices.length
            ? `, or the link for their tool: ${st.do.choices.map((c) => `${c.label} ${c.open}`).join(", ")}. ` +
              "The page ends on \"Connected. Return to your chat\"; call whoami again to see it"
            : "") : "");
      const steps = Array.isArray(r.next_steps) ? r.next_steps : null;
      const next = steps
        ? (steps.length
          ? `Setup: ${steps.length} step${steps.length === 1 ? "" : "s"} left. NEXT → ${steps[0].what}: ${how(steps[0])}. ${steps[0].why}` +
            // The Context Graph steps are optional (GET-1675): offer them, and let the user skip.
            (steps[0].optional ? " Ask the user: connect it now, or skip and do it later in the app. Both are fine." : "") +
            (steps.length > 1 ? `\nAfter that: ${steps.slice(1).map((st) => `${st.what}${st.optional ? " (optional)" : ""}`).join("; ")}.` : "")
          : `Setup: done · ${num(s.accounts || 0)} accounts · ICP ${s.has_icp ? "set" : "not set"}. NEXT → ask what they want to work on; the RevOps skills (pipeline review, forecast, win/loss, ICP, CRM hygiene) run from here.`)
        : !s.onboarded
        ? "Setup: NOT onboarded yet (fresh workspace). NEXT → run the first GTM audit (my_desk {\"skill\":\"system:gtm-audit\"}), then `brain` { action: \"setup\" } if the GTM Brain is empty."
        : `Setup: onboarded · ${num(s.accounts || 0)} accounts` +
          `${s.people != null ? ` · ${num(s.people)} people` : ""} · ICP ${s.has_icp ? "set" : "not set"}. ` +
          "NEXT → ask what they want to work on; the RevOps skills (pipeline review, forecast, win/loss, ICP, CRM hygiene) run from here.";
      // The budget (null on a field = unlimited; usage null = metering unavailable right now).
      const u = r.usage;
      const usage = !u
        ? "Usage: unavailable right now (not a limit — retry later if it matters)."
        : `Usage: plan ${u.plan ?? "unknown"} · usage ${u.usage_left_usd == null ? "unlimited" : `$${Number(u.usage_left_usd).toFixed(2)} left`}` +
          `${u.usage_paused ? " (PAUSED: reading and Play runs wait until usage is added)" : ""}` +
          ` · data credits ${u.credits_left == null ? "unlimited" : `${num(u.credits_left)} left`}` +
          `${u.credits_paused ? " (PAUSED: data lookups and signals wait until credits are added)" : ""}` +
          `${u.period_end ? ` · period ends ${day(u.period_end)}` : ""}.`;
      // What's set up inside the app, for /start. Absent on an older API: the lines just don't show.
      const yn = (v) => (v ? "yes" : "no");
      const inside = !s.integrations ? "" :
        `Connected: ${s.integrations.join(", ") || "nothing yet"} (email ${yn(s.email_connected)}, notetaker ${yn(s.notetaker_connected)}, CRM ${yn(s.crm_connected)}).\n` +
        `Sync: ${s.sync?.state ?? "unknown"}${s.sync?.counts ? ` (${num(s.sync.counts.accounts)} accounts, ${num(s.sync.counts.people)} people, ${num(s.sync.counts.conversations)} conversations)` : ""}.\n` +
        `Foundations missing: ${s.foundations?.missing?.join(", ") || "none"}. Webhooks: ${s.webhooks ?? "?"}. ` +
        `Workflows: ${s.rev_plays?.used ?? "?"} of ${s.rev_plays?.limit ?? "no limit"}. Members: ${s.members ?? "?"}.\n` +
        (s.plan ? `Plan: ${s.plan.name}${s.plan.trial_ends_at ? `, trial ends ${day(s.plan.trial_ends_at)}` : ""}.\n` : "");
      return { content: [{ type: "text", text:
        `You are acting as ${who} on ${w.name || "this workspace"}.\n` +
        `Scope: ${scope}.\n` +
        `Role(s): ${roles}.\n` +
        `Capability: ${cap}.\n` +
        `${usage}\n` +
        inside +
        next }] };
    }
  );

  // Register in PLUGIN_TOOLS order: the documented core first, then the legacy tools.
  // Each handler runs inside a tool-call context, so every /v2 call it makes carries the tool's
  // name (X-Root-Tool) and the MCP client's name (X-Root-Agent) for the per-key request log
  // (GET-623). The handler is always the last argument to server.tool().
  const agentName = () => {
    try {
      const v = server.server.getClientVersion?.();
      return v?.name ? `${v.name}${v.version ? `/${v.version}` : ""}` : undefined;
    } catch { return undefined; }
  };
  registerDashboards({ tool, z, get, post, patch });
  cloudMcp?.register?.({ tool, z, ...helpers });
  for (const name of PLUGIN_TOOLS) {
    if (!pending.has(name) || (tools && !tools.has(name))) continue;
    // Read only (GET-1375): a write tool is not registered at all, so it can't be called by name either.
    if (toolset === "read" && !READ_ONLY_TOOLS.has(name)) continue;
    // The default toolset lists AND serves the everyday set (GET-1712); the rest only with toolset=all.
    // A call to one of them by name gets the pointer below, not a bare "Tool not found".
    if (toolset === "core" && !CORE_TOOLS.has(name)) continue;
    const args = [...pending.get(name)];
    const handler = args[args.length - 1];
    if (typeof handler === "function") {
      args[args.length - 1] = (...callArgs) =>
        runWithToolCall({ tool: name, agent: agentName() }, () => handler(...callArgs));
    }
    args.splice(args.length - 1, 0, toolHints(name));
    _tool(name, ...args);
  }

  // In front of the SDK's own tools/call handler, on stdio and hosted alike: an old name reaches its new
  // tool with its arguments moved (GET-1131, GET-1712), and a call to a removed tool, or to one off the
  // default list, gets what to use instead (GET-1666) rather than the SDK's bare "Tool not found".
  const handlers = server.server._requestHandlers;
  const callTool = handlers?.get("tools/call");
  if (callTool) {
    handlers.set("tools/call", (request, extra) => {
      const called = request?.params?.name;
      const current = withCurrentToolNames(request);
      const name = current?.params?.name;
      if (Object.hasOwn(RETIRED_TOOLS, name) && !server._registeredTools?.[name]) return Promise.resolve(retiredToolResult(name, called));
      return callTool(current, extra);
    });
  }

  return server;
}
