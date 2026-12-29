// Pure projection and provenance helpers bridging @useroothq/core's concept-resolution
// engine (fact_themes, claim_themes, claims, claim_links, field_conflicts) to the Voice UI.
//
// Objections and Competitors stay out of Voice Themes — they belong directly in Company Brain
// playbooks (brain/objections/, brain/competitors/) via Brain proposals.

import { ExceptSet, inBook } from '@useroothq/core';
import { nameFromDomain } from './accountName.mjs';

export const VOICE_CATEGORIES = [
  'feedback',
  'feature_request',
  'bug',
  'churn_risk',
  'win_driver',
  'market_insight',
  'internal_insight',
];

const VOICE_CATEGORY_SET = new Set(VOICE_CATEGORIES);

/** Categories that route directly into Brain playbooks/decisions rather than Voice Themes. */
export const BRAIN_ONLY_CATEGORIES = new Set(['objection', 'competitor', 'comparison', 'our_decision', 'our_plan']);

const INTERNAL_KEYS = new Set([
  'internal_insight',
  'our_decision',
  'our_commitment',
  'our_plan',
  'our_view',
  'our_reply',
  'pitch_line',
  'decision',
  'promise',
  'open_question',
  'lesson',
  'risk',
  'idea',
  'milestone',
  'advice',
]);

const SYSTEM_LABELS = {
  wispr: 'Wispr Flow',
  wispr_flow: 'Wispr Flow',
  fireflies: 'Fireflies',
  fathom: 'Fathom',
  granola: 'Granola',
  gong: 'Gong',
  gmail: 'Gmail',
  gmail_oauth: 'Gmail',
  outlook: 'Outlook',
  google_calendar: 'Google Calendar',
  slack: 'Slack',
  hubspot: 'HubSpot',
  salesforce: 'Salesforce',
  pipedrive: 'Pipedrive',
  support: 'Support',
  zendesk: 'Zendesk',
  intercom: 'Intercom',
  manual: 'Manual',
  user: 'Manual',
  agent: 'Agent',
};

export const CATEGORY_LABELS = {
  feedback: 'Feedback',
  feature_request: 'Feature request',
  bug: 'Bug',
  churn_risk: 'Churn risk',
  win_driver: 'Win driver',
  market_insight: 'Market Insights',
  internal_insight: 'Internal Insights',
};

/**
 * Book-visibility guard for a Voice fact (account + contact).
 * - `book === null`: full workspace (admin/open, no personal records hidden).
 * - `book instanceof ExceptSet`: admin/open with teammates' personal records excluded;
 *   personal account/contact IDs are blocked while unlinked workspace facts remain visible.
 * - `book instanceof Set`: restricted member's book; BOTH accountId and recordId (when present)
 *   must be in the book, and unlinked rows (both null) fail closed unless `allowUnlinkedInternal`.
 */
export function factVisibleInBook(book, accountId, recordId, { allowUnlinkedInternal = false } = {}) {
  if (book === null) return true;
  if (accountId && !inBook(book, accountId)) return false;
  if (recordId && !inBook(book, recordId)) return false;
  const isRestrictedBook = !(book instanceof ExceptSet);
  if (!accountId && !recordId) return !isRestrictedBook || allowUnlinkedInternal;
  return true;
}

const BRAIN_FILE_BY_CATEGORY = {
  feedback: 'VALUE-PROP.md',
  feature_request: 'METRICS.md',
  bug: 'VALUE-PROP.md',
  churn_risk: 'STAGES.md',
  win_driver: 'HOW-WE-SELL.md',
  market_insight: 'MARKET.md',
  internal_insight: 'HOW-WE-SELL.md',
};

const MARKET_SIGNAL_RE = /\b(revops|gtm|go[- ]to[- ]market|crm|context graph|second brain|pipeline drift|data trust|ai search|aeo|geo|cold outreach|outbound sequence|adoption friction|willing to pay|pricing objection|switching cost|integration|api|hubspot|salesforce|attio|posthog)\b/i;

const SELF_BUSINESS_NOISE_RE = /\b(sold out|waiting to sign up|project work|training slowly|left texas|driving around|legal entity|ein\b|visa status|company registration|pick one focus|focus on over the next|slide \d+|contrast on slide|targets? about \$|goal for this year|we hit around|trying to hit around|in revenue.{0,20}next year|plans to expand from|minimum spend|facebook lead post|warm leads came from|team has five people|clients can feel random)\b/i;

function looksLikeDomain(s) {
  const v = String(s ?? '').trim();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v) && !v.includes(' ');
}

export function cleanCompanyDisplayName(rawName, rawDomain = null) {
  const name = String(rawName ?? '').trim();
  const domain = String(rawDomain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] || null;
  if (name && !looksLikeDomain(name)) return name;
  const dom = domain || (looksLikeDomain(name) ? name.toLowerCase() : null);
  if (dom) return nameFromDomain(dom) || dom;
  return name || null;
}

export function mapCoreCategoryToVoice(rawCategory, metadata = null, ctx = {}) {
  const meta = metadata && typeof metadata === 'object' ? metadata : {};
  const override = String(meta.voice_category ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (override && VOICE_CATEGORY_SET.has(override)) return override;

  const key = String(rawCategory ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (BRAIN_ONLY_CATEGORIES.has(key)) return null;

  // Purely personal / admin life chatter stays on the Person record, never in Voice of Customer.
  const frameType = String(meta.frame_type ?? '').trim().toLowerCase();
  const section = String(meta.section ?? '').trim().toLowerCase();
  if (frameType === 'personal' || section === 'personal') return null;

  // Anything said by a workspace member / invited teammate or inside an Internal / partner_planning call
  // is strictly Internal Insights — never Customer Feedback, Feature request, Bug, Churn risk, Win driver, or Market Insights.
  const speakerLc = String(ctx.speaker || meta.speaker || '').trim().toLowerCase();
  const speakerEmailLc = String(ctx.speakerEmail || '').trim().toLowerCase();
  const isInternalSpeaker = Boolean(
    (speakerLc && ctx.internalSpeakers?.has(speakerLc)) ||
    (speakerEmailLc && ctx.internalSpeakers?.has(speakerEmailLc)),
  );
  const isInternalCall = Boolean(
    ctx.isInternalCall ||
    meta.side === 'ours' ||
    frameType === 'partner_planning',
  );
  if (isInternalSpeaker || isInternalCall) {
    // Drop personal admin chatter even when spoken by the founder (e.g. EIN, visa, career focus).
    const sample = `${ctx.text || ''} ${meta.quote || ''}`;
    if (SELF_BUSINESS_NOISE_RE.test(sample) && !MARKET_SIGNAL_RE.test(sample)) return null;
    return 'internal_insight';
  }

  // Filter out external people talking purely about their own business/staffing/life
  // (stays on their Account/Person record, not Voice of Customer).
  const textBlob = `${ctx.text || ''} ${meta.quote || ''} ${meta.context || ''}`;
  if (SELF_BUSINESS_NOISE_RE.test(textBlob)) return null;

  // Networking / private external calls: ONLY surface as Market Insights when clearly about
  // our product category or buyer problem (evaluated on quote + text, NOT broad context words).
  const isNetworkingOrPrivate = Boolean(
    ctx.isNetworkingCall ||
    (String(meta.conversation_class ?? '').toLowerCase() === 'private' && frameType !== 'sales' && frameType !== 'customer' && frameType !== 'discovery'),
  );
  if (isNetworkingOrPrivate) {
    if (key === 'goal' || key === 'status_quo') return null;
    const directText = `${ctx.text || ''} ${meta.quote || ''}`;
    if (key === 'market_insight' && MARKET_SIGNAL_RE.test(directText)) return 'market_insight';
    if (MARKET_SIGNAL_RE.test(directText)) return 'market_insight';
    return null;
  }

  if (key === 'internal_insight' || INTERNAL_KEYS.has(key)) return 'internal_insight';
  if (key === 'bug') return 'bug';
  // Generic `goal` about a company's own revenue/niche targets is Account Context, not a Feature Request.
  if (key === 'feature_ask' || key === 'feature_request' || key === 'requirement' || key === 'must_have') {
    return 'feature_request';
  }
  if (key === 'goal') {
    return MARKET_SIGNAL_RE.test(textBlob) ? 'market_insight' : null;
  }
  if (key === 'risk_signal' || key === 'churn_risk' || key === 'blocker') return 'churn_risk';
  if (key === 'praise' || key === 'buying_signal' || key === 'expansion_signal' || key === 'win_driver' || key === 'referral') {
    return 'win_driver';
  }
  if (key === 'pain' || key === 'friction' || key === 'feedback' || key === 'adoption' || key === 'proficiency') {
    return 'feedback';
  }
  if (VOICE_CATEGORY_SET.has(key)) return key;
  return 'market_insight';
}

function formatShortDate(iso) {
  if (!iso) return 'Recent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function sourceBucket(rawSource) {
  const s = String(rawSource ?? '').toLowerCase();
  if (/gmail|mail|outlook|imap/.test(s)) return 'gmail';
  if (/slack/.test(s)) return 'slack';
  if (/hubspot|salesforce|pipedrive|crm/.test(s)) return 'hubspot';
  if (/support|zendesk|intercom/.test(s)) return 'support';
  return 'gong';
}

const GENERIC_SOURCE_KEYS = new Set(['', 'call', 'meeting', 'note', 'signal_extraction', 'engine_v2', 'system', 'root']);

export function inferSourceSystem(rawSource, sourceRef) {
  const s = String(rawSource ?? '').trim().toLowerCase();
  if (s && !GENERIC_SOURCE_KEYS.has(s)) return s;
  const ref = String(sourceRef ?? '').trim();
  const m = ref.match(/^source:\/\/([a-z0-9_-]+)\//i);
  if (m) return m[1].toLowerCase();
  return s;
}

export function systemLabel(rawSource, sourceRef = null) {
  const s = inferSourceSystem(rawSource, sourceRef);
  if (!s) return 'Call';
  return SYSTEM_LABELS[s] ?? (s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' '));
}

function sentimentFor(category) {
  if (category === 'win_driver') return 'positive';
  if (category === 'bug' || category === 'churn_risk') return 'negative';
  return 'neutral';
}

function buildTimeSeries(dates) {
  const now = Date.now();
  const dayMs = 86_400_000;
  let recent90 = 0;
  let prev90 = 0;
  const buckets = new Array(10).fill(0);
  for (const iso of dates) {
    const t = new Date(iso || now).getTime();
    if (!Number.isFinite(t)) continue;
    const ageDays = Math.max(0, Math.floor((now - t) / dayMs));
    if (ageDays <= 90) {
      recent90++;
      const idx = Math.min(9, Math.max(0, 9 - Math.floor(ageDays / 9)));
      buckets[idx]++;
    } else if (ageDays <= 180) {
      prev90++;
    }
  }
  const trendPct = prev90 > 0 ? Math.round(((recent90 - prev90) / prev90) * 100) : recent90 > 0 ? 100 : 0;
  return { recent90, prev90, trendPct, sparkline: buckets, bars: buckets };
}

/**
 * Project one @useroothq/core factThemes concept + themePage into the VoiceTheme UI contract
 * with full provenance (source, freshness, epistemic class, confirmed, conflicts, caused_by).
 * Returns null if the theme belongs only in Company Brain (competitor / objection-only).
 */
function speakerMatchesRecord(speakerName, recordName, voicedId, recordId) {
  if (voicedId && recordId && voicedId === recordId) return true;
  const s = String(speakerName ?? '').trim().toLowerCase();
  const r = String(recordName ?? '').trim().toLowerCase();
  if (!s || !r) return !s;
  if (s === r) return true;
  const sFirst = s.split(/\s+/)[0];
  const rFirst = r.split(/\s+/)[0];
  return Boolean(sFirst && rFirst && sFirst === rFirst);
}

export function projectFactThemeToVoice(
  themeSummary,
  page,
  {
    arrByEntity = new Map(),
    claimMetaById = new Map(),
    conflictsByEntity = new Map(),
    causedByMap = new Map(),
    internalSpeakers = null,
    internalSourceRefs = null,
    networkingSourceRefs = null,
    workspaceName = 'Workspace',
    workspaceDomain = null,
    brainSync = null,
  } = {},
) {
  if (!themeSummary || themeSummary.kind === 'competitor' || themeSummary.category === 'competitor') {
    return null;
  }

  const rawFacts = Array.isArray(page?.facts) ? page.facts : [];
  const projectedFacts = [];
  const categoryCounts = new Map();

  for (const f of rawFacts) {
    const metaRow = claimMetaById.get(f.id) ?? {};
    const meta = metaRow.metadata && typeof metaRow.metadata === 'object' ? metaRow.metadata : {};
    const text = String(f.text ?? '').trim();
    const sourceRef = metaRow.source_ref ?? null;
    const speakerName = String(meta.speaker || f.record?.name || '').trim();
    const recordMatchesSpeaker = speakerMatchesRecord(
      meta.speaker,
      f.record?.name,
      typeof meta.voiced_by_contact_id === 'string' ? meta.voiced_by_contact_id : null,
      f.record?.id ?? null,
    );
    const speakerEmail = recordMatchesSpeaker ? String(f.record?.email || '').trim() : '';
    const speakerContactId = recordMatchesSpeaker ? (f.record?.id ?? null) : null;
    const speakerPhotoUrl = recordMatchesSpeaker ? (f.record?.photo_url ?? null) : null;
    const speakerTitle = recordMatchesSpeaker ? (f.record?.title || null) : null;
    const voiceCat = mapCoreCategoryToVoice(f.category, meta, {
      speaker: speakerName,
      speakerEmail,
      text,
      isInternalCall: Boolean(sourceRef && internalSourceRefs?.has(sourceRef)),
      isNetworkingCall: Boolean(sourceRef && networkingSourceRefs?.has(sourceRef)),
      internalSpeakers,
    });
    if (!voiceCat) continue; // objection / competitor / personal / self-business -> stays out of Voice

    categoryCounts.set(voiceCat, (categoryCounts.get(voiceCat) ?? 0) + 1);
    const isInternal = voiceCat === 'internal_insight';
    const accountId = isInternal ? null : (f.account?.id ?? null);
    const rawDomain = isInternal
      ? workspaceDomain
      : (f.account?.domain || (looksLikeDomain(f.account?.name) ? String(f.account.name).toLowerCase() : null));
    const accountName = isInternal
      ? (workspaceName || 'Workspace')
      : (cleanCompanyDisplayName(f.account?.name, rawDomain) || 'Unlinked');
    const rawArr = isInternal ? 0 : Number(arrByEntity.get(accountId) ?? 0);
    const conflicts = accountId ? (conflictsByEntity.get(accountId) ?? []) : [];
    const causedByIds = causedByMap.get(f.id) ?? [];
    const reclassifications = Array.isArray(meta.reclassifications) ? meta.reclassifications : [];
    const latestReclass = reclassifications.length ? reclassifications[reclassifications.length - 1] : null;
    const quote = String(meta.quote || text).trim();
    const title = text || themeSummary.name;

    const resolvedSrc = inferSourceSystem(metaRow.source, sourceRef);
    const resolvedLabel = systemLabel(metaRow.source, sourceRef);

    projectedFacts.push({
      id: f.id,
      themeId: themeSummary.id,
      claimId: f.id,
      title,
      source: sourceBucket(resolvedSrc),
      sourceLabel: resolvedLabel,
      sourceSystem: resolvedLabel,
      sourceTitle: String(meta.source_title || meta.meeting_title || meta.title || '').trim() || null,
      sourceRef,
      date: formatShortDate(f.said_at),
      saidAt: f.said_at ?? null,
      quote,
      sentiment: sentimentFor(voiceCat),
      categoryTag: CATEGORY_LABELS[voiceCat] ?? voiceCat,
      voiceCategory: voiceCat,
      isInternal,
      clientTags: [accountName !== 'Unlinked' ? accountName : null, CATEGORY_LABELS[voiceCat]].filter(Boolean),
      contactId: speakerContactId,
      contactName: String(speakerName || (isInternal ? 'Team' : 'Buyer')),
      contactEmail: speakerEmail,
      contactPhotoUrl: speakerPhotoUrl,
      contactRole: isInternal ? 'Team' : (speakerTitle || 'Stakeholder'),
      companyName: accountName,
      companyDomain: rawDomain || null,
      companyId: accountId,
      industry: '',
      companySize: '',
      arr: rawArr,
      mrr: rawArr > 0 ? Math.round(rawArr / 12) : 0,
      stage: isInternal ? 'Internal' : '',
      plan: '',
      region: '',
      confirmed: meta.confirmed === true,
      confirmedBy: meta.confirmed_by ?? null,
      confirmedAt: meta.confirmed_at ?? null,
      epistemicClass: metaRow.epistemic_class ?? 'observed',
      freshness: metaRow.freshness ?? 'fresh',
      classifiedBy: meta.classified_by ?? 'model',
      reclassification: latestReclass,
      reclassifications,
      causedByIds,
      conflicts: conflicts.map((cf) => ({
        id: cf.id,
        property: cf.canonical_property ?? cf.property ?? null,
        status: cf.status,
        candidates: Array.isArray(cf.candidates) ? cf.candidates : [],
      })),
    });
  }

  if (!projectedFacts.length) return null;

  // Dominant Voice category across the theme's projected facts
  const primaryCategory =
    [...categoryCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'feedback';
  const isInternalTheme = primaryCategory === 'internal_insight';

  const byCompany = new Map();
  const sources = new Set();
  let pos = 0;
  let neu = 0;
  let neg = 0;
  for (const ev of projectedFacts) {
    sources.add(ev.source);
    if (ev.sentiment === 'positive') pos++;
    else if (ev.sentiment === 'negative') neg++;
    else neu++;
    if (!isInternalTheme) {
      byCompany.set(ev.companyName, Math.max(byCompany.get(ev.companyName) ?? 0, ev.arr));
    }
  }
  const topCompanies = [...byCompany.entries()]
    .map(([name, arr]) => ({ name, arr }))
    .sort((a, b) => b.arr - a.arr);
  const sumArr = isInternalTheme ? 0 : topCompanies.reduce((s, c) => s + c.arr, 0);
  const totalSent = Math.max(1, pos + neu + neg);
  const series = buildTimeSeries(projectedFacts.map((f) => f.saidAt));

  const latestSaidAt = projectedFacts
    .map((f) => f.saidAt)
    .filter(Boolean)
    .sort((a, b) => String(b).localeCompare(String(a)))[0] ?? null;

  return {
    id: themeSummary.id,
    slug: themeSummary.id,
    title: themeSummary.name,
    category: primaryCategory,
    status: 'Open',
    priority: sumArr >= 100000 || primaryCategory === 'churn_risk' || primaryCategory === 'bug' ? 'High' : 'Medium',
    assignee: 'Workspace',
    brainFile: brainSync?.path || BRAIN_FILE_BY_CATEGORY[primaryCategory] || 'MARKET.md',
    brainSync: brainSync
      ? {
          status: brainSync.status,
          path: brainSync.path,
          proposalId: brainSync.proposalId ?? null,
          syncedAt: brainSync.syncedAt ?? null,
          syncedEvidenceCount: brainSync.syncedEvidenceCount ?? projectedFacts.length,
          newMentions: Math.max(0, projectedFacts.length - (brainSync.syncedEvidenceCount ?? projectedFacts.length)),
          contradicts: brainSync.contradicts ?? null,
        }
      : null,
    evidenceCount: projectedFacts.length,
    trendPct: series.trendPct,
    recent90: series.recent90,
    prev90: series.prev90,
    sparkline: series.sparkline,
    bars: series.bars,
    sourcesCount: sources.size,
    contactsCount: topCompanies.length || projectedFacts.length,
    sumArr,
    topCompanies: topCompanies.slice(0, 5),
    moreCompaniesCount: Math.max(0, topCompanies.length - 5),
    categoryTags: [CATEGORY_LABELS[primaryCategory]].filter(Boolean),
    topicTags: [...new Set(projectedFacts.map((f) => f.companyName).filter(Boolean))].slice(0, 6),
    sentimentSplit: {
      positive: Math.round((pos / totalSent) * 100),
      neutral: Math.round((neu / totalSent) * 100),
      negative: Math.round((neg / totalSent) * 100),
    },
    updatedAt: formatShortDate(latestSaidAt),
    summary: themeSummary.description || projectedFacts[0]?.quote || '',
    recommendations: [],
    reactions: [],
    comments: [],
    evidence: projectedFacts,
    backedBy: 'fact_themes',
  };
}

/**
 * Pure provenance patch builder for Confirm (GET-1972) and Reclassify (GET-1973).
 * Preserves an immutable reclassification audit history and marks `classified_by = 'human'`.
 * When `preserveCanonicalCategory` is true (for core `claims`), keeps `value.category` on the
 * controlled claim taxonomy and stores the Voice override in `metadata.voice_category`.
 */
export function buildFactProvenancePatch(existingValue, action) {
  const isPlainObj = existingValue !== null && typeof existingValue === 'object' && !Array.isArray(existingValue);
  if (action?.requirePlainObject && !isPlainObj) {
    throw new Error('invalid_claim_value');
  }
  const val = isPlainObj ? { ...existingValue } : {};
  const prevMeta = val.metadata && typeof val.metadata === 'object' && !Array.isArray(val.metadata) ? { ...val.metadata } : {};
  const now = action?.now || new Date().toISOString();
  const actor = String(action?.actor || 'User').trim();

  if (action?.kind === 'confirm') {
    const confirmed = action.confirmed !== false;
    const prevEpistemic =
      typeof prevMeta.prev_epistemic_class === 'string' && prevMeta.prev_epistemic_class
        ? prevMeta.prev_epistemic_class
        : typeof action.currentEpistemicClass === 'string' && action.currentEpistemicClass
          ? action.currentEpistemicClass
          : 'inferred';
    const nextEpistemicClass = confirmed ? 'asserted' : prevEpistemic;
    return {
      ...val,
      metadata: {
        ...prevMeta,
        confirmed,
        confirmed_by: confirmed ? actor : null,
        confirmed_at: confirmed ? now : null,
        prev_epistemic_class: confirmed ? prevEpistemic : null,
        classified_by: 'human',
      },
      _nextEpistemicClass: nextEpistemicClass,
    };
  }

  if (action?.kind === 'reclassify') {
    const nextCat = String(action.category ?? '').trim().toLowerCase();
    if (!VOICE_CATEGORY_SET.has(nextCat)) {
      throw new Error(`invalid_voice_category:${nextCat}`);
    }
    const reason = String(action.reason ?? '').trim();
    if (!reason) {
      throw new Error('reason_required');
    }
    const prevCat = String(prevMeta.voice_category || val.category || 'feedback')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const prevHistory = Array.isArray(prevMeta.reclassifications) ? [...prevMeta.reclassifications] : [];
    const entry = { from: prevCat, to: nextCat, reason, by: actor, at: now };
    const nextMeta = {
      ...prevMeta,
      voice_category: nextCat,
      classified_by: 'human',
      reclassifications: [...prevHistory, entry],
    };
    if (nextCat === 'internal_insight') {
      nextMeta.side = 'ours';
    } else if (nextMeta.side === 'ours') {
      nextMeta.side = 'theirs';
    }
    if (action.preserveCanonicalCategory) {
      return {
        ...val,
        metadata: nextMeta,
      };
    }
    return {
      ...val,
      category: nextCat,
      metadata: nextMeta,
    };
  }

  throw new Error(`unknown_provenance_action:${String(action?.kind ?? '')}`);
}

const PLACEHOLDER_COMPANY_RE = /^(?:acme(?:\s+corp)?|bright\s*tech|example(?:\s+corp|\s+co|\s+company)?|test(?:\s+company|\s+co)?|foo|bar|baz|xyz|company\s+[a-z0-9]+)$/i;

function normalizeForMatch(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalize raw email / transcript text: unify CRLF, trim trailing spaces,
 * and collapse excessive blank lines (e.g. Outlook/Gmail 10+ empty lines) to at most one blank line.
 */
function cleanReadableText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Pull the fullest readable text from a meeting/email observation (checking `value.summary`,
 * `raw.transcript`, `raw.text`, `raw.body_text`, `norm.body`, and `raw.summary` without
 * prepending a duplicate title onto the message body).
 */
export function extractObservationText(obs, norm = {}) {
  const raw = obs?.raw && typeof obs.raw === 'object' ? obs.raw : {};
  const val = obs?.value && typeof obs.value === 'object' ? obs.value : {};
  const candidates = [
    typeof raw.transcript === 'string' ? raw.transcript : '',
    typeof raw.full_transcript === 'string' ? raw.full_transcript : '',
    Array.isArray(raw.transcript)
      ? raw.transcript.map((t) => (typeof t === 'string' ? t : `${t?.speaker ? `${t.speaker}: ` : ''}${t?.text || ''}`)).join('\n')
      : '',
    typeof raw.body_text === 'string' ? raw.body_text : '',
    typeof raw.text === 'string' ? raw.text : '',
    typeof val.summary === 'string' ? val.summary : '',
    typeof norm.body === 'string' ? norm.body : '',
    typeof raw.summary === 'string' ? raw.summary : '',
    typeof val.description === 'string' ? val.description : '',
  ]
    .map(cleanReadableText)
    .filter(Boolean);
  const longest = candidates.sort((a, b) => b.length - a.length)[0] || '';
  if (longest) return longest;
  return cleanReadableText(norm.title || raw.title || '');
}

/**
 * Split a long transcript into overlapping windows so mentions deep in a call are scanned.
 */
export function chunkTranscript(text, { chunkSize = 6000, overlap = 400, maxChunks = 6 } = {}) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];
  const chunks = [];
  const step = Math.max(1, chunkSize - overlap);
  for (let start = 0; start < clean.length && chunks.length < maxChunks; start += step) {
    chunks.push(clean.slice(start, start + chunkSize));
    if (start + chunkSize >= clean.length) break;
  }
  return chunks;
}

/**
 * Strictly verify that an LLM-extracted third-party mention is grounded in the source text:
 * - rejects obvious placeholder company names (e.g. Acme Corp, BrightTech)
 * - requires the company name to appear verbatim (normalized) inside `sourceText`
 * - requires a non-empty verbatim quote (>= 12 chars) that appears inside `sourceText`
 */
export function verifyMentionGrounded(item, sourceText) {
  const name = String(item?.company_name ?? '').trim();
  const quote = String(item?.quote ?? '').trim();
  if (!name || name.length < 2) return { ok: false, reason: 'missing_name' };
  if (PLACEHOLDER_COMPANY_RE.test(name)) return { ok: false, reason: 'placeholder_name' };

  const normSource = normalizeForMatch(sourceText);
  const normName = normalizeForMatch(name);
  if (!normSource || !normName) return { ok: false, reason: 'empty_source' };
  if (!normSource.includes(normName)) return { ok: false, reason: 'name_not_in_source' };

  const normQuote = normalizeForMatch(quote);
  if (normQuote.length < 12) return { ok: false, reason: 'quote_too_short' };
  if (!normSource.includes(normQuote)) return { ok: false, reason: 'quote_not_verbatim' };

  return { ok: true, reason: null };
}
