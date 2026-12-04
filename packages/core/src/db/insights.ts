import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { insightCategoryLabel, normalizeInsightCategory, HIDDEN_INSIGHT_STATUS_LIST } from './insightCategories.js';
import { detectIdentifier, resolveFocus } from './entities.js';
import { loadInternalSpeakers } from './insightBoard.js';

// The statuses an insight moves through. Product gaps run the full lane; softer
// categories (buyer/market, team learnings) use the lighter subset — the UI offers
// the right options per source, the DB just validates membership.
export const INSIGHT_STATUSES = ['new', 'tracked', 'roadmap', 'shipped', 'dismissed', 'acknowledged', 'addressed'] as const;
export type InsightStatus = (typeof INSIGHT_STATUSES)[number];
export type InsightSource = 'external' | 'team';

export interface InsightItem {
  id: string;
  workspace_id: string;
  source: InsightSource;
  category: string;
  statement: string;
  quote: string | null;
  speaker: string | null;
  speaker_id: string | null;
  occurred_at: string | null;
  /** Where it was said — `source://fireflies/<id>`. Selected all along; declaring it is
   *  what lets a caller count the distinct CONVERSATIONS behind a theme rather than the
   *  rows, which is the difference between a pattern and one talkative call. */
  source_ref: string | null;
  source_system: string | null;
  /** Set once the insight belongs to a theme; null means it is still in the pool. */
  theme_id?: string | null;
  status: InsightStatus;
  status_changed_at: string | null;
  created_at: string | null;
}

// One insight → one stable key per workspace, so re-running extraction over the same
// call never creates a second row. Same recipe the markdown dedup uses (leading stem),
// namespaced by source+category so the identical sentence in two lanes stays distinct.
//
// The call it came from is part of the key when we know it. Without it, the second account to
// say the same thing in the same words was dropped as a duplicate of the first, which erased
// exactly the repetition that makes something a pattern. Re-running extraction over one call
// still maps to one row, because that call's ref is the same both times.
//
// With no call behind it (an agent's insight, GET-970), the account stands in for the call: the
// same point heard from a second account is that account's, not a duplicate of the first.
export function insightItemDedupKey(source: string, category: string, statement: string, sourceRef?: string | null, accountId?: string | null): string {
  const stem = String(statement || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);
  const ref = String(sourceRef || '').trim();
  const acct = String(accountId || '').trim();
  const key = ref ? `${source}|${category}|${stem}|${ref}` : acct ? `${source}|${category}|${stem}|acct:${acct}` : `${source}|${category}|${stem}`;
  return createHash('sha1').update(key).digest('hex');
}

// Insights — the workspace's self-knowledge, learned from calls.
//
// One row per (workspace, category). Each row is a running markdown doc that the
// insight extractor APPENDS to, and the Vault renders/edits like any other doc.
// This is the OPPOSITE direction from a foundation: a foundation is authored by
// the user and mirrored into Root; an insight is authored by Root (from calls)
// and can be mirrored out to the user's repo. Root is always the home.

export interface InsightDoc {
  id: string;
  workspace_id: string;
  category: string;
  title: string;
  body_md: string;
  version: number;
  updated_at: string | null;
  created_at?: string | null;
}

export interface ExtractedInsight {
  /** Resolved by a source adapter from checked evidence, never guessed by the model. */
  contactId?: string | null;
  companyId?: string | null;
  /** The person who said it, when known as an entity (an agent's person focus). */
  speakerId?: string | null;
  saidAt?: string | null;
  /** One of the INSIGHT_CATEGORY_KEYS. */
  category: string;
  /** The insight, as one crisp standalone sentence about US. */
  content: string;
  /** A short verbatim line from the transcript that supports it (provenance). */
  quote?: string | null;
  /** WHO said the quote — the external person's name. Provenance is a person + a
   *  date, not a channel-specific label like a meeting title (the same insight can
   *  come from a call, a chat, or an email). */
  speaker?: string | null;
}

// The workspace's own GTM context, assembled from its foundations, so a model knows who "us" is:
// the About us file (positioning, GET-1036), then the ICP (which carries the buyer + positioning in
// the canonical template). Returns null when the workspace has no meaningful self-context.
// The About us file (GET-1036), mirrored into `positioning`, first: who we are and what we have.
const CONTEXT_KINDS = ['positioning', 'icp'];
const CONTEXT_BUDGET = 4000;

export async function loadWorkspaceContext(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from('foundations')
    .select('kind, title, body_md')
    .eq('workspace_id', workspaceId)
    .in('kind', CONTEXT_KINDS);
  const rows = (data as { kind: string; title: string | null; body_md: string | null }[] | null) || [];
  if (!rows.length) return null;
  const byKind = new Map(rows.map(r => [r.kind, r]));
  const parts: string[] = [];
  let used = 0;
  for (const kind of CONTEXT_KINDS) {
    const r = byKind.get(kind);
    // Strip the Root-managed learned block from the ICP — the human-authored half is
    // the identity signal; the learned coefficients are noise for this purpose.
    let body = (r?.body_md || '').replace(/<!--\s*root:icp start[\s\S]*?root:icp end\s*-->/gi, '').trim();
    if (!body || body.length < 40) continue;
    const remaining = CONTEXT_BUDGET - used;
    if (remaining <= 0) break;
    if (body.length > remaining) body = body.slice(0, remaining) + '…';
    const heading = (r?.title || kind).toUpperCase();
    parts.push(`## ${heading}\n${body}`);
    used += body.length;
  }
  const text = parts.join('\n\n').trim();
  // Guard: a stub ICP that is just the empty template scaffold is not real context.
  return text.length >= 80 ? text : null;
}

/** Get one insight doc by category (with body). Returns null if not created yet. */
async function getInsight(
  supabase: SupabaseClient,
  workspaceId: string,
  category: string,
): Promise<InsightDoc | null> {
  const cat = normalizeInsightCategory(category);
  if (!cat) return null;
  const { data, error } = await supabase
    .from('insights')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('category', cat)
    .maybeSingle();
  if (error) throw error;
  return (data as InsightDoc) || null;
}

/** Upsert an insight doc's full body (used by the Vault editor). */
async function upsertInsight(
  supabase: SupabaseClient,
  workspaceId: string,
  category: string,
  body_md: string,
): Promise<InsightDoc> {
  const cat = normalizeInsightCategory(category);
  if (!cat) throw new Error('invalid_insight_category');
  const { data: existing } = await supabase
    .from('insights')
    .select('version')
    .eq('workspace_id', workspaceId)
    .eq('category', cat)
    .maybeSingle();
  const now = new Date().toISOString();
  const row = {
    workspace_id: workspaceId,
    category: cat,
    title: insightCategoryLabel(cat),
    body_md,
    version: existing ? (existing as { version: number }).version + 1 : 1,
    updated_at: now,
  };
  const { data, error } = await supabase
    .from('insights')
    .upsert(row, { onConflict: 'workspace_id,category' })
    .select('*')
    .single();
  if (error) throw error;
  return data as InsightDoc;
}

// One appended bullet. Kept deliberately plain-markdown so the doc stays readable
// and hand-editable in the Vault, and so a repo mirror is a clean .md file.
// ISO timestamp → "Jul 24, 2026". Provenance is a person + a date, never a
// channel-specific label (the same insight can come from a call, chat, or email).
function isoToDay(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function formatBullet(item: ExtractedInsight, opts: { occurredAt?: string | null } = {}): string {
  const quote = item.quote ? ` — "${item.quote.trim().replace(/\s+/g, ' ').slice(0, 240)}"` : '';
  const who = (item.speaker || '').trim();
  const day = isoToDay(opts.occurredAt);
  // Attribute to the person and the date — not the meeting title.
  const prov = [who, day].filter(Boolean).join(', ');
  const src = prov ? ` (${prov})` : '';
  return `- ${item.content.trim()}${quote}${src}`;
}

/**
 * Append extracted insights to their category docs. Groups items by category,
 * skips near-duplicates already present in the doc, bumps version, and stamps the
 * update. Returns the number of bullets actually written.
 */
export async function appendInsights(
  supabase: SupabaseClient,
  workspaceId: string,
  items: ExtractedInsight[],
  opts: {
    sourceLabel?: string | null;
    occurredAt?: string | null;
    /** Where these were extracted FROM — `source://fireflies/<id>`. Carried onto every row so
     *  a quoted insight can reach the call it came out of. See NewInsightItem.source_ref. */
    sourceRef?: string | null;
    sourceSystem?: string | null;
    /** Conversation sources with edit/delete reconciliation use the structured store only. */
    structuredOnly?: boolean;
    strict?: boolean;
  } = {},
): Promise<number> {
  const byCat = new Map<string, ExtractedInsight[]>();
  for (const it of items) {
    const cat = normalizeInsightCategory(it.category);
    if (!cat || !it?.content || typeof it.content !== 'string' || it.content.trim().length < 8) continue;
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push({ ...it, category: cat });
  }
  if (byCat.size === 0) return 0;

  let written = 0;
  const allRows: ExtractedInsight[] = [];
  for (const [cat, catItems] of byCat) {
    allRows.push(...catItems);
    if (opts.structuredOnly) continue;
    const existing = await getInsight(supabase, workspaceId, cat);
    const body = existing?.body_md ?? '';
    // Cheap dedup: skip an insight whose leading clause already appears verbatim.
    const seen = body.toLowerCase();
    const fresh = catItems.filter(it => {
      const stem = it.content.trim().toLowerCase().slice(0, 60);
      return stem.length > 0 && !seen.includes(stem);
    });
    if (fresh.length === 0) continue;

    const bullets = fresh.map(it => formatBullet(it, { occurredAt: opts.occurredAt })).join('\n');
    const nextBody = body.trim() ? `${body.trim()}\n${bullets}\n` : `${bullets}\n`;
    await upsertInsight(supabase, workspaceId, cat, nextBody);
    written += fresh.length;
  }
  // The markdown doc stays the Vault-editable mirror and keeps its own "already said" filter.
  // The structured store is what the Insights page counts, so it gets EVERY insight: the doc's
  // filter used to decide both, and a second account repeating a point never reached the page.
  // Its own dedup key (per call) keeps a re-run of the same call from doubling anything.
  const stored = await upsertInsightItems(supabase, workspaceId, allRows.map(it => ({
    source: 'external', category: normalizeInsightCategory(it.category) || it.category,
    statement: it.content, quote: it.quote ?? null, speaker: it.speaker ?? null,
    ...(it.contactId ? { contact_id: it.contactId } : {}),
    ...(it.companyId ? { company_id: it.companyId } : {}),
    ...(it.speakerId ? { speaker_id: it.speakerId } : {}),
    occurred_at: it.saidAt ?? opts.occurredAt ?? null,
    source_ref: opts.sourceRef ?? null,
    source_system: opts.sourceSystem ?? null,
    kind: normalizeInsightKind((it as { kind?: string }).kind),
  }))).catch(error => { if (opts.strict) throw error; return 0; });
  return Math.max(stored, written);
}

// ── Agent-written insights (GET-970) ─────────────────────────────────────────

export interface AgentInsightInput {
  category?: unknown; content?: unknown; quote?: unknown; speaker?: unknown;
  /** Who said it or which account it is about, when it differs from the request's focus. */
  focus?: unknown;
}
export type PreparedAgentInsights =
  | { ok: true; items: ExtractedInsight[]; sourceRef: string | null; sourceSystem: string | null; submitted: number }
  | { ok: false; status: number; error: string; detail: string; focus?: string };

type AgentFocus = { ok: true; contactId: string | null; companyId: string; names: string[] } | { ok: false; status: number; error: string; detail: string };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Tie insights an agent writes (POST /v2/insights, MCP record_insight, the in-app agent) to the
 * account they came from. A call's insights get their account from the call's attendees; an agent's
 * have no call behind them, so without a focus they reached no account and `GET /v2/insights`, which
 * lists account-tied insights only, never showed the agent what it wrote.
 *
 * `focus` is an identifier (entity id, email, domain, LinkedIn URL), never a bare name, and a read
 * never mints an entity. A person is the contact, and their one current company the account; a
 * company is the account. A focus with no account, on our own side, or out of the caller's sight
 * (`canSee`) is refused, since an insight there could never be read back or would count us as a
 * customer. A per-insight focus overrides the request's. Every insight needs one, or nothing is
 * written: a half-written batch is worse than a clear error.
 */
export async function prepareAgentInsights(
  supabase: SupabaseClient,
  workspaceId: string,
  body: { insights?: unknown; focus?: unknown; source_ref?: unknown },
  opts: { canSee?: (entityId: string) => Promise<boolean> } = {},
): Promise<PreparedAgentInsights> {
  const raw = Array.isArray(body.insights) ? (body.insights as AgentInsightInput[]) : [];
  const valid = raw.filter(i => i && typeof i.content === 'string' && i.content.trim().length >= 8);
  if (!valid.length) {
    return { ok: false, status: 400, error: 'no_valid_insights', detail: 'each insight needs a category and content (8+ characters)' };
  }
  const shared = text(body.focus);
  const resolved = new Map<string, AgentFocus>();
  let internal: Awaited<ReturnType<typeof loadInternalSpeakers>> | null = null;
  const items: ExtractedInsight[] = [];
  for (const i of valid) {
    const own = text(i.focus);
    const focus = own ?? shared;
    if (!focus) {
      return { ok: false, status: 400, error: 'focus_required', detail: 'name who said it or the account it is about: an email, domain, LinkedIn URL or entity id, on the request or on each insight' };
    }
    if (!detectIdentifier(focus)) {
      return { ok: false, status: 400, error: 'invalid_focus', focus, detail: 'provide an entity id, email, LinkedIn URL or domain, not a bare name' };
    }
    if (!resolved.has(focus)) {
      internal ??= await loadInternalSpeakers(supabase, workspaceId);
      resolved.set(focus, await insightAccountOf(supabase, workspaceId, focus, internal, opts.canSee));
    }
    const acct = resolved.get(focus)!;
    if (!acct.ok) return { ok: false, status: acct.status, error: acct.error, focus, detail: acct.detail };
    const speaker = text(i.speaker);
    items.push({
      category: String(i.category ?? ''),
      content: String(i.content).trim(),
      quote: text(i.quote),
      speaker,
      contactId: acct.contactId,
      companyId: acct.companyId,
      // The focus person is the speaker unless the insight credits someone else: a shared focus on
      // the champion must not claim the line said by "their CFO".
      speakerId: acct.contactId && (own || !speaker || acct.names.includes(speaker.toLowerCase())) ? acct.contactId : null,
    });
  }
  const sourceRef = text(body.source_ref);
  // A source:// ref names its system (source://fireflies/<id>); a git:// or other ref names none.
  const sourceSystem = /^source:\/\/([a-z0-9_-]+)\//i.exec(sourceRef ?? '')?.[1]?.toLowerCase() ?? null;
  return { ok: true, items, sourceRef, sourceSystem, submitted: raw.length };
}

const NOT_FOUND: AgentFocus = { ok: false, status: 404, error: 'focus_not_found', detail: 'no person or company in this workspace has that identifier' };

/** The live entity behind a merged one, or null when the chain ends nowhere. */
async function liveEntity(supabase: SupabaseClient, workspaceId: string, id: string): Promise<{ id: string; type: string } | null> {
  let cur: string | null = id;
  for (let hop = 0; cur && hop < 5; hop++) {
    const { data } = await supabase.from('entities').select('id, type, status, merged_into')
      .eq('workspace_id', workspaceId).eq('id', cur).maybeSingle();
    const e = data as { id: string; type: string; status: string; merged_into: string | null } | null;
    if (!e) return null;
    if (e.status !== 'merged') return { id: e.id, type: e.type };
    cur = e.merged_into;
  }
  return null;
}

/** A focus → the contact and company an insight is tied to, or why it can't be. */
async function insightAccountOf(
  supabase: SupabaseClient,
  workspaceId: string,
  focus: string,
  internal: { ids: Set<string>; emails: Set<string>; domains: Set<string> },
  canSee?: (entityId: string) => Promise<boolean>,
): Promise<AgentFocus> {
  const ours: AgentFocus = { ok: false, status: 400, error: 'focus_is_internal', detail: 'that is one of our own people or our own company; name the customer or prospect who said it' };
  const f = focus.trim().toLowerCase();
  if (internal.emails.has(f) || internal.domains.has(f.includes('@') ? f.split('@')[1] : f)) return ours;
  const r = await resolveFocus(supabase, workspaceId, focus);
  if (r.status !== 'resolved') return NOT_FOUND;
  const entity = await liveEntity(supabase, workspaceId, r.entity_id);
  if (!entity || (entity.type !== 'person' && entity.type !== 'company')) return NOT_FOUND;
  if (internal.ids.has(entity.id)) return ours;
  let contactId: string | null = null, companyId: string | null = null;
  const names: string[] = [];
  if (entity.type === 'company') companyId = entity.id;
  else {
    contactId = entity.id;
    const { data } = await supabase.from('relationships').select('to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at').is('valid_to', null)
      .eq('from_entity_id', entity.id).limit(10);
    const employers = [...new Set(((data as { to_entity_id: string }[] | null) ?? []).map(x => x.to_entity_id))];
    if (employers.length !== 1) {
      return { ok: false, status: 422, error: 'focus_has_no_account', detail: employers.length ? 'that person works at more than one company; focus the company (its domain) instead' : 'that person has no company on record; focus their company (its domain) instead' };
    }
    companyId = employers[0];
    const { data: cl } = await supabase.from('claims').select('property, value')
      .eq('workspace_id', workspaceId).eq('entity_id', entity.id).in('property', ['name', 'first_name', 'last_name']).is('invalid_at', null);
    const part = Object.fromEntries(((cl as { property: string; value: unknown }[] | null) ?? [])
      .filter(c => typeof c.value === 'string').map(c => [c.property, String(c.value).trim().toLowerCase()]));
    const full = part.name || [part.first_name, part.last_name].filter(Boolean).join(' ');
    for (const n of [full, part.first_name]) if (n) names.push(n);
  }
  if (internal.ids.has(companyId)) return ours;
  const { data: doms } = await supabase.from('entity_identifiers').select('value')
    .eq('workspace_id', workspaceId).eq('entity_id', companyId).eq('kind', 'domain').eq('status', 'active');
  if (((doms as { value: string }[] | null) ?? []).some(d => internal.domains.has(String(d.value).toLowerCase()))) return ours;
  // Out of sight reads as not found, so a member key learns nothing about accounts it can't see.
  if (canSee && !(await canSee(companyId))) return NOT_FOUND;
  return { ok: true, contactId, companyId, names };
}

// ── Structured store (insight_items) ─────────────────────────────────────────

const ITEM_COLS = 'id, workspace_id, source, category, statement, quote, speaker, speaker_id, occurred_at, source_ref, source_system, status, status_changed_at, created_at';
/** PostgREST stops at 1000 rows without saying so; every list here pages. */
const INSIGHT_PAGE = 1000;

export interface NewInsightItem {
  contact_id?: string | null;
  company_id?: string | null;
  speaker_id?: string | null;
  source: InsightSource;
  category: string;
  statement: string;
  quote?: string | null;
  speaker?: string | null;
  occurred_at?: string | null;
  /**
   * Where the quote was said — `source://fireflies/<meeting_id>`, the same pointer shape
   * observations carry.
   *
   * ⚠️ Without this an insight is the richest evidence in the product and the least
   * checkable: the panel can show a reader the verbatim line and can never show them the
   * conversation it came out of. `source` does NOT stand in for it — that field holds
   * 'team' / 'external', which is who was talking, not where.
   */
  source_ref?: string | null;
  /** The system behind the ref (fireflies / gmail). Named separately so the panel can put a
   *  real logo on the row instead of labelling every insight "Team". */
  source_system?: string | null;
  /** For a product insight: bug, request, improvement or praise (GET-775). Null otherwise. */
  kind?: string | null;
}

/** What kind of product feedback an insight is (GET-775). A closed set; anything else is no kind. */
export const INSIGHT_KINDS = ['bug', 'request', 'improvement', 'praise'] as const;
export function normalizeInsightKind(input?: string | null): string | null {
  const k = String(input ?? '').trim().toLowerCase();
  if (!k) return null;
  if ((INSIGHT_KINDS as readonly string[]).includes(k)) return k;
  if (/request|feature|ask/.test(k)) return 'request';
  if (/bug|broken|error|slow/.test(k)) return 'bug';
  if (/improve|change|enhance/.test(k)) return 'improvement';
  if (/praise|love|positive/.test(k)) return 'praise';
  return null;
}

/**
 * Insert insight rows, one per distinct insight per workspace. Conflicts on the
 * dedup key are ignored, so re-running extraction over the same calls is a no-op.
 * Returns how many NEW rows landed.
 */
export async function upsertInsightItems(
  supabase: SupabaseClient,
  workspaceId: string,
  items: NewInsightItem[],
): Promise<number> {
  const rows = items
    .filter(it => it && typeof it.statement === 'string' && it.statement.trim().length >= 8)
    .map(it => {
      const statement = it.statement.trim();
      return {
        workspace_id: workspaceId,
        source: it.source,
        category: it.category,
        statement,
        quote: it.quote?.trim() || null,
        speaker: it.speaker?.trim() || null,
        ...(it.contact_id ? { contact_id: it.contact_id } : {}),
        ...(it.company_id ? { company_id: it.company_id } : {}),
        ...(it.speaker_id ? { speaker_id: it.speaker_id } : {}),
        occurred_at: it.occurred_at || null,
        source_ref: it.source_ref || null,
        source_system: it.source_system || null,
        dedup_key: insightItemDedupKey(it.source, it.category, statement, it.source_ref, it.company_id ?? it.contact_id),
        ...(normalizeInsightKind(it.kind) ? { kind: normalizeInsightKind(it.kind) } : {}),
      };
    });
  if (!rows.length) return 0;
  const write = (rs: Record<string, unknown>[]) => supabase
    .from('insight_items')
    .upsert(rs, { onConflict: 'workspace_id,dedup_key', ignoreDuplicates: true })
    .select('id');
  let { data, error } = await write(rows);
  // Before the `kind` column exists (migration 2026_10_08_insight_items_kind.sql), store the
  // insight without it rather than lose it: the kind is a label, the insight is the point.
  if (error && rows.some(r => 'kind' in r) && /kind/.test(String((error as { message?: string }).message ?? ''))) {
    ({ data, error } = await write(rows.map(({ kind: _k, ...r }) => r)));
  }
  if (error) throw error;
  return (data as { id: string }[] | null)?.length ?? 0;
}

/** All structured insights for a workspace, optionally one source. Newest first. */
export async function listInsightItems(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: { source?: InsightSource } = {},
): Promise<InsightItem[]> {
  const out: InsightItem[] = [];
  // PostgREST stops at 1000 rows and does not say so. This read used to be a bare
  // select, so a workspace past a thousand insights silently lost the rest: a
  // workspace with well over a thousand had an Insights page — and a clusterer behind
  // it — that could only see 1,000. No error, no log line, hundreds of calls' worth of
  // learning simply absent. Page until the source runs out.
  for (let from = 0; ; from += INSIGHT_PAGE) {
    let q = supabase
      .from('insight_items')
      .select(ITEM_COLS)
      .eq('workspace_id', workspaceId).not('status', 'in', HIDDEN_INSIGHT_STATUS_LIST);
    if (opts.source) q = q.eq('source', opts.source);
    const { data, error } = await q
      .order('occurred_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      // id breaks ties, so a row can never sit on two pages or fall between them
      // when many insights share an occurred_at (a backfill stamps a whole call alike).
      .order('id', { ascending: true })
      .range(from, from + INSIGHT_PAGE - 1);
    if (error) throw error;
    const page = (data as InsightItem[]) || [];
    out.push(...page);
    if (page.length < INSIGHT_PAGE) break;
  }
  return out;
}
