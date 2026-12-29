// The GTM Brain from a workflow (GET-1409): an AI step that writes a brain section instead of a page.
//
// The Objections section is the one source for objections and the answers that work (GET-1400). The
// monthly "Objection playbook" workflow used to rewrite its own page (page:objection-playbook), so the
// page and the brain drifted. Its AI step now writes to the brain:
//   - `brain: "objections"` on the AI step (the playbook's shape since GET-1409), and
//   - the old shape, `page: { key: "objection-playbook" }`, read the same way, so workflows set up
//     before keep running and land in the brain. Nothing is migrated in the database.
// What it writes depends on who owns the workflow: an admin's workflow updates the items directly
// (each change a version, like an admin's edit); anyone else's writes SUGGESTED UPDATES a person
// accepts or dismisses. A test run writes nothing.
// The memory step reads the section (`brain: ["objections"]`, and the old `pages: ["objection-playbook"]`),
// so a run builds on what the brain already holds and coaching compares with it.
// Since GET-1410 each objection is a file, brain/objections/<name>.md: an update is a diff to it
// (the answer, the count, a quote with its source and date), a new objection a new file.

import { SECTIONS, itemKey, cleanEvidence, cleanFields } from './sections.mjs';
import { propose, applyDirect, listItems, importObjectionPage, prepareBrain } from './files.mjs';
import { eligibleReviewers } from './governance.mjs';
import { brainSection } from './read.mjs';
import { overlap } from './learn.mjs';
import { phrasingLine } from './match.mjs';
import { OBJECTION_PAGE_KEY } from '../services/objections.mjs';

/** The sections an AI step may WRITE to. Deliberately one: a Play may keep the answers to
 *  objections current, but must never rewrite the Voice or the Message pillars a person wrote. */
export const WORKFLOW_BRAIN_SECTIONS = ['objections'];

/** The sections a memory step may READ (GET-1513). Every section there is, taken from the one
 *  canonical list, so a new Brain section is readable the day it exists. Reading your own Brain is
 *  safe; writing it is not, which is why this is not the list above. */
export const READABLE_BRAIN_SECTIONS = SECTIONS.map(x => x.key);
const MAX_ITEMS = 25;
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ADMIN_ROLES = new Set(['founder', 'owner', 'admin']);

const sectionName = (v) => {
  const k = String(typeof v === 'string' ? v : v?.section ?? '').trim().toLowerCase();
  return WORKFLOW_BRAIN_SECTIONS.includes(k) ? k : null;
};
const pageKey = (p) => String(typeof p === 'string' ? p : p && typeof p === 'object' ? p.key ?? '' : '').trim().toLowerCase();

/**
 * The brain section an AI step writes to, or null: its `brain` setting, or the old Objection playbook
 * page setting (legacy: true). Pure.
 */
export function brainStepOf(c = {}) {
  const own = sectionName(c?.brain);
  if (own) return { section: own, legacy: false };
  if (c?.page && pageKey(c.page) === OBJECTION_PAGE_KEY) return { section: 'objections', legacy: true };
  return null;
}

/** The brain sections a memory step reads: `brain`, and the old Objection playbook page key. Pure. */
export function memoryBrainSections(spec = {}) {
  // A READ name, not a write one (GET-1513): a step may read any section, write only objections.
  const readName = (v) => {
    const k = String(typeof v === 'string' ? v : v?.section ?? '').trim().toLowerCase();
    return READABLE_BRAIN_SECTIONS.includes(k) ? k : null;
  };
  const own = (Array.isArray(spec?.brain) ? spec.brain : spec?.brain ? [spec.brain] : []).map(readName).filter(Boolean);
  const legacy = (spec?.pages ?? []).some(k => k === OBJECTION_PAGE_KEY) ? ['objections'] : [];
  return [...new Set([...own, ...legacy])];
}

/** What the AI step is told about its answer's format. It comes after the person's own instructions and wins. */
export const BRAIN_OBJECTIONS_FORMAT = `Your answer goes into the GTM Brain's Objections section, so its format is fixed, whatever the instructions above say about a page, sections or headings. Answer with JSON only, nothing around it:
{"objections":[{"title":"the theme in a few words, like Price, Data privacy, No proof yet, We can do this with tools we have","response":"the answer that worked, one or two sentences, or No answer has worked yet","status":"proven or hunch","raised":accounts that raised it this period as a number,"trend":"new, rising, steady or falling","what_buyers_say":"one or two lines","proof":"a customer, a document or a number the team already used, or empty","dont_say":"what not to say, or empty","quotes":[{"text":"the buyer's exact words","label":"who said it, call or email, the date","account":"their company"}],"accounts":["company"]}]}
One entry per underlying objection, biggest first: name it by its theme, not by one buyer's sentence, and put the different ways buyers say it in what_buyers_say and quotes. Use the title the GTM Brain already has when it is the same objection, even when the buyers' words differ. Proven only when what happened next shows the answer worked (a next step agreed on the call, the objection never came back, the deal moved); otherwise hunch. Never invent an answer or a quote: no buyer's words, no quote. Leave out an objection nothing new was said about this period. Say you, not we. No em dashes.`;

const unfence = (t) => String(t ?? '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

function fromJson(text) {
  const raw = unfence(text);
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let v;
  try { v = JSON.parse(raw.slice(a, b + 1)); } catch { return null; }
  const list = Array.isArray(v) ? v : Array.isArray(v?.objections) ? v.objections : null;
  if (!list) return null;
  return list.filter(o => o && typeof o === 'object' && clip(o.title, 160)).map(o => {
    const body = [
      o.what_buyers_say ? `**What buyers say:** ${clip(o.what_buyers_say, 1200)}` : null,
      o.proof ? `**Proof to use:** ${clip(o.proof, 800)}` : null,
      o.dont_say ? `**What not to say:** ${clip(o.dont_say, 800)}` : null,
    ].filter(Boolean).join('\n\n');
    return {
      title: clip(o.title, 160), body: body || null,
      fields: cleanFields('objections', { response: o.response, status: o.status, raised: o.raised, trend: o.trend }),
      evidence: { quotes: Array.isArray(o.quotes) ? o.quotes : [], accounts: Array.isArray(o.accounts) ? o.accounts : [] },
    };
  });
}

const QUOTE_RE = /[“"]([^”"\n]{12,400})[”"]/g;
/** The old page's format, one `##` section per objection: what an old workflow's prompt still asks for. */
function fromMarkdown(text) {
  const out = [];
  const parts = String(text ?? '').replace(/\r\n/g, '\n').split(/^##\s+/m).slice(1);
  for (const part of parts) {
    const [head, ...rest] = part.split('\n');
    const title = clip(String(head).replace(/[#*_]+/g, ''), 160);
    const body = rest.join('\n').trim();
    if (!title || !body || /^(overview|summary|how to use)/i.test(title)) continue;
    const answerLine = body.split('\n').find(l => /answer that worked|^\s*[-*]?\s*\**answer\b/i.test(l)) ?? '';
    const response = answerLine.replace(/^[\s\-*]*\**[^:]*answer[^:]*:\**\s*/i, '').replace(/\*\*/g, '').trim();
    const status = /\bproven\b/i.test(answerLine) ? 'proven' : /\bhunch\b/i.test(answerLine) ? 'hunch' : null;
    const quotes = [...body.matchAll(QUOTE_RE)].map(m => {
      const after = body.slice(m.index + m[0].length, m.index + m[0].length + 160).split('\n')[0];
      const label = /^\s*[—–-]?\s*\(?([^)\n]{3,120})\)?/.exec(after)?.[1] ?? null;
      return { text: m[1], label: label ? clip(label, 120) : null };
    });
    out.push({ title, body, fields: cleanFields('objections', { response: response || null, status, ...(/\bquiet\b/i.test(title + body.slice(0, 80)) ? { trend: 'falling' } : {}) }), evidence: { quotes } });
  }
  return out;
}

/**
 * The AI step's answer as Objections items: the JSON format, else the old page's ## sections.
 * -> [{ title, body, fields, evidence }] (at most 25). Pure.
 */
export function parseBrainObjections(text) {
  const items = fromJson(text) ?? fromMarkdown(text);
  const seen = new Set();
  return items.filter(i => { const k = itemKey(i.title); if (!k || seen.has(k)) return false; seen.add(k); return true; }).slice(0, MAX_ITEMS);
}

/** The existing item an answer is about: the same key, or mostly the same words. Pure. */
export function matchItem(items, title) {
  const key = itemKey(title);
  return items.find(i => i.key === key) ?? items.find(i => overlap(title, i.title) >= 0.5 || overlap(i.title, title) >= 0.5) ?? null;
}

/** Is this person an admin of the workspace (founder, owner or admin)? */
export async function isWorkspaceAdmin(db, ws, userId) {
  if (!userId) return false;
  try {
    const r = await db.from('workspace_members').select('role').eq('workspace_id', ws).eq('user_id', userId).maybeSingle();
    return ADMIN_ROLES.has(String(r?.data?.role ?? '').toLowerCase());
  } catch { return false; }
}

/** Is the brain there (the files' path column and the suggestions table)? A self-hosted database without the migration has none. */
export async function brainReady(db, ws) {
  try {
    const a = await db.from('workspace_context_files').select('id, path').eq('workspace_id', ws).limit(1);
    const b = await db.from('brain_proposals').select('id, path').eq('workspace_id', ws).limit(1);
    return !a?.error && !b?.error;
  } catch { return false; }
}

/**
 * Write a workflow's answer to a brain section. `owner`: the workflow's owner (user id); an admin's
 * workflow saves the items (a version each), anyone else's suggests them. `dry`: a test run, nothing
 * written. -> { section, mode: 'updates' | 'proposals', found, saved, proposed, merged, skipped, detail, items }
 */
export async function writeWorkflowToBrain(db, ws, { section = 'objections', text, owner = null, workflow = null, dry = false } = {}) {
  const found = section === 'objections' ? parseBrainObjections(text) : [];
  // GET-1964: in a multi-reviewer workspace, a scheduled workflow is an agent write and always
  // routes through proposals rather than overwriting accepted shared Brain content silently.
  const reviewers = await eligibleReviewers(db, ws);
  const admin = reviewers.length < 2 && await isWorkspaceAdmin(db, ws, owner);
  const mode = admin ? 'updates' : 'proposals';
  const out = { section, mode, found: found.length, saved: 0, proposed: 0, merged: 0, skipped: 0, items: [] };
  const name = clip(workflow?.name ?? 'a workflow', 80);
  const why = `From the workflow "${name}"`;
  if (!dry) await importObjectionPage(db, ws).catch(() => 0);   // the old page's answers first, once
  const have = dry ? [] : await listItems(db, ws, section).catch(() => []);
  // A Play's write is Root's (it runs on a schedule), not its owner's own (GET-1525).
  const actor = { userId: owner, kind: 'agent', name, via: 'workflow' };
  for (const it of found) {
    const match = matchItem(have, it.title);
    const evidence = cleanEvidence({ ...it.evidence, sources: [{ title: `Workflow: ${name}` }] });
    // Matched under another title: the AI step's words are kept as another way buyers put it (GET-1429).
    const fields = match && match.title !== it.title ? { ...it.fields, phrasings: [phrasingLine({ title: it.title, evidence: it.evidence })] } : it.fields;
    const row = { title: match?.title ?? it.title, kind: match ? 'update' : 'new' };
    out.items.push(row);
    if (dry) continue;
    try {
      // No match by name: the brain matches by meaning (files.mjs matchNewFile) before it makes a new file.
      if (admin) {
        const r = await applyDirect(db, ws, { ...(match ? { item_id: match.id } : { section }), title: match?.title ?? it.title, body: match ? null : it.body ?? null,
          fields, evidence, source: name }, actor, { note: why, origin: 'workflow' });
        if (r.matched) Object.assign(row, { title: r.matched.title, kind: 'update' });
        if (r.changed) out.saved++; else out.skipped++;
      } else {
        const r = await propose(db, ws, { section, title: match?.title ?? it.title, ...(match ? { item_id: match.id } : {}), body: match ? null : it.body ?? null, fields, evidence, source: name },
          actor, { origin: 'workflow', reason: why });
        if (r.matched) Object.assign(row, { title: r.matched.title, kind: 'update' });
        if (r.skipped) out.skipped++; else if (r.merged) out.merged++; else out.proposed++;
      }
    } catch (e) {
      // One item the brain refuses never loses the others.
      console.warn('[brain] workflow item not written:', e?.code ?? e?.message ?? e);
      out.failed = (out.failed ?? 0) + 1;
    }
  }
  out.detail = brainDetail(out, { dry });
  return out;
}

/** The step's line on the run: "Suggested 3 updates to Objections in the GTM Brain". Pure. */
export function brainDetail(r, { dry = false } = {}) {
  const label = r.section === 'objections' ? 'Objections' : r.section;
  if (!r.found) return `Found no objection to add to ${label} in the GTM Brain`;
  if (dry) return r.mode === 'updates' ? `Would update ${plural(r.found, 'objection')} in the GTM Brain` : `Would suggest ${plural(r.found, 'update')} to ${label} in the GTM Brain`;
  if (r.mode === 'updates') return r.saved ? `Updated ${plural(r.saved, 'objection')} in the GTM Brain` : `No change to ${label} in the GTM Brain`;
  const n = r.proposed + r.merged;
  return n ? `Suggested ${plural(n, 'update')} to ${label} in the GTM Brain` : `No change to ${label} in the GTM Brain`;
}

/** What the step hands on ({{steps.<id>.output}}, a Slack or email step after it): the objections in words. Pure. */
export function brainOutputText(r, parsed = []) {
  const head = r.mode === 'updates' ? 'Objections updated in the GTM Brain:' : 'Suggested updates to Objections in the GTM Brain (accept them in the GTM Brain):';
  if (!parsed.length) return brainDetail(r);
  const lines = parsed.map(i => {
    const st = i.fields?.status === 'proven' ? ' (Proven)' : i.fields?.status === 'hunch' ? ' (Hunch)' : '';
    return `- ${i.title}${i.fields?.response ? `: ${i.fields.response}${st}` : ''}`;
  });
  return [head, ...lines].join('\n');
}

/**
 * A brain folder as the memory step's text, or null when it has no files (or no tables). The old
 * Objection playbook page is imported first, once, so a first run builds on it.
 */
export async function brainMemoryText(db, ws, section) {
  try {
    await prepareBrain(db, ws);
    if (section === 'objections') await importObjectionPage(db, ws).catch(() => 0);
    // The legacy reader first (objections, personas, competitors: unchanged), then the files
    // themselves for every section it cannot see (GET-1520). Without that second read, signals,
    // pillars, keywords and the Voice came back empty, and a draft "in my voice" got none (GET-1513).
    let items = await listItems(db, ws, section);
    if (!items.length) items = (await brainSection(db, ws, section)).map((x) => ({ title: x.title, path: x.path, fields: x.fields, body: x.text }));
    if (!items.length) return null;
    const lines = [];
    for (const it of items) {
      lines.push(`### ${it.title}  [${it.path}]`);
      const f = Object.entries(it.fields ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('; ') : v}`);
      if (f.length) lines.push(f.join('\n'));
      const b = String(it.body ?? '').replace(/^#\s+.+\n+/, '').trim();
      if (b) lines.push(b.length > 900 ? `${b.slice(0, 899)}…` : b);
    }
    return { count: items.length, text: lines.join('\n') };
  } catch { return null; }
}

/** How this workspace sounds, for anything a buyer reads (GET-1513): the Voice rules and the
 *  Message pillars, from the GTM Brain. Null when the Brain holds neither, so a workspace that has
 *  written no Voice drafts exactly as it did before. Capped, because a draft is short. */
export async function brainVoiceText(db, ws, { budget = 2000 } = {}) {
  const parts = [];
  for (const section of ['voice', 'pillars']) {
    const b = await brainMemoryText(db, ws, section).catch(() => null);
    if (!b?.text) continue;
    const label = section === 'voice' ? 'How we sound' : 'What we say';
    parts.push(`## ${label}\n${b.text}`);
  }
  if (!parts.length) return null;
  const text = parts.join('\n\n');
  return text.length > budget ? `${text.slice(0, budget - 1)}…` : text;
}
