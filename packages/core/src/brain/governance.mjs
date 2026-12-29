// Shared Brain approval policy & mutual review (GET-1963, GET-1966).
//
// The policy lives in brain/GOVERNANCE.md (like brain/METRICS.md for metric choices), so:
//   1. The exact policy enforced by code is readable in the Brain, GitHub sync, and Settings.
//   2. Changing the policy itself is a Brain proposal on brain/GOVERNANCE.md and goes through review.
//   3. Every proposal carries its rule, author, reviewer requirement, and exact content revision hash.
//   4. Silence is never approval: turnaround_hours is advisory only and unreviewed proposals stay open.

import { createHash } from 'node:crypto';
import {
  GOVERNANCE_PATH, BRAIN_PATH, COMPANY_PATH, VALUE_PROP_PATH, VOICE_PATH, BRAND_PATH, HOW_WE_SELL_PATH,
  normPath, isPersonalPath, folderKeyOf, parseFile, renderFile,
} from './markdown.mjs';

export { GOVERNANCE_PATH };

export const APPROVAL_MODES = ['other_reviewer', 'both_reviewers', 'owner_within_scope', 'single_reviewer'];
export const DISPUTE_HANDLINGS = ['keep_previous', 'escalate_meeting', 'pause_until_agreed'];
export const SYNC_AUTHORITIES = ['app_review', 'repo_tracked', 'app_mirror'];

const CORE_GOVERNANCE_PATHS = new Set([
  GOVERNANCE_PATH,
  BRAIN_PATH,
  COMPANY_PATH,
  VALUE_PROP_PATH,
  VOICE_PATH,
  BRAND_PATH,
  HOW_WE_SELL_PATH,
]);
const CORE_GOVERNANCE_FOLDERS = new Set(['pillars', 'positioning', 'brand', 'governance', 'messaging']);

const ALLOWED_MODES_BY_RULE = {
  shared_update: new Set(['other_reviewer', 'both_reviewers', 'single_reviewer']),
  new_shared_file: new Set(['other_reviewer', 'both_reviewers', 'single_reviewer']),
  // Positioning, messaging, brand direction and governance can NEVER use the owner exception.
  core_governance: new Set(['both_reviewers', 'other_reviewer']),
  agent_shared_change: new Set(['both_reviewers', 'other_reviewer', 'single_reviewer']),
  skill_owner_update: new Set(['owner_within_scope', 'other_reviewer', 'both_reviewers']),
};

export const DEFAULT_APPROVAL_POLICY = Object.freeze({
  shared_update: 'other_reviewer',
  new_shared_file: 'other_reviewer',
  core_governance: 'both_reviewers',
  agent_shared_change: 'both_reviewers',
  skill_owner_update: 'owner_within_scope',
  turnaround_hours: 48,
  dispute_handling: 'keep_previous',
  dispute_notes: 'Keep the previous accepted version until both reviewers agree.',
  auto_accept_setup: false,
  sync_authority: 'app_review',
  silence_is_approval: false,
});

/** Documented, dated one-time system migrations permitted to write Brain rows directly with version audit metadata (GET-1964). */
export const DOCUMENTED_BRAIN_MIGRATIONS = Object.freeze({
  'layout-v2-2026-03': Object.freeze({
    id: 'layout-v2-2026-03',
    date: '2026-03-01',
    issue: 'GET-1416',
    summary: 'Move pre-GET-1416 Brain files onto the canonical top-files and folder layout.',
  }),
  'blocks-to-folders-2026-03': Object.freeze({
    id: 'blocks-to-folders-2026-03',
    date: '2026-03-15',
    issue: 'GET-1472',
    summary: 'Split inline Signals and Pillars sections out of MARKET.md and VALUE-PROP.md into signals/ and pillars/.',
  }),
  'items-to-files-2026-02': Object.freeze({
    id: 'items-to-files-2026-02',
    date: '2026-02-01',
    issue: 'GET-1405',
    summary: 'One-time migration of legacy brain_items rows into workspace_context_files.',
  }),
  'objection-page-import-2026-02': Object.freeze({
    id: 'objection-page-import-2026-02',
    date: '2026-02-15',
    issue: 'GET-1409',
    summary: 'One-time import of legacy Objection playbook document into brain/objections/.',
  }),
});

export const APPROVAL_RULES_META = [
  {
    key: 'shared_update',
    label: 'Shared file updates',
    description: 'Human-authored edits to existing shared Company Brain files.',
    allowedModes: ['other_reviewer', 'both_reviewers', 'single_reviewer'],
  },
  {
    key: 'new_shared_file',
    label: 'New shared files and folders',
    description: 'Adding a new accepted file or folder to the shared Company Brain.',
    allowedModes: ['other_reviewer', 'both_reviewers', 'single_reviewer'],
  },
  {
    key: 'core_governance',
    label: 'Positioning, messaging, brand and governance',
    description: 'COMPANY.md, VALUE-PROP.md, VOICE.md, HOW-WE-SELL.md, pillars/, brand/, positioning/ and GOVERNANCE.md.',
    allowedModes: ['both_reviewers', 'other_reviewer'],
  },
  {
    key: 'agent_shared_change',
    label: 'Agent-proposed shared changes',
    description: 'Updates or new files suggested by an AI agent for shared Brain content.',
    allowedModes: ['both_reviewers', 'other_reviewer', 'single_reviewer'],
  },
  {
    key: 'skill_owner_update',
    label: 'Skill owner updates within scope',
    description: 'Declared owner updating their own skill under brain/skills/ without changing owner or scope. Never applies to positioning or governance.',
    allowedModes: ['owner_within_scope', 'other_reviewer', 'both_reviewers'],
  },
];

const MODE_LABELS = {
  other_reviewer: 'Other reviewer',
  both_reviewers: 'Both reviewers',
  owner_within_scope: 'Skill owner within scope',
  single_reviewer: 'Single reviewer',
};

const DISPUTE_LABELS = {
  keep_previous: 'Keep previous accepted version',
  escalate_meeting: 'Escalate to sync meeting',
  pause_until_agreed: 'Pause changes until agreed',
};

const SYNC_AUTHORITY_LABELS = {
  app_review: 'App approval loop (GitHub edits to shared files require review)',
  repo_tracked: 'GitHub repo for tracked files (conflicts surfaced as proposals)',
  app_mirror: 'App only (GitHub is a read-only mirror)',
};

const DECISION_ROLES = new Set(['founder', 'owner', 'admin', 'member']);

/** Deterministic content hash for revision-bound approvals. Pure. */
export function revisionOf(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const hex = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 24);
  return `sha256:${hex}`;
}

/** Classify a Brain file path into personal, core_governance, skill, or shared. Pure. */
export function classifyBrainPath(path) {
  const p = normPath(path) ?? String(path ?? '').trim();
  if (!p) return 'shared';
  if (isPersonalPath(p)) return 'personal';
  if (CORE_GOVERNANCE_PATHS.has(p)) return 'core_governance';
  const folder = folderKeyOf(p);
  if (folder && CORE_GOVERNANCE_FOLDERS.has(folder)) return 'core_governance';
  if (folder === 'skills') return 'skill';
  return 'shared';
}

function cleanMode(ruleKey, raw) {
  const allowed = ALLOWED_MODES_BY_RULE[ruleKey];
  const val = String(raw ?? '').trim().toLowerCase();
  if (allowed && allowed.has(val)) return val;
  return DEFAULT_APPROVAL_POLICY[ruleKey];
}

function cleanHours(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_APPROVAL_POLICY.turnaround_hours;
  return Math.max(1, Math.min(720, Math.round(n)));
}

function cleanNotes(raw) {
  if (raw == null) return DEFAULT_APPROVAL_POLICY.dispute_notes;
  const s = String(raw).replace(/\s+/g, ' ').trim().slice(0, 400);
  return s || DEFAULT_APPROVAL_POLICY.dispute_notes;
}

/** Validate and normalize a raw approval policy object. Silence is ALWAYS false. Pure. */
export function normalizeApprovalPolicy(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const dispute = String(src.dispute_handling ?? '').trim().toLowerCase();
  const syncAuthority = String(src.sync_authority ?? '').trim().toLowerCase();
  const autoAcceptSetup = src.auto_accept_setup === true
    || String(src.auto_accept_setup ?? '').trim().toLowerCase() === 'true';
  return {
    shared_update: cleanMode('shared_update', src.shared_update),
    new_shared_file: cleanMode('new_shared_file', src.new_shared_file),
    core_governance: cleanMode('core_governance', src.core_governance),
    agent_shared_change: cleanMode('agent_shared_change', src.agent_shared_change),
    skill_owner_update: cleanMode('skill_owner_update', src.skill_owner_update),
    turnaround_hours: cleanHours(src.turnaround_hours),
    dispute_handling: DISPUTE_HANDLINGS.includes(dispute) ? dispute : DEFAULT_APPROVAL_POLICY.dispute_handling,
    dispute_notes: cleanNotes(src.dispute_notes),
    auto_accept_setup: autoAcceptSetup,
    sync_authority: SYNC_AUTHORITIES.includes(syncAuthority) ? syncAuthority : DEFAULT_APPROVAL_POLICY.sync_authority,
    // Hard invariant: silence is never approval.
    silence_is_approval: false,
  };
}

/** Parse approval policy from brain/GOVERNANCE.md text. Pure. */
export function approvalPolicyFromText(text) {
  if (!text || !String(text).trim()) return normalizeApprovalPolicy(null);
  const { meta } = parseFile(String(text));
  if (meta?.status === 'archived') return normalizeApprovalPolicy(null);
  return normalizeApprovalPolicy(meta);
}

/** Render an approval policy into brain/GOVERNANCE.md markdown with YAML frontmatter. Pure. */
export function renderApprovalPolicy(policy) {
  const p = normalizeApprovalPolicy(policy);
  const meta = {
    title: 'Approval policy',
    shared_update: p.shared_update,
    new_shared_file: p.new_shared_file,
    core_governance: p.core_governance,
    agent_shared_change: p.agent_shared_change,
    skill_owner_update: p.skill_owner_update,
    turnaround_hours: p.turnaround_hours,
    dispute_handling: p.dispute_handling,
    dispute_notes: p.dispute_notes,
    auto_accept_setup: p.auto_accept_setup,
    sync_authority: p.sync_authority,
    silence_is_approval: false,
  };
  const body = [
    '# Approval policy',
    '',
    'Rules enforced on changes to the shared Company Brain. Changes to this file go through review.',
    '',
    '## Approval rules',
    '',
    '| Change type | Required review |',
    '| --- | --- |',
    `| Shared file updates | ${MODE_LABELS[p.shared_update]} |`,
    `| New shared files and folders | ${MODE_LABELS[p.new_shared_file]} |`,
    `| Positioning, messaging, brand and governance | ${MODE_LABELS[p.core_governance]} |`,
    `| Agent-proposed shared changes | ${MODE_LABELS[p.agent_shared_change]} |`,
    `| Skill owner updates within scope | ${MODE_LABELS[p.skill_owner_update]} |`,
    '',
    '## Turnaround and disputes',
    '',
    `- **Target turnaround:** ${p.turnaround_hours} hours (advisory only; silence is never approval).`,
    `- **Dispute handling:** ${DISPUTE_LABELS[p.dispute_handling]}.`,
    `- **Dispute note:** ${p.dispute_notes}`,
    `- **Setup auto-accept:** ${p.auto_accept_setup ? 'Enabled (system accepts setup research as unreviewed)' : 'Off (setup research stays a proposal until a person accepts it)'}.`,
    `- **GitHub sync authority:** ${SYNC_AUTHORITY_LABELS[p.sync_authority]}.`,
    '',
  ].join('\n');
  return renderFile(meta, body);
}

/** Read a workspace's approval policy state from brain/GOVERNANCE.md. When `strict: true`, DB errors throw instead of falling back. */
export async function loadApprovalPolicyState(db, workspaceId, { strict = false } = {}) {
  try {
    const r = await db.from('workspace_context_files')
      .select('id, path, body, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('path', GOVERNANCE_PATH)
      .limit(1);
    if (r?.error) {
      if (strict) throw r.error;
      return { policy: normalizeApprovalPolicy(null), hasFile: false, row: null };
    }
    const row = Array.isArray(r?.data) ? r.data[0] ?? null : r?.data ?? null;
    if (!row?.body) return { policy: normalizeApprovalPolicy(null), hasFile: false, row: null };
    const { meta } = parseFile(row.body);
    if (meta?.status === 'archived') return { policy: normalizeApprovalPolicy(null), hasFile: false, row: null };
    return { policy: normalizeApprovalPolicy(meta), hasFile: true, row };
  } catch (err) {
    if (strict) throw err;
    return { policy: normalizeApprovalPolicy(null), hasFile: false, row: null };
  }
}

/** Read a workspace's active approval policy. */
export async function loadApprovalPolicy(db, workspaceId, opts = {}) {
  return (await loadApprovalPolicyState(db, workspaceId, opts)).policy;
}

/**
 * Distinct user IDs in this workspace eligible to review/decide Brain proposals (excludes viewers).
 * Fails closed (throws on DB error) so transient errors never downgrade a team workspace to solo mode.
 */
export async function eligibleReviewers(db, workspaceId) {
  const r = await db.from('workspace_members')
    .select('user_id, role')
    .eq('workspace_id', workspaceId)
    .limit(500);
  if (r?.error) throw r.error;
  const rows = r?.data ?? [];
  return [...new Set(
    rows
      .filter((m) => m?.user_id && DECISION_ROLES.has(String(m.role ?? '').toLowerCase()))
      .map((m) => String(m.user_id)),
  )];
}

function ownerOfMeta(meta) {
  const raw = meta?.owner ?? meta?.owner_id ?? null;
  const val = raw != null ? String(raw).trim() : '';
  return val || null;
}

function scopeOfMeta(meta) {
  const raw = meta?.scope ?? null;
  const val = raw != null ? String(raw).trim() : '';
  return val;
}

/**
 * Resolve which approval rule governs a Brain proposal. Pure.
 *
 * Precedence:
 *  1. Personal files (brain/people/*) -> exempt ('none').
 *  2. Positioning, messaging, brand, governance -> 'core_governance' (never owner exception).
 *  3. Agent- or system-proposed shared changes -> 'agent_shared_change'.
 *  4. Human update to an existing skill owned by the author within agreed scope -> 'skill_owner_update'.
 *  5. New shared file -> 'new_shared_file'.
 *  6. Existing shared file update -> 'shared_update'.
 */
export function resolveApprovalRule(policy, { path, kind = 'update', origin = 'person', author = {}, baseMeta = {}, nextMeta = {} } = {}) {
  const p = normalizeApprovalPolicy(policy);
  const category = classifyBrainPath(path);
  if (category === 'personal') {
    return {
      rule_key: 'personal',
      mode: 'none',
      required_approvals: 0,
      requires_other_than_author: false,
      owner_exception_eligible: false,
      skill_owner: null,
      reviewer_requirement: 'none',
    };
  }

  const authorKind = author?.kind ?? (origin === 'person' ? 'person' : 'agent');
  const authorUserId = author?.userId ?? null;
  const isHumanAuthored = origin === 'person' && authorKind === 'person' && Boolean(authorUserId);

  let ruleKey;
  let mode;
  let ownerExceptionEligible = false;
  let skillOwner = null;

  const isJointGovernanceSkill = category === 'skill' && (
    baseMeta?.joint_governance === true
    || String(baseMeta?.joint_governance ?? '').toLowerCase() === 'true'
    || nextMeta?.joint_governance === true
    || String(nextMeta?.joint_governance ?? '').toLowerCase() === 'true'
    || normPath(path) === 'brain/skills/brand-verification.md'
  );

  if (category === 'core_governance' || isJointGovernanceSkill) {
    ruleKey = 'core_governance';
    mode = p.core_governance;
  } else if (!isHumanAuthored) {
    ruleKey = 'agent_shared_change';
    mode = p.agent_shared_change;
  } else if (category === 'skill' && kind !== 'new') {
    const declaredOwner = ownerOfMeta(baseMeta);
    const nextOwner = ownerOfMeta(nextMeta);
    const declaredScope = scopeOfMeta(baseMeta);
    const nextScope = scopeOfMeta(nextMeta);
    const ownerUnchanged = !nextOwner || nextOwner === declaredOwner;
    const scopeUnchanged = nextScope === declaredScope;
    const isOwner = Boolean(declaredOwner && authorUserId && declaredOwner === String(authorUserId));
    if (isOwner && ownerUnchanged && scopeUnchanged && p.skill_owner_update === 'owner_within_scope') {
      ruleKey = 'skill_owner_update';
      mode = 'owner_within_scope';
      ownerExceptionEligible = true;
      skillOwner = declaredOwner;
    } else {
      ruleKey = 'skill_owner_update';
      mode = p.skill_owner_update === 'owner_within_scope' ? p.shared_update : p.skill_owner_update;
      skillOwner = declaredOwner;
    }
  } else if (kind === 'new') {
    ruleKey = 'new_shared_file';
    mode = p.new_shared_file;
  } else {
    ruleKey = 'shared_update';
    mode = p.shared_update;
  }

  let requiredApprovals = 1;
  let requiresOtherThanAuthor = false;
  let reviewerRequirement = 'any_member';

  if (mode === 'owner_within_scope' && ownerExceptionEligible) {
    requiredApprovals = 1;
    requiresOtherThanAuthor = false;
    reviewerRequirement = 'skill_owner_or_other';
  } else if (mode === 'single_reviewer') {
    requiredApprovals = 1;
    requiresOtherThanAuthor = false;
    reviewerRequirement = 'any_member';
  } else if (mode === 'other_reviewer') {
    requiredApprovals = 1;
    requiresOtherThanAuthor = Boolean(authorUserId);
    reviewerRequirement = 'other_person';
  } else if (mode === 'both_reviewers') {
    if (isHumanAuthored) {
      // Human author is person #1; one other distinct human must approve (2 distinct humans total).
      requiredApprovals = 1;
      requiresOtherThanAuthor = true;
      reviewerRequirement = 'other_person';
    } else {
      // Agent/system change: two distinct human reviewers must approve that exact revision.
      requiredApprovals = 2;
      requiresOtherThanAuthor = false;
      reviewerRequirement = 'two_people';
    }
  }

  return {
    rule_key: ruleKey,
    mode,
    required_approvals: requiredApprovals,
    requires_other_than_author: requiresOtherThanAuthor,
    owner_exception_eligible: ownerExceptionEligible,
    skill_owner: skillOwner,
    reviewer_requirement: reviewerRequirement,
  };
}

/** Whether an open proposal has exceeded the advisory turnaround window. Silence is never approval. Pure. */
export function isProposalOverdue(proposal, policy, at = new Date()) {
  if (!proposal || proposal.status !== 'proposed') return false;
  const p = normalizeApprovalPolicy(policy);
  const stamp = Date.parse(proposal.updated_at ?? proposal.created_at ?? '');
  if (!Number.isFinite(stamp)) return false;
  const nowMs = at instanceof Date ? at.getTime() : Date.parse(String(at));
  if (!Number.isFinite(nowMs)) return false;
  return nowMs - stamp > p.turnaround_hours * 3_600_000;
}

/** Mark any existing approvals on a different revision as superseded. Pure. */
export function supersedeApprovals(approvals, currentRevision) {
  if (!Array.isArray(approvals)) return [];
  return approvals.map((a) => (
    a?.revision === currentRevision ? a : { ...a, superseded: true }
  ));
}

/** Active (non-superseded) approvals matching the exact revision. Pure. */
export function activeApprovalsFor(approvals, currentRevision) {
  if (!Array.isArray(approvals)) return [];
  return approvals.filter((a) => !a?.superseded && a?.revision === currentRevision && a?.user_id);
}

/** Dated skill/agent reports under brain/reports/ are records, not shared strategy. Pure. */
export function isReportPath(path) {
  const p = normPath(path);
  return !!p && folderKeyOf(p) === 'reports';
}

/**
 * Whether a skill file is a personal (non-shared) skill. Pure.
 * Only rows stored with private visibility ('boxes' or 'personal') count as personal; frontmatter
 * alone on a workspace-visible row can never downgrade a shared skill out of governance.
 */
export function isPersonalSkill(path, row = null, _nextText = '', { visibility = null } = {}) {
  const p = normPath(path);
  if (!p || folderKeyOf(p) !== 'skills') return false;
  if (row) return row.visibility === 'boxes' || row.visibility === 'personal';
  return visibility === 'boxes' || visibility === 'personal';
}

/**
 * Whether a Brain path represents protected shared content (accepted shared files or core governance/brand files).
 * Personal files, dated reports, and personal skills are never protected shared content. Pure.
 */
export function isProtectedSharedFile(path, row = null, nextText = '', opts = {}) {
  const p = normPath(path);
  if (!p) return false;
  if (isPersonalPath(p) || isReportPath(p) || isPersonalSkill(p, row, nextText, opts)) return false;
  if (classifyBrainPath(p) === 'core_governance') return true;
  if (p === 'brain/skills/brand-verification.md') return true;
  if (row) {
    const status = String(parseFile(row.body ?? '').meta?.status ?? '').trim().toLowerCase();
    return status !== 'archived';
  }
  return false;
}

/**
 * Decide whether a direct write attempt to a Brain file MUST route into a proposal (GET-1964).
 *
 * Guarantees:
 * - Personal files, dated reports, and private personal skills stay directly writable.
 * - brain/GOVERNANCE.md ALWAYS routes to a proposal.
 * - Fails closed (routes to proposal) if reviewer/policy lookup encounters a DB error.
 * - In a multi-reviewer workspace (>= 2 eligible reviewers), direct writes to shared Brain files
 *   route to proposals unless the active policy grants single_reviewer (human non-core) or the
 *   scoped skill-owner exception (human owner within scope).
 * - Agents and workflows can NEVER directly overwrite core governance/brand files, even in a solo workspace.
 */
export async function requiresProposalForWrite(db, workspaceId, { path, row = null, nextText = '', actor = {}, origin = 'person', visibility = null } = {}) {
  const p = normPath(path);
  if (!p) return { required: false, reason: 'invalid_path', rule: null };
  if (isPersonalPath(p)) return { required: false, reason: 'personal', rule: null };
  if (isReportPath(p)) return { required: false, reason: 'report', rule: null };
  if (isPersonalSkill(p, row, nextText, { visibility })) return { required: false, reason: 'personal_skill', rule: null };

  let policy;
  let reviewers;
  try {
    [policy, reviewers] = await Promise.all([
      loadApprovalPolicy(db, workspaceId, { strict: true }),
      eligibleReviewers(db, workspaceId),
    ]);
  } catch {
    return { required: true, reason: 'governance_unavailable', rule: null };
  }
  const isHuman = (actor?.kind ?? (origin === 'person' ? 'person' : 'agent')) === 'person';
  const effectiveOrigin = isHuman ? 'person' : (origin || actor?.kind || 'agent');
  const rule = resolveApprovalRule(policy, {
    path: p,
    kind: row ? 'update' : 'new',
    origin: effectiveOrigin,
    author: actor,
    baseMeta: parseFile(row?.body ?? '').meta,
    nextMeta: parseFile(nextText ?? '').meta,
  });

  if (p === GOVERNANCE_PATH) {
    return { required: true, reason: 'core_governance', rule };
  }

  const isMultiReviewer = reviewers.length >= 2;

  if (!isMultiReviewer) {
    // Even in a solo workspace, an agent/workflow cannot silently overwrite core governance/brand files.
    if (!isHuman && rule.rule_key === 'core_governance') {
      return { required: true, reason: 'agent_core_governance', rule };
    }
    return { required: false, reason: 'solo_workspace', rule };
  }

  if (isHuman && rule.mode === 'owner_within_scope' && rule.owner_exception_eligible) {
    return { required: false, reason: 'skill_owner_within_scope', rule };
  }
  if (isHuman && rule.mode === 'single_reviewer' && rule.rule_key !== 'core_governance') {
    return { required: false, reason: 'single_reviewer_policy', rule };
  }

  return {
    required: true,
    reason: isHuman ? 'protected_shared_content' : 'agent_requires_proposal',
    rule,
  };
}

/**
 * Resolve which side is authoritative for a Brain file during GitHub sync (GET-1977). Pure.
 *
 * Rules:
 * - brain/GOVERNANCE.md is ALWAYS governed by the Brain approval loop ('brain').
 * - 'app_mirror': Brain is always authoritative; GitHub is a mirror.
 * - 'repo_tracked': GitHub is authoritative for tracked non-governance files; Brain is authoritative for untracked files.
 * - 'app_review' (default): In a multi-reviewer workspace, Brain approval loop is authoritative for protected
 *   shared files (incoming repo edits open proposals instead of overwriting silently); in a solo workspace,
 *   tracked non-governance files follow the repo while untracked files follow the Brain.
 */
export function syncAuthorityForFile(policy, { path, trackedInRepo = true, isMultiReviewer = false } = {}) {
  const p = normalizeApprovalPolicy(policy);
  const norm = normPath(path) ?? String(path ?? '').trim();
  if (norm === GOVERNANCE_PATH) {
    return { authoritative: 'brain', mode: p.sync_authority, requires_proposal_from_repo: true, reason: 'governance_always_reviewed' };
  }
  if (!trackedInRepo) {
    return { authoritative: 'brain', mode: p.sync_authority, requires_proposal_from_repo: false, reason: 'untracked_in_repo' };
  }
  if (p.sync_authority === 'app_mirror') {
    return { authoritative: 'brain', mode: 'app_mirror', requires_proposal_from_repo: false, pull_allowed: false, reason: 'app_mirror' };
  }
  if (p.sync_authority === 'repo_tracked') {
    return { authoritative: 'repo', mode: 'repo_tracked', requires_proposal_from_repo: false, pull_allowed: true, reason: 'repo_tracked' };
  }
  // Default: 'app_review'
  if (isMultiReviewer) {
    return { authoritative: 'brain', mode: 'app_review', requires_proposal_from_repo: true, pull_allowed: true, reason: 'team_approval_policy' };
  }
  return { authoritative: 'repo', mode: 'app_review', requires_proposal_from_repo: false, pull_allowed: true, reason: 'solo_repo_tracked' };
}
