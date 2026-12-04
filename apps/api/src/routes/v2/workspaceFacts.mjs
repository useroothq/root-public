import { listNotes, saveNote, supersedeNote, deleteNote, getWorkspaceEntityId, systemReadContext } from '@useroothq/core';

// The workspace's own GTM facts (ICP, market, product, pricing, competitors, positioning) and the one
// write behind them, writeWorkspaceFact, used by the Cloud brains. The /v2/workspace/facts mount had
// no caller and was removed (GET-1765).

// Agent write-backs are observed/inferred, not directly typed by the user, so
// they're confident but not certain — they show as "inferred" until confirmed.
const WRITEBACK_CONFIDENCE = 0.9;

// Sections that ACCUMULATE (append a new entry each time) rather than evolve a
// single belief. "Notes" is a running log; everything else is one living doc.
const APPEND_SECTIONS = new Set(['Notes']);

// Section name → stable subject slot, e.g. "GTM Motion" → "gtm-motion".
const slugify = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Find the active fact a write-back should evolve. The agent passes a bare slot
// name ("pricing"); a foundation-created fact owns "playbook.pricing", so match
// either form so a write-back updates the existing belief instead of duplicating.
export function findSupersedable(active, subject) {
  if (!subject) return null;
  return (
    active.find(n => n.subject === subject) ||
    active.find(n => n.subject === `playbook.${subject}`) ||
    active.find(n => typeof n.subject === 'string' && n.subject.endsWith(`.${subject}`)) ||
    null
  );
}

// Write one GTM context section (evolve-or-append), shared by the POST /facts
// route and the ICP file-import endpoint. In "replace" mode the section evolves
// into a single living belief (old versions kept as history); in "append" mode
// it logs a new entry. `sourcePath` records the file this section was synced
// FROM (e.g. "context/icp.md"), persisted in note metadata so the write-back
// (export_icp_model) knows which file to update. If a later edit doesn't carry the
// path, it's preserved from the fact being superseded so provenance stays sticky.
export async function writeWorkspaceFact(supabase, workspaceId, opts = {}) {
  const { section, category, content, mode, subject, supersedes, confidence, source, sourcePath, syncedHash } = opts;
  const sectionName = String(section || category || 'Notes');
  const entityId = await getWorkspaceEntityId(supabase, workspaceId);
  if (!entityId) throw new Error('workspace_entity_not_found');

  const append = mode === 'append' || (mode == null && APPEND_SECTIONS.has(sectionName));
  const slug = subject ? String(subject) : (append ? undefined : slugify(sectionName));
  const conf = typeof confidence === 'number'
    ? Math.min(Math.max(confidence, 0), 1)
    : WRITEBACK_CONFIDENCE;

  // Replace mode collapses every active fact this section owns (the evolving
  // slot match PLUS legacy slotless facts in the same category) into one current
  // belief — otherwise they pile up beside the evolved one (the "replace just
  // appends" bug).
  let targetId = supersedes ? String(supersedes) : null;
  let extraVictims = [];
  let target = null;
  if (!append) {
    const active = await listNotes(supabase, workspaceId, { entityId, limit: 200 }, systemReadContext(workspaceId));
    const ownedBySection = active.filter(n =>
      n.id !== targetId && (
        (slug && (
          n.subject === slug ||
          n.subject === `playbook.${slug}` ||
          (typeof n.subject === 'string' && n.subject.endsWith(`.${slug}`))
        )) ||
        n.category === sectionName
      )
    );
    if (!targetId) targetId = ownedBySection.shift()?.id ?? null;
    extraVictims = ownedBySection.filter(n => n.id !== targetId);
    target = active.find(n => n.id === targetId) ?? null;
  }

  // Carry the source path forward when this write doesn't supply one, so a later
  // section write doesn't strip the file link recorded at import time.
  // Same for the synced content hash + model version (the drift baseline) — keep
  // them unless this write supersedes them.
  const carriedPath = sourcePath || target?.metadata?.source_path || null;
  const meta = {};
  if (carriedPath) meta.source_path = carriedPath;
  const carriedHash = syncedHash || target?.metadata?.synced_hash || null;
  if (carriedHash) meta.synced_hash = carriedHash;
  if (target?.metadata?.synced_model_version) meta.synced_model_version = target.metadata.synced_model_version;
  const metadata = Object.keys(meta).length ? meta : undefined;

  const params = {
    entityId,
    category: sectionName,
    content: String(content).trim(),
    source: source || 'agent',
    subject: slug,
    confidence: conf,
    ...(metadata ? { metadata } : {}),
  };

  const fact = targetId
    ? await supersedeNote(supabase, workspaceId, targetId, params)
    : await saveNote(supabase, workspaceId, params);

  for (const v of extraVictims) {
    await deleteNote(supabase, workspaceId, v.id);
  }

  return {
    fact,
    section: sectionName,
    mode: append ? 'append' : 'replace',
    superseded: Boolean(targetId),
    collapsed: extraVictims.length,
  };
}
