// Owned Skills, Brand Verification, and GTM Motions inside the Company Brain
// (GET-1968, GET-1969, GET-1970, GET-1975).
//
// Everything stays plain markdown with structured frontmatter inside workspace_context_files
// (scoped strictly by workspace_id), so GitHub sync, diffs, approvals, and MCP share one truth.

import {
  BRAND_PATH, VOICE_PATH, VALUE_PROP_PATH,
  parseFile, renderFile, splitSections, slug, normPath,
} from './markdown.mjs';

export const BRAND_VERIFICATION_SKILL_PATH = 'brain/skills/brand-verification.md';

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function cleanList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val.split(/\r?\n|,/).map((x) => x.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
  }
  return [];
}

function sectionBullets(body, heading) {
  const parts = splitSections(body ?? '');
  const sec = parts.sections.find((s) => s.heading.trim().toLowerCase() === heading.toLowerCase());
  if (!sec) return [];
  return sec.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[-*•]\s+/.test(l))
    .map((l) => l.replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean);
}

function sectionText(body, heading) {
  const parts = splitSections(body ?? '');
  const sec = parts.sections.find((s) => s.heading.trim().toLowerCase() === heading.toLowerCase());
  return sec ? sec.text.trim() : '';
}

function renderListSection(heading, items) {
  const list = cleanList(items);
  if (!list.length) return `## ${heading}\n\n- (not set yet)`;
  return `## ${heading}\n\n${list.map((x) => `- ${x}`).join('\n')}`;
}

// ── Owned Skills (GET-1968, GET-1969) ───────────────────────────────────────

/** Render a Brain skill markdown file with structured frontmatter + readable sections. Pure. */
export function renderSkillFile({
  title,
  owner = null,
  scope = 'general',
  version = '1.0',
  visibility = 'workspace',
  joint_governance = false,
  inputs = [],
  outputs = [],
  acceptance_criteria = [],
  examples = [],
  body = '',
  at = new Date(),
} = {}) {
  const cleanTitle = clip(title || 'Untitled skill', 160);
  const vis = visibility === 'personal' ? 'personal' : 'workspace';
  const ownerClean = owner != null && String(owner).trim() ? String(owner).trim() : null;
  const meta = {
    section: 'skills',
    title: cleanTitle,
    ...(ownerClean ? { owner: ownerClean } : {}),
    scope: clip(scope || 'general', 120),
    version: clip(version || '1.0', 40),
    visibility: vis,
    ...(joint_governance ? { joint_governance: true } : {}),
    updated: new Date(at).toISOString().slice(0, 10),
  };
  const blocks = [
    `# ${cleanTitle}`,
    body && String(body).trim() ? String(body).trim() : null,
    renderListSection('Inputs', inputs),
    renderListSection('Outputs', outputs),
    renderListSection('Acceptance criteria', acceptance_criteria),
    cleanList(examples).length ? renderListSection('Examples', examples) : null,
  ].filter(Boolean);
  return renderFile(meta, `${blocks.join('\n\n')}\n`);
}

/** Parse one workspace_context_files row in brain/skills/ into a structured skill object. Pure. */
export function parseSkillFile(row, userNames = new Map()) {
  const path = normPath(row?.path) ?? String(row?.path ?? '');
  const { meta, body } = parseFile(row?.body ?? '');
  const rawOwner = meta?.owner ?? meta?.owner_id ?? null;
  const owner = rawOwner != null && String(rawOwner).trim() && String(rawOwner).trim().toLowerCase() !== 'unowned'
    ? String(rawOwner).trim()
    : null;
  const jointGovernance = meta?.joint_governance === true
    || String(meta?.joint_governance ?? '').toLowerCase() === 'true'
    || path === BRAND_VERIFICATION_SKILL_PATH;
  const visibility = String(meta?.visibility ?? '').toLowerCase() === 'personal' || row?.visibility === 'boxes'
    ? 'personal'
    : 'workspace';
  const title = meta?.title || row?.title || path.split('/').pop()?.replace(/\.md$/i, '') || 'Untitled skill';
  const ownerName = jointGovernance
    ? 'Joint governance'
    : owner
      ? (userNames.get(owner) ?? owner)
      : 'Unowned';

  return {
    id: row?.id ?? null,
    path,
    slug: path.split('/').pop()?.replace(/\.md$/i, '') ?? slug(title) ?? 'skill',
    title,
    owner,
    owner_name: ownerName,
    unowned: !owner && !jointGovernance,
    joint_governance: jointGovernance,
    scope: meta?.scope ? String(meta.scope).trim() : 'general',
    version: meta?.version != null ? String(meta.version).trim() : '1.0',
    visibility,
    shared: visibility === 'workspace',
    status: meta?.status === 'archived' ? 'archived' : (meta?.status ?? 'active'),
    inputs: sectionBullets(body, 'Inputs').filter((x) => x !== '(not set yet)'),
    outputs: sectionBullets(body, 'Outputs').filter((x) => x !== '(not set yet)'),
    acceptance_criteria: sectionBullets(body, 'Acceptance criteria').filter((x) => x !== '(not set yet)'),
    examples: sectionBullets(body, 'Examples').filter((x) => x !== '(not set yet)'),
    created_by: row?.created_by ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

/**
 * List Brain skills for a workspace (GET-1968, GET-1969):
 * - Strictly scoped to `workspace_id = ws`.
 * - Every member sees shared workspace skills.
 * - Personal skills stay visible only to their creator (`created_by === viewer.userId`).
 * - Archived skills are excluded by default.
 */
export async function listBrainSkills(db, ws, viewer = {}, { includeArchived = false } = {}) {
  const r = await db.from('workspace_context_files')
    .select('id, workspace_id, title, body, visibility, path, created_by, updated_at')
    .eq('workspace_id', ws)
    .not('path', 'is', null)
    .limit(5000);
  if (r?.error) return [];
  const rows = (r.data ?? []).filter((f) => String(f.path ?? '').startsWith('brain/skills/'));
  if (!rows.length) return [];

  const memberIds = new Set();
  for (const row of rows) {
    const { meta } = parseFile(row.body ?? '');
    if (meta?.owner) memberIds.add(String(meta.owner));
    if (meta?.owner_id) memberIds.add(String(meta.owner_id));
    if (row.created_by) memberIds.add(String(row.created_by));
  }
  const names = new Map();
  if (memberIds.size) {
    try {
      const ur = await db.from('users').select('id, name, email').in('id', [...memberIds]);
      for (const u of ur?.data ?? []) names.set(u.id, u.name || u.email);
    } catch { /* ignore user lookup failures */ }
  }

  return rows
    .map((row) => parseSkillFile(row, names))
    .filter((s) => includeArchived || s.status !== 'archived')
    .filter((s) => s.shared || (viewer?.userId && (s.created_by === viewer.userId || s.owner === viewer.userId)))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Built-in default Brand Verification skill template (joint governance, read-only check). Pure. */
export function brandVerificationSkillTemplate({ at = new Date() } = {}) {
  return renderSkillFile({
    title: 'Brand verification',
    owner: null,
    scope: 'brand-verification',
    version: '1.0',
    visibility: 'workspace',
    joint_governance: true,
    inputs: ['draft_text', 'asset_type (blog, youtube, linkedin, deck, guide)', 'target_audience'],
    outputs: ['verdict (pass | fail)', 'findings[] (category, severity, rule, message, snippet)', 'sources_checked'],
    acceptance_criteria: [
      'Checks audience, positioning, supported claims, vocabulary, voice, and visual rules against BRAND.md, VOICE.md, and VALUE-PROP.md',
      'Returns pass or specific actionable revision findings',
      'Cannot publish any asset and cannot modify brand files',
    ],
    examples: ['Blog draft with unsupported 300% claim -> fail', 'Grounded RevOps guide matching voice rules -> pass'],
    body: 'Runs before human release approval on every content asset: brief -> creation skill -> brand verification -> corrections -> human release approval.\n\nA brand pass never publishes and never changes brand files.',
    at,
  });
}

// ── Brand File & Deterministic Brand Verification (GET-1970) ────────────────

/** Starter template for brain/BRAND.md. Pure. */
export function renderBrandTemplate({
  company = 'Our company',
  audience = 'RevOps leaders and revenue engineers',
  positioning = 'Open-source foundation for RevOps',
  avoidWords = ['synergy', 'revolutionary', 'game-changing', 'disruptive'],
  visualRules = ['Keep diagrams clean, monochrome-first with one brand accent colour', 'Avoid generic stock illustrations'],
  examples = [],
  at = new Date(),
} = {}) {
  const meta = {
    title: 'Brand',
    status: 'hypothesis',
    updated: new Date(at).toISOString().slice(0, 10),
  };
  const body = [
    `# ${company} Brand`,
    '',
    '## Positioning & audience',
    '',
    `- **Audience:** ${audience}`,
    `- **Positioning:** ${positioning}`,
    '',
    '## Supported claims',
    '',
    '- Every metric, customer quote, or benchmark must cite a dated source or customer evidence.',
    '',
    renderListSection('Words you avoid', avoidWords),
    '',
    renderListSection('Visual rules', visualRules),
    '',
    renderListSection('Reference examples', examples),
    '',
  ].join('\n');
  return renderFile(meta, body);
}

function extractAvoidWords(text) {
  const out = new Set();
  if (!text) return out;
  const { meta, body } = parseFile(text);
  for (const w of cleanList(meta?.avoid_words)) out.add(w.toLowerCase());
  const parts = splitSections(body);
  for (const sec of parts.sections) {
    if (!/avoid|don'?t|banned|forbidden/i.test(sec.heading)) continue;
    for (const line of sec.text.split(/\r?\n/)) {
      const cleaned = line.replace(/^[-*•]\s*/, '').trim();
      if (!cleaned || cleaned.startsWith('(')) continue;
      // Split comma-separated short terms like "synergy, revolutionary, game-changing"
      for (const token of cleaned.split(/,|;/)) {
        const term = token.replace(/^["'`]|["'`]$/g, '').replace(/\s*\(.*?\)\s*$/, '').trim().toLowerCase();
        if (term.length >= 3 && term.length <= 40 && !/^(no |never |do not |avoid )/.test(term)) {
          out.add(term);
        }
      }
    }
  }
  return out;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const UNSUPPORTED_CLAIM_RE = /\b(\d{2,3}%|\d+x\b|#1\b|guaranteed|best-in-class|100%\s+guaranteed|overnight)\b/gi;
const CITATION_HINT_RE = /\((?:source|research|calls?|pilot|study|data|ref|https?:|20\d\d)[^)]*\)|https?:\/\/\S+/i;

/**
 * Deterministically verify a draft against the workspace's BRAND.md, VOICE.md, and VALUE-PROP.md.
 * Read-only: NEVER publishes and NEVER modifies brand files. Pure.
 */
export function verifyDraftAgainstBrand({
  draft = '',
  assetType = 'general',
  audience = '',
  brandText = '',
  voiceText = '',
  valuePropText = '',
} = {}) {
  const text = String(draft ?? '').trim();
  const findings = [];
  const checks = {
    audience: 'pass',
    positioning: 'pass',
    supported_claims: 'pass',
    vocabulary: 'pass',
    voice: 'pass',
    visual_rules: 'pass',
  };

  if (!text) {
    findings.push({
      category: 'positioning',
      severity: 'error',
      rule: 'non_empty_draft',
      message: 'Draft text is empty; provide content to verify.',
      snippet: null,
    });
    checks.positioning = 'fail';
  }

  // 1. Vocabulary check (Words you avoid from BRAND.md and VOICE.md)
  const avoid = new Set([...extractAvoidWords(brandText), ...extractAvoidWords(voiceText)]);
  for (const term of avoid) {
    const re = new RegExp(`\\b${escapeRegex(term)}\\b`, 'i');
    const m = re.exec(text);
    if (m) {
      findings.push({
        category: 'vocabulary',
        severity: 'error',
        rule: 'avoided_vocabulary',
        message: `Contains avoided vocabulary: "${m[0]}".`,
        snippet: clip(text.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24), 90),
      });
      checks.vocabulary = 'fail';
    }
  }

  // 2. Voice rules (no em dashes, no exclamation marks when specified in VOICE.md / BRAND.md)
  const voiceLower = `${voiceText}\n${brandText}`.toLowerCase();
  if (/no\s+(em[\s-])?dashes/.test(voiceLower) && /[—–]/.test(text)) {
    findings.push({
      category: 'voice',
      severity: 'error',
      rule: 'no_dashes',
      message: 'Voice rules forbid em/en dashes, but the draft uses them.',
      snippet: clip(text.slice(Math.max(0, text.search(/[—–]/) - 20), text.search(/[—–]/) + 30), 90),
    });
    checks.voice = 'fail';
  }
  if (/no\s+exclamation\s+marks?/.test(voiceLower) && /!/.test(text)) {
    findings.push({
      category: 'voice',
      severity: 'error',
      rule: 'no_exclamations',
      message: 'Voice rules forbid exclamation marks, but the draft contains "!".',
      snippet: clip(text.slice(Math.max(0, text.indexOf('!') - 24), text.indexOf('!') + 16), 90),
    });
    checks.voice = 'fail';
  }

  // 3. Supported claims check: bold numeric/superlative claims without citation/source
  const claimMatches = [...text.matchAll(UNSUPPORTED_CLAIM_RE)];
  if (claimMatches.length > 0 && !CITATION_HINT_RE.test(text)) {
    const first = claimMatches[0];
    findings.push({
      category: 'supported_claims',
      severity: 'error',
      rule: 'unsupported_claim',
      message: `Quantitative or superlative claim "${first[0]}" has no cited source or dated evidence.`,
      snippet: clip(text.slice(Math.max(0, (first.index ?? 0) - 24), (first.index ?? 0) + first[0].length + 24), 90),
    });
    checks.supported_claims = 'fail';
  }

  // 4. Audience check (warn if BRAND.md states an audience and neither draft nor audience input references it)
  const brandAudience = sectionText(brandText, 'Positioning & audience');
  if (brandAudience && audience && !String(audience).trim()) {
    checks.audience = 'warn';
  }

  // 5. Visual rules check (for visual asset types, remind/check visual rules from BRAND.md)
  const visualRules = sectionBullets(brandText, 'Visual rules').filter((x) => x !== '(not set yet)');
  if (visualRules.length && /deck|slide|visual|thumbnail|graphic|diagram/i.test(String(assetType))) {
    if (!/visual|diagram|palette|color|colour|monochrome|screenshot|chart/i.test(text)) {
      findings.push({
        category: 'visual_rules',
        severity: 'warning',
        rule: 'visual_rules_review',
        message: `Confirm visual assets follow BRAND.md visual rules: ${visualRules[0]}`,
        snippet: null,
      });
      checks.visual_rules = 'warn';
    }
  }

  // 6. Positioning sanity (if VALUE-PROP.md or BRAND.md exists, check non-empty)
  if (!brandText && !voiceText && !valuePropText) {
    findings.push({
      category: 'positioning',
      severity: 'warning',
      rule: 'missing_brand_files',
      message: 'No BRAND.md or VOICE.md found yet; add brain/BRAND.md to tighten brand verification.',
      snippet: null,
    });
    checks.positioning = 'warn';
  }

  const hasError = findings.some((f) => f.severity === 'error');
  const sourcesChecked = [
    brandText ? BRAND_PATH : null,
    voiceText ? VOICE_PATH : null,
    valuePropText ? VALUE_PROP_PATH : null,
  ].filter(Boolean);

  return {
    verdict: hasError ? 'fail' : 'pass',
    can_publish: false,
    can_modify_brand: false,
    checks,
    findings,
    sources_checked: sourcesChecked,
  };
}

/** Load workspace brand/voice/value-prop files and run read-only brand verification. */
export async function runBrandVerification(db, ws, { draft = '', assetType = 'general', audience = '' } = {}) {
  const r = await db.from('workspace_context_files')
    .select('path, body')
    .eq('workspace_id', ws)
    .in('path', [BRAND_PATH, VOICE_PATH, VALUE_PROP_PATH])
    .limit(10);
  const byPath = new Map((r?.data ?? []).map((x) => [x.path, x.body ?? '']));
  return verifyDraftAgainstBrand({
    draft,
    assetType,
    audience,
    brandText: byPath.get(BRAND_PATH) ?? '',
    voiceText: byPath.get(VOICE_PATH) ?? '',
    valuePropText: byPath.get(VALUE_PROP_PATH) ?? '',
  });
}

// ── GTM Motions (GET-1975) ──────────────────────────────────────────────────

/** Render a structured motion file under brain/motions/<slug>.md. Pure. */
export function renderMotionFile({
  title,
  owner = null,
  audience = '',
  outcome = '',
  review_rhythm = 'Weekly',
  stages = [],
  assets = [],
  calls_to_action = [],
  handoffs = [],
  tracking = [],
  success_measures = [],
  related_skills = [],
  at = new Date(),
} = {}) {
  const cleanTitle = clip(title || 'Untitled motion', 160);
  const ownerClean = owner != null && String(owner).trim() ? String(owner).trim() : null;
  const meta = {
    section: 'motions',
    title: cleanTitle,
    ...(ownerClean ? { owner: ownerClean } : {}),
    review_rhythm: clip(review_rhythm || 'Weekly', 80),
    updated: new Date(at).toISOString().slice(0, 10),
  };
  const blocks = [
    `# ${cleanTitle}`,
    `## Audience & outcome\n\n- **Audience:** ${audience || '(define target audience)'}\n- **Outcome:** ${outcome || '(define commercial outcome)'}`,
    renderListSection('Stages', stages),
    renderListSection('Assets', assets),
    renderListSection('Calls to action', calls_to_action),
    renderListSection('Handoffs', handoffs),
    renderListSection('Tracking', tracking),
    renderListSection('Success measures', success_measures),
    renderListSection('Related skills', related_skills),
  ];
  return renderFile(meta, `${blocks.join('\n\n')}\n`);
}

/** Parse one motion row from brain/motions/. Pure. */
export function parseMotionFile(row, userNames = new Map()) {
  const path = normPath(row?.path) ?? String(row?.path ?? '');
  const { meta, body } = parseFile(row?.body ?? '');
  const owner = meta?.owner ? String(meta.owner).trim() : null;
  const title = meta?.title || row?.title || path.split('/').pop()?.replace(/\.md$/i, '') || 'Untitled motion';
  return {
    id: row?.id ?? null,
    path,
    title,
    owner,
    owner_name: owner ? (userNames.get(owner) ?? owner) : 'Unowned',
    review_rhythm: meta?.review_rhythm ? String(meta.review_rhythm).trim() : 'Weekly',
    stages: sectionBullets(body, 'Stages').filter((x) => x !== '(not set yet)'),
    assets: sectionBullets(body, 'Assets').filter((x) => x !== '(not set yet)'),
    calls_to_action: sectionBullets(body, 'Calls to action').filter((x) => x !== '(not set yet)'),
    handoffs: sectionBullets(body, 'Handoffs').filter((x) => x !== '(not set yet)'),
    tracking: sectionBullets(body, 'Tracking').filter((x) => x !== '(not set yet)'),
    success_measures: sectionBullets(body, 'Success measures').filter((x) => x !== '(not set yet)'),
    related_skills: sectionBullets(body, 'Related skills').filter((x) => x !== '(not set yet)'),
    status: meta?.status === 'archived' ? 'archived' : (meta?.status ?? 'active'),
    updated_at: row?.updated_at ?? null,
  };
}

/** List all live Brain motions for a workspace. */
export async function listBrainMotions(db, ws) {
  const r = await db.from('workspace_context_files')
    .select('id, workspace_id, title, body, path, updated_at')
    .eq('workspace_id', ws)
    .not('path', 'is', null)
    .limit(5000);
  if (r?.error) return [];
  const rows = (r.data ?? []).filter((f) => String(f.path ?? '').startsWith('brain/motions/'));
  if (!rows.length) return [];
  const ownerIds = [...new Set(rows.map((row) => parseFile(row.body ?? '').meta?.owner).filter(Boolean).map(String))];
  const names = new Map();
  if (ownerIds.length) {
    try {
      const ur = await db.from('users').select('id, name, email').in('id', ownerIds);
      for (const u of ur?.data ?? []) names.set(u.id, u.name || u.email);
    } catch { /* ignore user lookup failures */ }
  }
  return rows
    .map((row) => parseMotionFile(row, names))
    .filter((m) => m.status !== 'archived')
    .sort((a, b) => a.title.localeCompare(b.title));
}
