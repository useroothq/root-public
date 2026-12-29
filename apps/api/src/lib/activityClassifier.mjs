// Activity classifier: runs at the front door of every incoming activity (meeting, call, email,
// Slack, support ticket, CRM event) to assign a Root Activity tag AND separate Internal calls
// from external customer/prospect conversations before downstream Voice & CRM pipelines run.
//
// Two-stage confidence-gated pipeline:
//   1. Deterministic fast-path: checks workspace member login/connected emails (including personal
//      Gmail/Outlook logins!) + company domains + explicit title/source cues. High-confidence
//      decisions (>= CLASSIFIER_CONFIDENCE_THRESHOLD) return immediately with zero LLM cost.
//   2. LLM fallback: ambiguous calls (mixed workspace members + unrecognized/generic attendees,
//      confidence < threshold) escalate to a fast structured LLM pass.

import { createMessage, messageText, pipelineModel } from './llm.mjs';

export const CLASSIFIER_CONFIDENCE_THRESHOLD = 0.85;

export const ROOT_ACTIVITY_TAGS = [
  'Sales call',
  'Customer call',
  'Internal call',
  'Partner call',
  'Investor call',
  'Network call',
  'Vendor / Skip',
  'Customer email',
  'Internal email',
  // Legacy tags retained for backwards compatibility with previously classified activities
  'Networking call',
  'Support ticket',
  'Discovery call',
  'Deal desk',
  'CRM event',
];

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'icloud.com',
  'yahoo.com', 'proton.me', 'protonmail.com', 'live.com', 'me.com', 'gmx.de', 'gmx.net', 'web.de',
]);

const INTERNAL_TITLE_RE =
  /\b(standup|stand-up|daily sync|weekly sync|team sync|all[- ]hands|retro|retrospective|sprint|planning|1:1|1-on-1|one-on-one|internal|staff meeting|leadership sync|pipeline review|forecast review|gtm sync|revops sync|product sync|eng sync|board prep|offsite|co-?founder)\b/i;

const NETWORKING_TITLE_RE =
  /\b(coffee|catch[- ]?up|networking|advisor|mentor|founder chat|lunch|drinks|podcast|panel|conference|community|warm intro)\b/i;

const DISCOVERY_TITLE_RE =
  /\b(discovery|intro|introduction|qualification|qualify|first call|initial call|demo|walkthrough|exploratory)\b/i;

const SALES_TITLE_RE =
  /\b(sales|proposal|pricing|closing|close plan|customer|onboarding|qbr|renewal|kickoff|account review|pilot|evaluation|trial)\b/i;

const SUPPORT_RE =
  /\b(support|ticket|bug|incident|outage|helpdesk|zendesk|intercom|troubleshoot|broken|error|issue #|sev-[12])\b/i;

const DEAL_DESK_RE =
  /\b(deal[- ]desk|procurement|redline|msa|dpa|order form|pricing approval|discount|legal review|security review|infosec)\b/i;

function normalizeDomain(raw, { allowFree = false } = {}) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0];
  if (!s || !s.includes('.')) return null;
  if (!allowFree && FREE_EMAIL_DOMAINS.has(s)) return null;
  return s;
}

function emailDomain(email, { allowFree = false } = {}) {
  if (!email || typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  return normalizeDomain(email.slice(at + 1), { allowFree });
}

function normalizeEmail(email) {
  if (!email || typeof email !== 'string') return null;
  const clean = email.trim().toLowerCase();
  return clean.includes('@') ? clean : null;
}

function matchesInternalDomain(domain, internalDomains) {
  if (!domain || !internalDomains || internalDomains.size === 0) return false;
  if (internalDomains.has(domain)) return true;
  for (const d of internalDomains) {
    if (domain.endsWith(`.${d}`)) return true;
  }
  return false;
}

function routingForTag(tag, isInternal) {
  if (isInternal || tag === 'Internal call') return 'internal_notes_only';
  if (tag === 'Networking call') return 'networking_notes_only';
  if (tag === 'Support ticket') return 'support_triage';
  if (tag === 'CRM event') return 'crm_hygiene';
  return 'voice_and_crm';
}

/**
 * Load both the workspace's internal domains AND all known workspace member email addresses
 * (login emails including personal Gmail/Outlook logins, member_addresses, and connected mailboxes).
 */
export async function loadInternalContext(supabase, workspaceId) {
  const internalDomains = new Set();
  const memberEmails = new Set();
  if (!supabase || !workspaceId) return { internalDomains, memberEmails };
  try {
    const [wsRes, ownRes, membersRes, addrRes, connRes] = await Promise.all([
      supabase.from('workspaces').select('website, team_id').eq('id', workspaceId).maybeSingle(),
      supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId),
      supabase.from('workspace_members').select('user_id, users(email)').eq('workspace_id', workspaceId).limit(200),
      supabase.from('member_addresses').select('email').eq('workspace_id', workspaceId).limit(500),
      supabase.from('workflow_provider_connections').select('account_email').eq('workspace_id', workspaceId).limit(500),
    ]);
    if (wsRes.error) console.warn('[activityClassifier] workspaces query failed:', wsRes.error.message);
    if (membersRes.error) console.warn('[activityClassifier] workspace_members query failed:', membersRes.error.message);

    const wsDomain = normalizeDomain(wsRes.data?.website, { allowFree: false });
    if (wsDomain) internalDomains.add(wsDomain);

    for (const row of ownRes.data ?? []) {
      const d = normalizeDomain(row?.domain, { allowFree: false });
      if (d) internalDomains.add(d);
    }

    for (const m of membersRes.data ?? []) {
      const em = normalizeEmail(m?.users?.email);
      if (em) {
        memberEmails.add(em);
        const d = emailDomain(em, { allowFree: false });
        if (d) internalDomains.add(d);
      }
    }

    for (const row of addrRes.data ?? []) {
      const em = normalizeEmail(row?.email);
      if (em) memberEmails.add(em);
    }

    for (const row of connRes.data ?? []) {
      const em = normalizeEmail(row?.account_email);
      if (em) memberEmails.add(em);
    }

    // Pending invited teammates count as internal immediately so calls with them
    // are tagged Internal call even before they accept the invite.
    const teamId = wsRes.data?.team_id;
    if (teamId) {
      const invRes = await supabase
        .from('team_invitations')
        .select('email')
        .eq('team_id', teamId)
        .eq('status', 'pending')
        .limit(200);
      for (const row of invRes?.data ?? []) {
        const em = normalizeEmail(row?.email);
        if (em) memberEmails.add(em);
      }
    }
  } catch (err) {
    console.warn('[activityClassifier] loadInternalContext failed:', err?.message || err);
  }
  return { internalDomains, memberEmails };
}

/**
 * Backward-compatible helper returning only the workspace's internal corporate domains.
 */
export async function loadInternalDomains(supabase, workspaceId) {
  const { internalDomains } = await loadInternalContext(supabase, workspaceId);
  return internalDomains;
}

/**
 * Normalize an observation row (from DB `observations` table OR from `logActivity` hook ctx)
 * into a consistent shape `{ property, source, title, body, rawData }`.
 */
export function normalizeObservation(obs) {
  const val = (obs?.value && typeof obs.value === 'object') ? obs.value : {};
  const raw = (obs?.raw && typeof obs.raw === 'object')
    ? obs.raw
    : (obs?.rawData && typeof obs.rawData === 'object')
      ? obs.rawData
      : (obs?.metadata && typeof obs.metadata === 'object')
        ? obs.metadata
        : {};

  const title = String(
    raw.title ||
    raw.meeting_title ||
    raw.event_summary ||
    raw.subject ||
    val.title ||
    val.event_name ||
    obs?.summary ||
    val.summary ||
    raw.summary ||
    '',
  ).trim();

  const body = String(
    obs?.description ||
    val.description ||
    raw.transcript ||
    raw.body ||
    raw.text ||
    (typeof obs?.value === 'string' ? obs.value : '') ||
    '',
  ).trim();

  return {
    property: String(obs?.property || (obs?.type ? `interaction.${obs.type}` : '')).toLowerCase(),
    source: String(obs?.source || '').toLowerCase(),
    title,
    body,
    rawData: raw,
  };
}

/**
 * Stage 1: Pure deterministic decision-model classifier for an incoming activity/observation.
 * Emits `confidence` (0..1) and `needsLlmReview` when below CLASSIFIER_CONFIDENCE_THRESHOLD.
 */
export function classifyActivity(obs, { internalDomains = new Set(), memberEmails = new Set() } = {}) {
  const { property: prop, source, title, body, rawData: meta } = normalizeObservation(obs);
  const haystack = `${title} ${body.slice(0, 1500)}`;

  // Collect participant emails from common metadata shapes — preserve free email domains (gmail.com etc.)
  // so a prospect on Gmail is recognized as external unless their exact email is in memberEmails.
  const rawParticipants = [
    ...(Array.isArray(meta.attendees) ? meta.attendees : []),
    ...(Array.isArray(meta.participants) ? meta.participants : []),
    ...(Array.isArray(meta.emails) ? meta.emails : []),
    meta.from,
    meta.to,
    meta.sender_email,
  ].filter(Boolean);

  const participantEmails = [...new Set(
    rawParticipants
      .map((p) => normalizeEmail(typeof p === 'string' ? p : p?.email || p?.address || ''))
      .filter(Boolean),
  )];

  const isInternalParticipant = (email) => {
    if (memberEmails.has(email)) return true;
    const corpDomain = emailDomain(email, { allowFree: false });
    return matchesInternalDomain(corpDomain, internalDomains);
  };

  const internalParticipants = participantEmails.filter(isInternalParticipant);
  const externalParticipants = participantEmails.filter((e) => !isInternalParticipant(e));
  const externalHasCorporateDomain = externalParticipants.some((e) => !!emailDomain(e, { allowFree: false }));
  const externalOnlyFreeMail = externalParticipants.length > 0 && !externalHasCorporateDomain;

  const hasKnownInternalSet = internalDomains.size > 0 || memberEmails.size > 0;
  const hasExternalParticipant = hasKnownInternalSet && externalParticipants.length > 0;
  const allInternalParticipants =
    hasKnownInternalSet &&
    participantEmails.length > 0 &&
    externalParticipants.length === 0;
  const allByMemberEmails =
    allInternalParticipants &&
    participantEmails.every((e) => memberEmails.has(e));

  const isMeetingOrCall =
    prop.includes('meeting') ||
    prop.includes('call') ||
    /fathom|gong|fireflies|zoom|meet|granola|call/i.test(source);

  const isEmail = prop.includes('email') || /gmail|outlook|mail|imap/i.test(source);
  const isSlack = source.includes('slack') || prop.includes('slack');
  const isCrmSync =
    /hubspot|salesforce|pipedrive|attio/i.test(source) &&
    !isMeetingOrCall &&
    !isEmail;

  // 0. Explicit internal teammate email (never confused with a buyer/customer email)
  if (isEmail && (meta.root_tag === 'Internal email' || meta.is_internal === true || allInternalParticipants)) {
    return {
      activityTag: 'Internal email',
      isInternal: true,
      routingAction: 'internal_notes_only',
      confidence: 0.99,
      needsLlmReview: false,
      reason: 'All email participants are internal workspace members',
    };
  }

  // 1. Meetings & calls: deterministic workspace-member fast path first, then scored rules
  if (isMeetingOrCall) {
    if (allInternalParticipants) {
      return {
        activityTag: 'Internal call',
        isInternal: true,
        routingAction: 'internal_notes_only',
        confidence: allByMemberEmails ? 0.99 : 0.98,
        needsLlmReview: false,
        reason: allByMemberEmails
          ? 'All meeting attendees match logged-in workspace member emails'
          : 'All meeting attendees belong to workspace internal domain or members',
      };
    }
    if (!hasExternalParticipant && INTERNAL_TITLE_RE.test(title)) {
      return {
        activityTag: 'Internal call',
        isInternal: true,
        routingAction: 'internal_notes_only',
        confidence: 0.92,
        needsLlmReview: false,
        reason: `Internal meeting pattern matched title "${title.slice(0, 60)}"`,
      };
    }
    if (SUPPORT_RE.test(title)) {
      return {
        activityTag: 'Support ticket',
        isInternal: false,
        routingAction: 'support_triage',
        confidence: 0.91,
        needsLlmReview: false,
        reason: 'External support/incident call matched title',
      };
    }
    if (DEAL_DESK_RE.test(title)) {
      return {
        activityTag: 'Deal desk',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: 0.91,
        needsLlmReview: false,
        reason: 'Deal desk / procurement meeting with external buyer',
      };
    }
    if (NETWORKING_TITLE_RE.test(title)) {
      return {
        activityTag: 'Networking call',
        isInternal: false,
        routingAction: 'networking_notes_only',
        confidence: 0.88,
        needsLlmReview: false,
        reason: 'Networking / coffee chat call matched title',
      };
    }
    if (DISCOVERY_TITLE_RE.test(title)) {
      return {
        activityTag: 'Discovery call',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: externalHasCorporateDomain ? 0.90 : 0.86,
        needsLlmReview: false,
        reason: 'Discovery / intro call with external prospect',
      };
    }
    // Ambiguous mixed meeting: internal-sounding title (e.g. "Weekly sync") WITH an external attendee
    // (could be a contractor/co-founder on an unrecognized email OR a recurring customer check-in).
    if (hasExternalParticipant && INTERNAL_TITLE_RE.test(title)) {
      return {
        activityTag: 'Sales call',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: 0.66,
        needsLlmReview: true,
        reason: 'Internal-style title with external attendee — below confidence threshold, needs LLM check',
      };
    }
    // Clear external corporate domain + explicit sales/customer title
    if (externalHasCorporateDomain && SALES_TITLE_RE.test(title)) {
      return {
        activityTag: 'Sales call',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: 0.89,
        needsLlmReview: false,
        reason: 'External corporate attendee with sales/customer call title',
      };
    }
    // Mixed meeting with only free-mail external attendee and generic title (could be private/networking/founder)
    if (externalOnlyFreeMail) {
      return {
        activityTag: 'Sales call',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: 0.65,
        needsLlmReview: true,
        reason: 'External attendee uses free email with generic title — needs LLM check',
      };
    }
    // Generic title with external corporate domain (moderate confidence — escalate to LLM if transcript available)
    if (externalHasCorporateDomain) {
      return {
        activityTag: 'Sales call',
        isInternal: false,
        routingAction: 'voice_and_crm',
        confidence: body.length >= 80 ? 0.78 : 0.86,
        needsLlmReview: body.length >= 80,
        reason: 'External corporate attendee with generic title',
      };
    }
    return {
      activityTag: 'Sales call',
      isInternal: false,
      routingAction: 'voice_and_crm',
      confidence: 0.64,
      needsLlmReview: true,
      reason: 'Call without clear attendee domains or title cues — needs LLM check',
    };
  }

  // 2. Support ticket
  if (/zendesk|intercom|linear|helpscout|front|support/i.test(source) || SUPPORT_RE.test(title)) {
    return {
      activityTag: 'Support ticket',
      isInternal: false,
      routingAction: 'support_triage',
      confidence: 0.9,
      needsLlmReview: false,
      reason: 'Support channel or ticket pattern matched',
    };
  }

  // 3. Deal desk (Slack #deal-desk or procurement email)
  if ((isSlack && /deal[-_ ]?desk|pricing|legal/i.test(String(meta.channel || title))) || DEAL_DESK_RE.test(haystack)) {
    return {
      activityTag: 'Deal desk',
      isInternal: false,
      routingAction: 'voice_and_crm',
      confidence: 0.88,
      needsLlmReview: false,
      reason: 'Deal desk / procurement context',
    };
  }

  // 4. Customer email (still check if purely internal)
  if (isEmail) {
    if (allInternalParticipants) {
      return {
        activityTag: 'Internal call',
        isInternal: true,
        routingAction: 'internal_notes_only',
        confidence: 0.94,
        needsLlmReview: false,
        reason: 'Internal-only email thread among workspace members',
      };
    }
    return {
      activityTag: 'Customer email',
      isInternal: false,
      routingAction: 'voice_and_crm',
      confidence: 0.9,
      needsLlmReview: false,
      reason: 'External email thread',
    };
  }

  // 5. CRM sync event
  if (isCrmSync) {
    return {
      activityTag: 'CRM event',
      isInternal: false,
      routingAction: 'crm_hygiene',
      confidence: 0.95,
      needsLlmReview: false,
      reason: 'CRM field or stage sync event',
    };
  }

  return {
    activityTag: 'Sales call',
    isInternal: false,
    routingAction: 'voice_and_crm',
    confidence: 0.72,
    needsLlmReview: true,
    reason: 'Default external customer activity',
  };
}

async function classifyWithLlm(obs, ruleResult, { workspaceId = null, internalDomains = new Set(), memberEmails = new Set() } = {}) {
  const { title, body, source, rawData: meta } = normalizeObservation(obs);
  const rawParticipants = [
    ...(Array.isArray(meta.attendees) ? meta.attendees : []),
    ...(Array.isArray(meta.participants) ? meta.participants : []),
    ...(Array.isArray(meta.emails) ? meta.emails : []),
  ].filter(Boolean);
  const participants = [...new Set(
    rawParticipants.map((p) => normalizeEmail(typeof p === 'string' ? p : p?.email || p?.address || '')).filter(Boolean),
  )];
  const internalList = participants.filter((e) => memberEmails.has(e) || matchesInternalDomain(emailDomain(e, { allowFree: false }), internalDomains));
  const externalList = participants.filter((e) => !internalList.includes(e));

  const prompt = `Classify this business meeting/activity into EXACTLY ONE Root activity tag.
Allowed tags: ${ROOT_ACTIVITY_TAGS.join(', ')}.

Rules:
- "Internal call" (isInternal: true) if participants are internal teammates, co-founders, or contractors discussing internal plans, product, strategy, or ops — NOT a customer/prospect buying or using the product.
- "Networking call" (isInternal: false) if it is a coffee chat, advisor/mentor call, podcast, or founder catch-up with no active deal.
- "Discovery call" / "Sales call" / "Deal desk" / "Support ticket" (isInternal: false) if an external prospect or customer is discussing their buying needs, product usage, pricing, contract, or support issue.

Return ONLY valid JSON:
{"activityTag": "...", "isInternal": true|false, "confidence": 0.0-1.0, "reason": "short 1-sentence reason"}

Source: ${source || 'unknown'}
Title: ${title || '(untitled)'}
Internal attendees (${internalList.length}): ${internalList.map((e) => e.split('@')[1] || 'member').join(', ') || 'none'}
Other attendees (${externalList.length}): ${externalList.map((e) => e.split('@')[1] || 'unknown').join(', ') || 'none'}
Rule hint: ${ruleResult.activityTag} (${ruleResult.reason})
Excerpt: ${body.slice(0, 2000) || '(no transcript excerpt)'}`;

  if (!workspaceId) return null;
  try {
    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'activity-classifier',
      model: pipelineModel(),
      max_tokens: 180,
      accept: (t) => t.includes('{'),
      messages: [{ role: 'user', content: prompt }],
    });
    const rawText = messageText(msg) || '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const tag = ROOT_ACTIVITY_TAGS.includes(parsed.activityTag) ? parsed.activityTag : ruleResult.activityTag;
    const isInternal = tag === 'Internal call' || parsed.isInternal === true;
    const conf = typeof parsed.confidence === 'number'
      ? Math.max(0.5, Math.min(0.99, parsed.confidence))
      : 0.85;
    return {
      activityTag: isInternal ? 'Internal call' : tag,
      isInternal,
      routingAction: routingForTag(tag, isInternal),
      confidence: conf,
      needsLlmReview: false,
      reason: String(parsed.reason || 'Classified by LLM fallback').slice(0, 200),
      classifiedBy: 'llm',
    };
  } catch {
    return null;
  }
}

/**
 * Stage 1 + Stage 2: Runs deterministic classification first; if confidence < threshold
 * (or flagged `needsLlmReview`), escalates to the structured LLM classifier via createMessage.
 */
export async function classifyActivityWithFallback(
  obs,
  {
    workspaceId = null,
    internalDomains = new Set(),
    memberEmails = new Set(),
    threshold = CLASSIFIER_CONFIDENCE_THRESHOLD,
    llmClassify = classifyWithLlm,
  } = {},
) {
  const ruleResult = classifyActivity(obs, { internalDomains, memberEmails });
  if (ruleResult.confidence >= threshold && !ruleResult.needsLlmReview) {
    return { ...ruleResult, classifiedBy: 'rules' };
  }
  const llmResult = await llmClassify(obs, ruleResult, { workspaceId, internalDomains, memberEmails }).catch(() => null);
  if (llmResult) return llmResult;
  return { ...ruleResult, classifiedBy: 'rules' };
}

/**
 * Persist classification for an observation. Checks errors explicitly.
 */
export async function saveActivityClassification(supabase, workspaceId, observationId, result, classifiedBy = 'rules') {
  if (!supabase || !workspaceId || !observationId) return null;
  const { data, error } = await supabase
    .from('activity_classifications')
    .upsert(
      {
        workspace_id: workspaceId,
        observation_id: observationId,
        activity_tag: result.activityTag,
        is_internal: !!result.isInternal,
        confidence: result.confidence ?? 0.9,
        classified_by: result.classifiedBy || classifiedBy,
        routing_action: result.routingAction ?? (result.isInternal ? 'internal_notes_only' : 'voice_and_crm'),
        metadata: { reason: result.reason ?? null },
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,observation_id' },
    )
    .select()
    .maybeSingle();
  if (error) {
    console.warn('[activityClassifier] upsert failed:', error.message);
    return null;
  }
  return data;
}
