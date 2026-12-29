// Third-party ("about, not with") mention extraction, grounding, normalization, and loading.
//
// Covers both external companies and external people talked about in calls, emails, or notes.
// Every mention is stored as a `third_party_mention` claim with `epistemic_class: 'second_hand'`
// so first-hand direct interactions and second-hand hearsay are never conflated.

export const MENTION_KINDS = [
  'prospect_signal',
  'competitor',
  'vendor_tool',
  'partner_intro',
  'customer_example',
  'general_mention',
];

const MENTION_KIND_SET = new Set(MENTION_KINDS);

const LEGACY_KIND_MAP = {
  design_partner: 'partner_intro',
  referral: 'partner_intro',
  partner: 'partner_intro',
  intro: 'partner_intro',
  high_fit_account: 'prospect_signal',
  prospect: 'prospect_signal',
  lead: 'prospect_signal',
  churn_risk: 'customer_example',
  customer: 'customer_example',
  case_study: 'customer_example',
  vendor: 'vendor_tool',
  tool: 'vendor_tool',
  software: 'vendor_tool',
  other: 'general_mention',
};

export function normalizeMentionKind(raw) {
  const k = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (MENTION_KIND_SET.has(k)) return k;
  if (k in LEGACY_KIND_MAP) return LEGACY_KIND_MAP[k];
  return 'general_mention';
}

export function cleanMentionKey(name) {
  return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function normalizeDomain(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].trim();
  return d && d.includes('.') ? d : null;
}

export function normalizeEmail(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function formatMentionSourceLabel(source, sourceRef) {
  const s = String(source || '').toLowerCase();
  if (s === 'wispr' || String(sourceRef || '').startsWith('wispr')) return 'Wispr';
  if (s.includes('gong')) return 'Gong';
  if (s.includes('fireflies')) return 'Fireflies';
  if (s.includes('fathom')) return 'Fathom';
  if (s.includes('granola')) return 'Granola';
  if (s.includes('recall') || s.includes('zoom') || s.includes('meet')) return 'Call';
  if (s.includes('gmail') || s.includes('email') || s.includes('outlook')) return 'Email';
  if (s.includes('slack')) return 'Slack';
  if (s.includes('linkedin')) return 'LinkedIn';
  if (!s) return 'Conversation';
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function normText(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D"']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Anti-hallucination gate for extracted company or person mentions.
 * Requires the named entity and a >=12-char verbatim quote to appear in the source transcript.
 */
export function verifyEntityMentionGrounded(item, fullText) {
  const entityType = item?.entity_type === 'person' ? 'person' : 'company';
  const name = entityType === 'person'
    ? String(item?.person_name || item?.name || '').trim()
    : String(item?.company_name || item?.name || '').trim();
  const quote = String(item?.quote || '').trim();

  if (!name || name.length < 2) return { ok: false, reason: 'missing_name' };
  if (entityType === 'person' && !/\s/.test(name)) {
    // Single-word person names ("Alex", "Sarah") are too ambiguous to create parked person records.
    return { ok: false, reason: 'single_word_person' };
  }
  if (!quote || quote.length < 12) return { ok: false, reason: 'missing_or_short_quote' };

  const hay = normText(fullText);
  const nameNorm = normText(name);
  if (!nameNorm || !hay.includes(nameNorm)) {
    return { ok: false, reason: 'name_not_in_source' };
  }

  const quoteNorm = normText(quote);
  if (!quoteNorm || quoteNorm.length < 10) return { ok: false, reason: 'quote_too_short' };
  if (hay.includes(quoteNorm)) return { ok: true };

  // Allow slight punctuation/ellipsis truncation by checking a contiguous 5-word anchor from the quote.
  const words = quoteNorm.split(' ').filter(Boolean);
  if (words.length >= 5) {
    const anchor = words.slice(0, 5).join(' ');
    if (hay.includes(anchor)) return { ok: true };
    const tail = words.slice(-5).join(' ');
    if (hay.includes(tail)) return { ok: true };
  }
  return { ok: false, reason: 'quote_not_in_source' };
}

/**
 * Prompt for extracting third-party company and person mentions across the 6 canonical categories.
 */
export function buildMentionExtractionPrompt({ corpus, ownName, ownDom }) {
  return [
    `Extract clearly named external COMPANIES and external PEOPLE (full name: first + last) that are TALKED ABOUT as third-party mentions ("about, not with").`,
    `Classify each mention into one of 6 categories (mention_kind):`,
    `  - prospect_signal : potential buyer, high-fit account, or person we should reach out to`,
    `  - competitor      : competing product or alternative discussed in comparison or displacement`,
    `  - vendor_tool     : meaningful software tool/vendor discussed in their GTM/data stack or evaluation (e.g. Clay, Apollo, HubSpot, Gong, PostHog, Salesforce — still skip generic OS/chat utilities like Google, Zoom, Slack, Gmail, Microsoft, Apple unless explicitly evaluated as a vendor)`,
    `  - partner_intro   : warm referral, design partner, intro, or channel/agency partner`,
    `  - customer_example: customer, case study, benchmark, win story, or churn warning cited`,
    `  - general_mention : other substantive external company or person discussed by name`,
    `Skip our own workspace (${ownName || 'Root'} / ${ownDom || 'useroothq.com'}) and skip internal teammates.`,
    `CRITICAL GROUNDING RULES:`,
    `  1. Never invent or guess a name. Every company_name or person_name MUST appear verbatim in the DOC text.`,
    `  2. For entity_type="person", require a full name (first + last) — never extract bare first names.`,
    `  3. \`quote\` MUST be a verbatim excerpt (>= 12 chars) copied directly from that DOC.`,
    `Return JSON ONLY:`,
    `{"mentions":[{"entity_type":"company|person","company_name":"Exact Company Name or null","company_domain":null,"person_name":"Full Name or null","person_email":null,"person_title":null,"mention_kind":"prospect_signal|competitor|vendor_tool|partner_intro|customer_example|general_mention","mentioned_by":"Speaker or team member","summary":"1 concise sentence explaining why they were mentioned","quote":"exact verbatim excerpt from DOC","source_ref":"matching source_ref from DOC","date":"YYYY-MM-DD"}]}`,
    `If none qualify, return {"mentions":[]}. Return ONLY valid JSON.`,
    ``,
    corpus,
  ].join('\n');
}

/**
 * Format a `claims` row (`property = 'third_party_mention'`) into the unified API/UI/MCP shape.
 */
export function formatMentionClaim(row, { entityLabel = null, entityStatus = null } = {}) {
  const v = row?.value && typeof row.value === 'object' ? row.value : {};
  const m = v.metadata && typeof v.metadata === 'object' ? v.metadata : {};
  const entityType = m.entity_type === 'person' || entityLabel?.type === 'person' ? 'person' : 'company';
  const companyName = String(m.company_name || (entityType === 'company' ? (v.label || entityLabel?.name) : '') || '').trim() || null;
  const personName = String(m.person_name || (entityType === 'person' ? (v.label || entityLabel?.name) : '') || '').trim() || null;
  const displayName = (entityType === 'person' ? personName : companyName) || String(v.label || entityLabel?.name || 'Mention').trim();
  const isoDate = row?.valid_from || row?.computed_at || null;

  return {
    id: row.id,
    entityId: row.entity_id || null,
    entityType,
    entityStatus: entityStatus ?? null,
    name: displayName,
    companyName: companyName || (entityType === 'company' ? displayName : null),
    companyDomain: m.company_domain || (entityType === 'company' ? entityLabel?.domain : null) || null,
    personName,
    personEmail: m.person_email || null,
    personTitle: m.person_title || null,
    linkedAccount: Boolean(row.entity_id && entityLabel),
    kind: normalizeMentionKind(m.mention_kind),
    summary: String(v.content || '').trim(),
    quote: String(m.quote || '').trim(),
    mentionedBy: String(m.mentioned_by || 'Team').trim(),
    source: m.source || null,
    sourceLabel: formatMentionSourceLabel(m.source, m.source_ref),
    sourceRef: m.source_ref || null,
    date: formatShortDate(isoDate),
    isoDate,
    epistemicClass: row.epistemic_class || 'second_hand',
  };
}

/**
 * Load third-party mentions (`property = 'third_party_mention'`) for one or more entity IDs.
 * Used by GET /v2/accounts/:id, GET /v2/people/:id, and POST /v2/context.
 */
export async function loadEntityMentions(supabase, workspaceId, entityIds, { limit = 20 } = {}) {
  const ids = [...new Set((Array.isArray(entityIds) ? entityIds : [entityIds]).filter(Boolean))];
  if (!ids.length) return [];
  const { data: rows, error } = await supabase
    .from('claims')
    .select('id, entity_id, property, value, epistemic_class, valid_from, computed_at')
    .eq('workspace_id', workspaceId)
    .eq('property', 'third_party_mention')
    .in('entity_id', ids)
    .is('invalid_at', null)
    .order('computed_at', { ascending: false })
    .limit(Math.min(100, Math.max(1, Number(limit) || 20)));

  if (error || !rows?.length) return [];
  return rows.map((r) => {
    const f = formatMentionClaim(r);
    return {
      id: f.id,
      entity_id: f.entityId,
      entity_type: f.entityType,
      name: f.name,
      kind: f.kind,
      summary: f.summary,
      quote: f.quote || null,
      mentioned_by: f.mentionedBy,
      source: f.sourceLabel,
      source_ref: f.sourceRef,
      occurred_at: f.isoDate,
      epistemic_class: f.epistemicClass,
    };
  });
}
