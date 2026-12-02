// Intel in the agent's own words (GET-1147), for a personal record that isn't a sale. The detail
// endpoints return the kept sections and whether they are fresh; the page asks for a rewrite when
// they are missing or stale, and the rewrite rebuilds the items here, from the same reads, never from
// what the browser sends. One model call through the model door, metered to the workspace.
import {
  intelItems, intelSectionsKey, buildIntelSectionsPrompt, parseIntelSections, loadIntelSections, saveIntelSections,
} from '@useroothq/core';
import { createMessage, messageText } from './llm.mjs';

/** The facts the Intel tab shows: the page's own filter (CompanyDetailView, PersonDetailView). Pure. */
export function intelFacts(notes = []) {
  return (notes ?? []).filter(n => {
    const m = n?.metadata ?? {};
    if (n?.intel === false) return false;
    return !m.doc_type && m.summary !== true && m.flag !== 'speaker_name_link' && m.signal_type !== 'health_adoption';
  });
}

/**
 * A teammate's Intel (GET-1159). Their calls with us are internal, so they go through the internal
 * summary, which files tasks and a memory summary, never facts: a teammate's record holds no fact
 * claims at all, only system fields (intent, stage, read markers, names) and action items, none of
 * which is Intel. What the page shows instead is what was said about them (memory mentions linked
 * to them, the Memory tab's rows: plans, moves, personal news), as items the Intel sections group.
 * Only mentions about them, never one about someone else on the same call. Pure.
 */
export function teammateMentionFacts(rows = [], entityId) {
  return (rows ?? []).filter(r => String(r.resolved_entity_id ?? r.about_entity_id ?? '') === String(entityId))
    .map(r => ({ id: `m:${r.id}`, content: String(r.why || r.quote || '').trim(), category: 'general', label: null,
      created_at: r.said_at ?? r.created_at ?? null, intel: true,
      metadata: { memory: true, quote: r.quote ?? null, speaker: r.speaker_uncertain ? null : (r.speaker ?? null), source_title: r.source_title ?? null } }))
    .filter(f => f.content);
}

/** The memory summary on a record (the claim the summary writer keeps), as { text, at }, or null. Pure. */
export function summaryFrom(row) {
  const v = row?.value;
  const text = typeof v === 'string' ? v : typeof v?.summary === 'string' ? v.summary : typeof v?.text === 'string' ? v.text : null;
  return text && text.trim() ? { text: text.trim(), at: row?.computed_at ?? row?.valid_from ?? null } : null;
}

/** The items the sections are written over, from a page's notes and relationship notes. Pure. */
export function itemsFor(notes, relationshipNotes) {
  return intelItems({ facts: intelFacts(notes), ours: relationshipNotes?.ours ?? [], aboutUs: relationshipNotes?.about_us ?? [] });
}

/** The kept sections for the page: { sections, fresh, written_at } or null. Never fails the page. */
export async function sectionsForPage(supabase, workspaceId, entityId, items) {
  if (!items.length) return null;
  return loadIntelSections(supabase, workspaceId, entityId, intelSectionsKey(items)).catch(() => null);
}

/** Write the sections now and keep them. Null when there is nothing to group or the answer was unusable. */
export async function writeSections(supabase, workspaceId, entityId, { name, relationship, items }, deps = {}) {
  if (!items.length) return null;
  const ask = deps.ask ?? (async (prompt) => messageText(await createMessage({
    meter: { workspaceId }, feature: 'intel-sections', max_tokens: 2000,
    accept: (t) => /"sections"/.test(t), messages: [{ role: 'user', content: prompt }],
  })));
  const sections = parseIntelSections(await ask(buildIntelSectionsPrompt({ name, relationship: relationship?.label ?? null, items })), items.map(i => i.id));
  if (!sections) return null;
  await (deps.save ?? saveIntelSections)(supabase, workspaceId, entityId, { sections, key: intelSectionsKey(items) });
  return { sections, fresh: true, written_at: new Date().toISOString() };
}
