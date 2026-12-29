// Multi-brain registry for the GTM Brain: multiple brains per workspace (e.g. Product Brain + Service Brain),
// with a default primary brain per workspace and optional shared files (like icp/core.md).

import { BrainError } from './files.mjs';
import { ICP_PATH } from './markdown.mjs';

export const BRAIN_KINDS = ['product', 'service', 'brand', 'custom'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRAIN_COLS = 'id, workspace_id, slug, name, kind, is_default, github_repo, scope_summary, template, charter, created_at, updated_at, archived_at';
const FALLBACK_COLS = 'id, workspace_id, slug, name, template, charter, created_at, updated_at, archived_at';

const isMissingSchema = (e) =>
  ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(e?.code) ||
  /does not exist|schema cache|column/i.test(String(e?.message ?? ''));

/** Normalize a brain slug to lowercase kebab-case (a-z, 0-9, hyphens). */
export function normalizeBrainSlug(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function shapeBrain(row, proposed = 0) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    name: row.name,
    kind: BRAIN_KINDS.includes(row.kind) ? row.kind : 'product',
    is_default: row.is_default === true || row.slug === 'gtm',
    github_repo: row.github_repo ?? null,
    scope_summary: String(row.scope_summary ?? ''),
    template: row.template ?? 'gtm',
    charter: row.charter ?? '',
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    proposed,
  };
}

async function selectBrains(db, ws) {
  let res = await db.from('brains').select(BRAIN_COLS).eq('workspace_id', ws).is('archived_at', null);
  if (res?.error && isMissingSchema(res.error)) {
    res = await db.from('brains').select(FALLBACK_COLS).eq('workspace_id', ws).is('archived_at', null);
    if (res?.error) return { rows: null, missing: true };
    return { rows: res.data ?? [], missing: false, legacy: true };
  }
  if (res?.error) throw new Error(res.error.message ?? String(res.error));
  return { rows: res?.data ?? [], missing: false, legacy: false };
}

/**
 * Ensure the workspace has an active default brain and return it.
 * Returns null gracefully if the `brains` table does not exist in a test/pre-migration DB.
 */
export async function ensureDefaultBrain(db, ws, { createdBy = null } = {}) {
  const { rows, missing, legacy } = await selectBrains(db, ws);
  if (missing) return null;
  const list = rows ?? [];
  const existing = list.find((b) => b.is_default) ?? list.find((b) => b.slug === 'gtm') ?? list[0] ?? null;
  if (existing) {
    if (!legacy && !existing.is_default) {
      await db.from('brains').update({ is_default: true }).eq('id', existing.id).eq('workspace_id', ws).catch?.(() => null);
      return shapeBrain({ ...existing, is_default: true });
    }
    return shapeBrain(existing);
  }
  const insertRow = legacy
    ? { workspace_id: ws, slug: 'gtm', name: 'Brain', template: 'gtm', ...(createdBy ? { created_by: createdBy } : {}) }
    : { workspace_id: ws, slug: 'gtm', name: 'Brain', template: 'gtm', kind: 'product', is_default: true, ...(createdBy ? { created_by: createdBy } : {}) };
  const { data, error } = await db.from('brains').insert(insertRow).select(legacy ? FALLBACK_COLS : BRAIN_COLS);
  if (error) {
    // Race condition: another request created the default brain concurrently.
    const retry = await selectBrains(db, ws);
    const hit = (retry.rows ?? []).find((b) => b.is_default) ?? (retry.rows ?? [])[0] ?? null;
    if (hit) return shapeBrain(hit);
    if (isMissingSchema(error)) return null;
    throw new Error(error.message ?? String(error));
  }
  return shapeBrain(Array.isArray(data) ? data[0] : data);
}

/**
 * List all active brains in the workspace (ensuring a default exists), with open proposal counts.
 */
export async function listWorkspaceBrains(db, ws) {
  await ensureDefaultBrain(db, ws);
  const { rows, missing } = await selectBrains(db, ws);
  if (missing || !rows?.length) return [];

  const sorted = [...rows].sort((a, b) => {
    const ad = a.is_default || a.slug === 'gtm' ? 1 : 0;
    const bd = b.is_default || b.slug === 'gtm' ? 1 : 0;
    if (ad !== bd) return bd - ad;
    return String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''));
  });
  const defaultBrain = sorted[0];

  // Count open proposals per brain (legacy rows with brain_id IS NULL belong to the default brain).
  const counts = new Map();
  try {
    const { data: props, error } = await db.from('brain_proposals')
      .select('id, brain_id')
      .eq('workspace_id', ws)
      .eq('status', 'proposed')
      .limit(2000);
    if (!error && Array.isArray(props)) {
      for (const p of props) {
        const bid = p.brain_id ?? defaultBrain?.id;
        if (bid) counts.set(bid, (counts.get(bid) ?? 0) + 1);
      }
    }
  } catch { /* counts are optional */ }

  return sorted.map((b) => shapeBrain(b, counts.get(b.id) ?? 0));
}

/**
 * Resolve a brain by slug or UUID, or return the workspace's default brain when ref is omitted.
 * Throws BrainError('brain_not_found', 404) when an explicit ref does not match any active brain.
 */
export async function resolveBrain(db, ws, brainRef = null) {
  const ref = String(brainRef ?? '').trim();
  if (!ref) return ensureDefaultBrain(db, ws);
  const { rows, missing } = await selectBrains(db, ws);
  if (missing) return null;
  const list = rows ?? [];
  const lower = ref.toLowerCase();
  const match = UUID_RE.test(ref)
    ? list.find((b) => b.id === ref)
    : list.find((b) => String(b.slug ?? '').toLowerCase() === lower);
  if (!match) {
    // Allow "gtm" to auto-ensure default brain on fresh workspaces.
    if (lower === 'gtm') return ensureDefaultBrain(db, ws);
    throw new BrainError('brain_not_found', 404);
  }
  return shapeBrain(match);
}

/**
 * Create a new secondary brain in the workspace.
 * Optionally links `brain/icp/core.md` to the primary brain's ICP file via `shared_source_file_id`.
 */
export async function createWorkspaceBrain(db, ws, {
  name,
  slug: rawSlug = null,
  kind = 'product',
  github_repo = null,
  scope_summary = '',
  share_icp = false,
  charter = '',
  createdBy = null,
} = {}) {
  const cleanName = String(name ?? '').trim().slice(0, 80);
  if (!cleanName) throw new BrainError('brain_name_required', 400);
  const cleanSlug = normalizeBrainSlug(rawSlug || cleanName);
  if (!cleanSlug) throw new BrainError('invalid_brain_slug', 400);
  const cleanKind = BRAIN_KINDS.includes(String(kind ?? '').toLowerCase()) ? String(kind).toLowerCase() : 'product';
  const cleanRepo = github_repo ? String(github_repo).trim().slice(0, 200) : null;
  const cleanScope = String(scope_summary ?? '').trim().slice(0, 500);

  const def = await ensureDefaultBrain(db, ws, { createdBy });
  const { rows } = await selectBrains(db, ws);
  if ((rows ?? []).some((b) => String(b.slug ?? '').toLowerCase() === cleanSlug)) {
    throw new BrainError('brain_slug_taken', 409);
  }

  const insertRow = {
    workspace_id: ws,
    slug: cleanSlug,
    name: cleanName,
    kind: cleanKind,
    is_default: !def,
    github_repo: cleanRepo,
    scope_summary: cleanScope,
    template: 'gtm',
    charter: String(charter ?? '').slice(0, 500),
    ...(createdBy ? { created_by: createdBy } : {}),
  };
  const { data, error } = await db.from('brains').insert(insertRow).select(BRAIN_COLS);
  if (error) {
    if (error.code === '23505') throw new BrainError('brain_slug_taken', 409);
    throw new Error(error.message ?? String(error));
  }
  const brain = shapeBrain(Array.isArray(data) ? data[0] : data, 0);

  // Optional: mount primary brain's icp/core.md via shared_source_file_id.
  if (share_icp && def && brain && def.id !== brain.id) {
    try {
      const { data: srcRows } = await db.from('workspace_context_files')
        .select('id, title, body, created_by')
        .eq('workspace_id', ws)
        .eq('path', ICP_PATH)
        .or(`brain_id.eq.${def.id},brain_id.is.null`)
        .limit(1);
      const src = srcRows?.[0] ?? null;
      if (src) {
        await db.from('workspace_context_files').insert({
          workspace_id: ws,
          brain_id: brain.id,
          shared_source_file_id: src.id,
          path: ICP_PATH,
          title: src.title || 'ICP',
          kind: 'reference',
          folder: 'GTM Brain',
          visibility: 'workspace',
          body: src.body ?? '',
          created_by: createdBy ?? src.created_by,
          updated_by: createdBy ?? src.created_by,
        });
      }
    } catch { /* linking ICP is best-effort if source doesn't exist yet */ }
  }

  return brain;
}

/**
 * Update a workspace brain's editable metadata (name, kind, scope_summary, charter, github_repo).
 * Works on both default and secondary brains.
 */
export async function updateWorkspaceBrain(db, ws, brainRef, {
  name,
  kind,
  scope_summary,
  charter,
  github_repo,
} = {}) {
  const brain = await resolveBrain(db, ws, brainRef);
  if (!brain) throw new BrainError('brain_not_found', 404);

  const patch = { updated_at: new Date().toISOString() };
  if (name !== undefined) {
    const cleanName = String(name ?? '').trim().slice(0, 80);
    if (!cleanName) throw new BrainError('brain_name_required', 400);
    patch.name = cleanName;
  }
  if (kind !== undefined) {
    const cleanKind = String(kind ?? '').trim().toLowerCase();
    if (!BRAIN_KINDS.includes(cleanKind)) throw new BrainError('invalid_brain_kind', 400);
    patch.kind = cleanKind;
  }
  if (scope_summary !== undefined) {
    patch.scope_summary = String(scope_summary ?? '').trim().slice(0, 500);
  }
  if (charter !== undefined) {
    patch.charter = String(charter ?? '').trim().slice(0, 2000);
  }
  if (github_repo !== undefined) {
    patch.github_repo = github_repo ? String(github_repo).trim().slice(0, 200) : null;
  }

  let res = await db.from('brains')
    .update(patch)
    .eq('workspace_id', ws)
    .eq('id', brain.id)
    .select(BRAIN_COLS);
  if (res?.error && isMissingSchema(res.error)) {
    const legacyPatch = { updated_at: patch.updated_at };
    if (patch.name !== undefined) legacyPatch.name = patch.name;
    if (patch.charter !== undefined) legacyPatch.charter = patch.charter;
    res = await db.from('brains')
      .update(legacyPatch)
      .eq('workspace_id', ws)
      .eq('id', brain.id)
      .select(FALLBACK_COLS);
  }
  if (res?.error) throw new Error(res.error.message ?? String(res.error));
  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!row) throw new BrainError('brain_not_found', 404);
  return shapeBrain(row, brain.proposed ?? 0);
}

/**
 * Permanently delete a secondary brain in the workspace (cascades its files and open proposals).
 * Refuses to delete the workspace's default/primary brain.
 */
export async function deleteWorkspaceBrain(db, ws, brainRef) {
  const brain = await resolveBrain(db, ws, brainRef);
  if (!brain) throw new BrainError('brain_not_found', 404);
  if (brain.is_default) throw new BrainError('cannot_delete_default_brain', 400);

  const { error } = await db.from('brains')
    .delete()
    .eq('workspace_id', ws)
    .eq('id', brain.id);
  if (error) throw new Error(error.message ?? String(error));
  return { deleted: true, id: brain.id, slug: brain.slug, name: brain.name };
}

const SCOPE_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'like', 'such', 'your', 'our',
  'are', 'was', 'have', 'has', 'not', 'but', 'all', 'any', 'can', 'will', 'about', 'only',
]);
const scopeTokens = (text) =>
  [...new Set((String(text ?? '').toLowerCase().match(/[a-z0-9][a-z0-9+/_-]{1,}/g) ?? []).filter((t) => t.length >= 2 && !SCOPE_STOP.has(t)))];

/**
 * Build a compact classification prompt for routing an insight or proposal to one of the
 * workspace's brains based on their slug, name, kind, and scope_summary. Pure.
 */
export function buildBrainClassificationPrompt({ title = '', path = '', reason = '', text = '' } = {}, brains = []) {
  const lines = brains.map((b) =>
    `- slug="${b.slug}" | name="${b.name}" | kind=${b.kind}${b.is_default ? ' (default)' : ''} | scope="${b.scope_summary || b.charter || b.name}"`,
  );
  return [
    'Classify which workspace Brain this insight/proposal belongs to. Reply with strict JSON only: {"brain":"<slug>"}',
    'Brains:',
    ...lines,
    '',
    `Path: ${path || '(unspecified)'}`,
    `Title: ${String(title ?? '').slice(0, 200)}`,
    ...(reason ? [`Reason: ${String(reason).slice(0, 300)}`] : []),
    `Content: ${String(text ?? '').slice(0, 1400)}`,
  ].join('\n');
}

/**
 * Route an incoming proposal or insight to the right brain in a multi-brain workspace.
 * - Single-brain workspaces return the default brain immediately.
 * - Shared paths (like brain/icp/core.md) route to the primary/default brain so shared edits stay single-source.
 * - When `classifyFn` is provided, uses the LLM classification prompt over all brains + scope_summary.
 * - Falls back deterministically to token overlap against each brain's scope_summary/name/kind.
 */
export async function classifyBrainForProposal(item = {}, brains = [], { classifyFn = null } = {}) {
  const list = Array.isArray(brains) ? brains.filter(Boolean) : [];
  if (!list.length) return null;
  const def = list.find((b) => b.is_default) ?? list[0];
  if (list.length === 1) return def;

  // Shared ICP path always routes to the primary brain (secondary brains mount it via shared_source_file_id).
  const p = String(item?.path ?? '');
  if (p === ICP_PATH) return def;

  const evidenceQuotes = Array.isArray(item?.evidence?.quotes)
    ? item.evidence.quotes.map((q) => q?.text ?? '').join(' ')
    : '';
  const bodyText = [item?.title, item?.reason, item?.body, item?.replace, item?.text, evidenceQuotes].filter(Boolean).join('\n');

  if (typeof classifyFn === 'function') {
    try {
      const prompt = buildBrainClassificationPrompt({
        title: item?.title ?? '',
        path: p,
        reason: item?.reason ?? '',
        text: bodyText,
      }, list);
      const raw = await classifyFn(prompt);
      const str = typeof raw === 'string' ? raw : raw?.brain ? JSON.stringify(raw) : '';
      const m = str.match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        const slug = String(parsed?.brain ?? '').trim().toLowerCase();
        const hit = list.find((b) => String(b.slug ?? '').toLowerCase() === slug);
        if (hit) return hit;
      }
    } catch { /* fall back to deterministic scope_summary matching */ }
  }

  // Deterministic fallback: score each brain by overlap with its scope_summary + name + kind.
  const hay = `${p} ${bodyText}`.toLowerCase();
  const hayTokens = new Set(scopeTokens(hay));
  let bestBrain = def;
  let bestScore = 0;
  for (const b of list) {
    const tokens = scopeTokens(`${b.name} ${b.slug.replace(/-/g, ' ')} ${b.scope_summary ?? ''} ${b.charter ?? ''}`);
    let score = 0;
    for (const tok of tokens) {
      if (hayTokens.has(tok) || (tok.length >= 4 && hay.includes(tok))) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestBrain = b;
    }
  }
  return bestBrain;
}

const SERVICE_CUES_RE = /\b(service model|agency|done[- ]for[- ]you|dfy|retainer|consulting|advisory|implementation service|private server|managed deployment|engagement model|client delivery|outreach service|agency partnership|white[- ]glove|bespoke|custom build)\b/i;
const PRODUCT_CUES_RE = /\b(product adoption|self[- ]serve|open[- ]source|onboarding|pricing tier|\$99|\$249|voice of customer|feedback loop|mcp|api|feature request|bug|ui|ux|dashboard|workspace|chrome extension|integration|sync|plugin|app)\b/i;

/**
 * Deterministic, fast multi-brain classifier for Voice of Customer themes.
 * Uses each workspace brain's `scope_summary`, `name`, `slug`, and `kind` (`product` vs `service`)
 * so Voice themes automatically route to the right Brain (or `'shared'` when genuinely cross-cutting).
 * Pure and synchronous so it can run both during backfill and live projection with zero extra latency.
 */
export function classifyBrainForTheme(theme = {}, brains = []) {
  const list = Array.isArray(brains) ? brains.filter(Boolean) : [];
  if (!list.length) return { brain: null, scope: 'auto' };
  const def = list.find((b) => b.is_default) ?? list[0];
  if (list.length === 1) return { brain: def, scope: 'auto' };

  const title = String(theme?.title ?? theme?.name ?? '').trim();
  const summary = String(theme?.summary ?? theme?.description ?? '').trim();
  const quotes = Array.isArray(theme?.sampleQuotes)
    ? theme.sampleQuotes.slice(0, 6).join(' ')
    : Array.isArray(theme?.evidence)
      ? theme.evidence.slice(0, 6).map((e) => e?.quote || e?.title || '').join(' ')
      : '';
  const hay = `${title}\n${summary}\n${quotes}`.toLowerCase();
  const titleLc = title.toLowerCase();
  const hayTokens = new Set(scopeTokens(hay));

  const scored = list.map((b) => {
    const tokens = scopeTokens(`${b.name} ${String(b.slug ?? '').replace(/-/g, ' ')} ${b.scope_summary ?? ''} ${b.charter ?? ''}`);
    let score = 0;
    for (const tok of tokens) {
      if (tok.length < 3) continue;
      if (titleLc.includes(tok)) score += 3;
      else if (hayTokens.has(tok) || (tok.length >= 4 && hay.includes(tok))) score += 1;
    }
    if (b.kind === 'service' && SERVICE_CUES_RE.test(hay)) score += SERVICE_CUES_RE.test(titleLc) ? 5 : 3;
    if (b.kind === 'product' && PRODUCT_CUES_RE.test(hay)) score += PRODUCT_CUES_RE.test(titleLc) ? 5 : 3;
    return { brain: b, score };
  }).sort((a, b) => b.score - a.score || (b.brain.is_default ? 1 : 0) - (a.brain.is_default ? 1 : 0));

  const top = scored[0];
  const second = scored[1];
  if (!top || top.score === 0) return { brain: def, scope: 'auto' };
  // If two brains both match strongly and closely (e.g. shared ICP/market positioning), mark as shared.
  if (second && second.score >= 3 && top.score - second.score <= 1) {
    return { brain: null, scope: 'shared' };
  }
  return { brain: top.brain, scope: 'auto' };
}

/**
 * Reassign a pending brain proposal to another brain in the same workspace.
 * Checks for an existing open proposal at the same path in the target brain (409 on conflict).
 */
export async function reassignProposalBrain(db, ws, proposalId, targetBrainRef) {
  const target = await resolveBrain(db, ws, targetBrainRef);
  if (!target) throw new BrainError('brain_not_found', 404);
  const { data: rows, error } = await db.from('brain_proposals')
    .select('id, workspace_id, brain_id, path, status')
    .eq('workspace_id', ws)
    .eq('id', proposalId)
    .limit(1);
  if (error) throw new Error(error.message ?? String(error));
  const prop = rows?.[0] ?? null;
  if (!prop) throw new BrainError('not_found', 404);
  if (prop.status !== 'proposed') throw new BrainError('already_decided', 409);
  if (prop.brain_id === target.id) return { proposal: prop, brain: target, unchanged: true };

  if (prop.path) {
    const { data: dup } = await db.from('brain_proposals')
      .select('id, brain_id')
      .eq('workspace_id', ws)
      .eq('path', prop.path)
      .eq('status', 'proposed')
      .limit(20);
    const conflict = (dup ?? []).some((d) => d.id !== prop.id && (target.is_default ? (d.brain_id == null || d.brain_id === target.id) : d.brain_id === target.id));
    if (conflict) throw new BrainError('proposal_exists_in_target_brain', 409);
  }

  const { data: updated, error: upErr } = await db.from('brain_proposals')
    .update({ brain_id: target.id, updated_at: new Date().toISOString() })
    .eq('workspace_id', ws)
    .eq('id', proposalId)
    .eq('status', 'proposed')
    .select('*');
  if (upErr) {
    if (upErr.code === '23505') throw new BrainError('proposal_exists_in_target_brain', 409);
    throw new Error(upErr.message ?? String(upErr));
  }
  return { proposal: Array.isArray(updated) ? updated[0] : updated, brain: target, unchanged: false };
}
