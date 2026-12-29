// Voice of Customer extraction & clustering worker + activity hook.
//
// Pipeline for every ingested activity:
//   1. Respect existing human classification (`classified_by = 'human'`) if present; otherwise classify at entry.
//   2. If Internal call -> persist classification (`routing_action = 'internal_notes_only'`) and STOP.
//      Internal team meetings NEVER pollute Customer Voice themes or Sum of ARR.
//   3. If External -> extract structured customer quote, topic title, category, sentiment, and severity
//      (uses Claude Haiku 4.5 when ANTHROPIC_API_KEY is available, with deterministic fallback),
//      match to the best existing Voice Theme (or create a new theme), and recompute SQL ARR + counts.

import { labelEntities } from '@useroothq/core';
import { createMessage, messageText } from './llm.mjs';
import {
  classifyActivity,
  classifyActivityWithFallback,
  loadInternalContext,
  normalizeObservation,
  saveActivityClassification,
} from './activityClassifier.mjs';
import { BRAIN_ONLY_CATEGORIES } from './voiceProjection.mjs';

const KEYWORD_BUCKETS = [
  {
    slug: 'sso-security-compliance',
    title: 'SAML SSO & self-host security packet requested in enterprise deals',
    category: 'feature_request',
    brainFile: 'VALUE-PROP.md',
    re: /\b(sso|saml|scim|soc ?2|infosec|security review|self[- ]host|gdpr|compliance|ciso|docker|permissions)\b/i,
  },
  {
    slug: 'crm-forecast-drift',
    title: 'CRM close dates & forecast categories contradicting buyer calls',
    category: 'churn_risk',
    brainFile: 'STAGES.md',
    re: /\b(budget freeze|push(ed)? (out|back)|next quarter|q[1-4] budget|finance sign[- ]off|close date|commit|timeline|delay)\b/i,
  },
  {
    slug: 'usage-consumption-metrics',
    title: 'Add product usage & consumption signals into metric definitions',
    category: 'feature_request',
    brainFile: 'METRICS.md',
    re: /\b(usage|consumption|nrr|net dollar retention|snowflake|warehouse|sql|metric|api limit|seat)\b/i,
  },
  {
    slug: 'agent-governance-trust',
    title: 'Provenance & approval gates winning deals over black-box AI CRMs',
    category: 'win_driver',
    brainFile: 'HOW-WE-SELL.md',
    re: /\b(mcp|claude|agent|approval|diff|provenance|audit|trust|repo|github|human in the loop)\b/i,
  },
];

async function extractWithHaiku(text, title, sourceLabel, { isInternal = false, workspaceId = null } = {}) {
  if (!workspaceId || !text || text.length < 40) return null;
  try {
    const allowedCats = isInternal
      ? '"internal_insight"'
      : '"feedback"|"feature_request"|"bug"|"churn_risk"|"win_driver"|"market_insight"|"objection"|"competitor"';
    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'voice-extraction',
      tier: 'ingestion',
      max_tokens: 320,
      accept: (t) => t.includes('{'),
      messages: [
        {
          role: 'user',
          content:
            `Extract the most actionable ${isInternal ? 'Internal Insight (decision, commitment, or strategy takeaway)' : 'Voice-of-Customer signal'} from this ${sourceLabel}. ` +
            `Return ONLY valid JSON with keys: ` +
            `{"relevant":boolean,"title":string(<=60 chars),"quote":string(verbatim <=220 chars),"category":${allowedCats},"sentiment":"positive"|"neutral"|"negative","severity":"SEV-1"|"SEV-2"|"High"|"Medium"|null,"tags":string[]}.\n` +
            `If this is just scheduling/small-talk with no real signal or decision, return {"relevant":false}.\n\n` +
            `Title: ${title}\nContent:\n${text.slice(0, 3500)}`,
        },
      ],
    });
    const raw = messageText(msg) ?? '';
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    if (!parsed?.relevant || !parsed?.quote) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractDeterministic(text, title) {
  const combined = `${title} ${text}`.trim();
  if (combined.length < 25) return null;
  const bucket = KEYWORD_BUCKETS.find((b) => b.re.test(combined));
  if (!bucket) return null;
  const snippet = text.trim().slice(0, 220) || title.slice(0, 220);
  const sentiment =
    bucket.category === 'win_driver'
      ? 'positive'
      : bucket.category === 'objection' || bucket.category === 'churn_risk' || bucket.category === 'bug'
        ? 'negative'
        : 'neutral';
  return {
    relevant: true,
    title: title ? title.slice(0, 64) : bucket.title.slice(0, 64),
    quote: snippet,
    category: bucket.category,
    sentiment,
    severity: sentiment === 'negative' ? 'High' : null,
    tags: [bucket.slug.split('-')[0]],
    suggestedBucket: bucket,
  };
}

/**
 * Hydrate company name and ARR from workspace-scoped claims (entities has no name/properties columns).
 */
async function hydrateEntityContext(supabase, workspaceId, entityId) {
  if (!supabase || !workspaceId || !entityId) return { name: null, arr: 0, industry: null, companySize: null };
  try {
    const [labels, { data: claimRows }] = await Promise.all([
      labelEntities(supabase, workspaceId, [entityId]),
      supabase
        .from('claims')
        .select('property, value')
        .eq('workspace_id', workspaceId)
        .eq('entity_id', entityId)
        .is('invalid_at', null)
        .in('property', ['arr', 'annual_revenue', 'deal_value', 'industry', 'company_size', 'employee_count'])
        .limit(20),
    ]);
    const label = labels.get(entityId);
    const props = new Map();
    for (const c of claimRows ?? []) {
      const val = typeof c.value === 'object' && c.value !== null ? c.value.value ?? c.value : c.value;
      if (val != null) props.set(c.property, val);
    }
    const rawArr = props.get('arr') ?? props.get('annual_revenue') ?? props.get('deal_value') ?? 0;
    const arr = Number(String(rawArr).replace(/[^0-9.-]/g, '')) || 0;
    return {
      name: (typeof label === 'string' ? label : label?.name) ?? null,
      arr,
      industry: props.get('industry') ? String(props.get('industry')) : null,
      companySize: props.get('company_size') || props.get('employee_count')
        ? String(props.get('company_size') || props.get('employee_count'))
        : null,
    };
  } catch {
    return { name: null, arr: 0, industry: null, companySize: null };
  }
}

/**
 * Recompute SQL truth (evidence_count + sum_arr) on a voice_themes row.
 * Internal Insight themes count `is_internal = true` rows with `sum_arr = 0`.
 */
export async function recomputeThemeTotals(supabase, workspaceId, themeId) {
  if (!supabase || !workspaceId || !themeId) return;
  const { data: themeRow } = await supabase
    .from('voice_themes')
    .select('category')
    .eq('workspace_id', workspaceId)
    .eq('id', themeId)
    .maybeSingle();
  const isInternalTheme = themeRow?.category === 'internal_insight';

  let q = supabase
    .from('voice_evidence')
    .select('company_name, arr')
    .eq('workspace_id', workspaceId)
    .eq('theme_id', themeId);
  q = isInternalTheme ? q.eq('is_internal', true) : q.eq('is_internal', false);

  const { data: rows, error } = await q;
  if (error) {
    console.warn('[voiceWorker] recomputeThemeTotals read failed:', error.message);
    return;
  }

  const list = rows ?? [];
  let sumArr = 0;
  if (!isInternalTheme) {
    const byCompany = new Map();
    for (const r of list) {
      const key = (r.company_name || '').toLowerCase() || Math.random().toString();
      const prev = byCompany.get(key) ?? 0;
      byCompany.set(key, Math.max(prev, Number(r.arr || 0)));
    }
    sumArr = [...byCompany.values()].reduce((a, b) => a + b, 0);
  }

  const { error: uErr } = await supabase
    .from('voice_themes')
    .update({
      evidence_count: list.length,
      sum_arr: sumArr,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .eq('id', themeId);
  if (uErr) console.warn('[voiceWorker] recomputeThemeTotals update failed:', uErr.message);
}

/**
 * Process a single observation through classification -> (Internal? stop) -> Voice extraction.
 */
export async function processActivityForVoice(supabase, workspaceId, obs) {
  if (!supabase || !workspaceId || !obs?.id) return { skipped: true };

  // Respect existing human classification — never overwrite a manual tag!
  const { data: existingCls } = await supabase
    .from('activity_classifications')
    .select('activity_tag, is_internal, routing_action, confidence, classified_by')
    .eq('workspace_id', workspaceId)
    .eq('observation_id', obs.id)
    .maybeSingle();

  let cls;
  if (existingCls?.classified_by === 'human') {
    cls = {
      activityTag: existingCls.activity_tag,
      isInternal: !!existingCls.is_internal,
      routingAction: existingCls.routing_action,
      confidence: existingCls.confidence,
    };
  } else {
    const internalCtx = await loadInternalContext(supabase, workspaceId);
    cls = await classifyActivityWithFallback(obs, { workspaceId, ...internalCtx });
    await saveActivityClassification(supabase, workspaceId, obs.id, cls, cls.classifiedBy || 'rules');
  }

  const { title, body: text, rawData: meta, source } = normalizeObservation(obs);
  if (text.length < 30 && title.length < 20) {
    return { classified: cls, routedToVoice: false, reason: 'no_extractable_text' };
  }

  // Internal calls route strictly into Internal Insights (is_internal=true, ARR=0) — never polluting external ARR or CRM.
  // Do NOT fall back to hardcoded demo KEYWORD_BUCKETS when the model is unavailable.
  const extracted = cls.isInternal
    ? (await extractWithHaiku(text, title, cls.activityTag, { isInternal: true, workspaceId }))
    : (await extractWithHaiku(text, title, cls.activityTag, { workspaceId }));

  if (!extracted) {
    return { classified: cls, routedToVoice: false, reason: 'not_voice_relevant' };
  }

  // Objections and Competitors route directly to Brain playbooks, not Voice Themes.
  if (BRAIN_ONLY_CATEGORIES.has(String(extracted.category ?? '').toLowerCase())) {
    return { classified: cls, routedToVoice: false, routedToBrain: true, reason: 'routed_to_brain_playbook' };
  }

  const matchedBucket = cls.isInternal
    ? {
        slug: 'theme-internal-insights',
        title: 'Internal decisions & strategy syncs',
        category: 'internal_insight',
        brainFile: 'HOW-WE-SELL.md',
      }
    : extracted.suggestedBucket ||
      KEYWORD_BUCKETS.find((b) => b.category === extracted.category || b.re.test(`${extracted.title} ${extracted.quote}`)) || {
        slug: `theme-${extracted.category}`,
        title: extracted.title,
        category: extracted.category,
        brainFile: 'MARKET.md',
      };

  let themeId = null;
  const { data: existingTheme, error: themeLookupErr } = await supabase
    .from('voice_themes')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('slug', matchedBucket.slug)
    .maybeSingle();

  if (themeLookupErr) {
    console.warn('[voiceWorker] theme lookup failed:', themeLookupErr.message);
    return { classified: cls, routedToVoice: false, reason: 'theme_lookup_failed' };
  }

  if (existingTheme?.id) {
    themeId = existingTheme.id;
  } else {
    const { data: created, error: createErr } = await supabase
      .from('voice_themes')
      .insert({
        workspace_id: workspaceId,
        slug: matchedBucket.slug,
        title: matchedBucket.title,
        category: extracted.category,
        brain_file: matchedBucket.brainFile,
        summary: extracted.quote,
        category_tags: [extracted.category.replace('_', ' ')],
        topic_tags: extracted.tags ?? [],
      })
      .select('id')
      .maybeSingle();
    if (createErr) {
      console.warn('[voiceWorker] theme insert failed:', createErr.message);
      return { classified: cls, routedToVoice: false, reason: 'theme_insert_failed' };
    }
    themeId = created?.id ?? null;
  }

  const entityCtx = cls.isInternal
    ? { name: 'Root Internal', arr: 0, industry: 'Internal', companySize: '2–10' }
    : await hydrateEntityContext(supabase, workspaceId, obs.companyId || obs.entity_id);
  const companyName = cls.isInternal ? 'Root Internal' : (entityCtx.name || meta.company_name || 'Customer Account');
  const arr = cls.isInternal ? 0 : (entityCtx.arr || Number(meta.arr || 0));

  const sourceKey = /gmail|mail|outlook/.test(source)
    ? 'gmail'
    : /slack/.test(source)
      ? 'slack'
      : /hubspot|salesforce/.test(source)
        ? 'hubspot'
        : /support|zendesk|intercom/.test(source)
          ? 'support'
          : 'gong';

  const { error: evErr } = await supabase.from('voice_evidence').upsert(
    {
      workspace_id: workspaceId,
      theme_id: themeId,
      observation_id: obs.id,
      entity_id: cls.isInternal ? null : (obs.companyId || obs.entity_id || null),
      contact_entity_id: obs.contactId || null,
      activity_tag: cls.activityTag,
      is_internal: !!cls.isInternal,
      title: extracted.title,
      quote: extracted.quote,
      source: sourceKey,
      source_label: cls.activityTag,
      sentiment: extracted.sentiment || 'neutral',
      severity: extracted.severity ?? null,
      category_tag: extracted.category.replace('_', ' '),
      client_tags: [companyName, ...(extracted.tags ?? [])].slice(0, 4),
      contact_name: meta.contact_name || meta.sender_name || (cls.isInternal ? 'Team' : 'Buyer'),
      contact_email: meta.contact_email || meta.sender_email || '',
      contact_role: meta.contact_role || (cls.isInternal ? 'Team' : 'Stakeholder'),
      company_name: companyName,
      industry: entityCtx.industry || meta.industry || 'B2B SaaS',
      company_size: entityCtx.companySize || meta.company_size || '51–200',
      arr,
      mrr: Math.round(arr / 12),
      stage: cls.isInternal ? 'Decision' : (meta.stage || 'Active'),
      plan: cls.isInternal ? 'Internal' : (meta.plan || 'Enterprise'),
      region: meta.region || 'North America',
      occurred_at: obs.observed_at || obs.occurredAt || obs.created_at || new Date().toISOString(),
    },
    { onConflict: 'workspace_id,observation_id' },
  );

  if (evErr) {
    console.warn('[voiceWorker] voice_evidence upsert failed:', evErr.message);
    return { classified: cls, routedToVoice: false, reason: 'evidence_upsert_failed' };
  }

  if (themeId) await recomputeThemeTotals(supabase, workspaceId, themeId);
  return { classified: cls, routedToVoice: true, themeId };
}

/**
 * Activity hook registered FIRST on @useroothq/core's registerActivityHook seam.
 * Runs fast deterministic Internal-vs-External classification before CRM hooks & notifyCrmPush:
 *   - If Internal call -> sets ctx.isInternal = true so pipelineStageHook, crmAgentHook, and notifyCrmPush are skipped!
 *   - If External -> lets CRM hooks continue and runs Voice extraction asynchronously.
 */
export async function voiceActivityHook(ctx) {
  const supabase = ctx?.supabase;
  const workspaceId = ctx?.workspaceId;
  const observationId = ctx?.observationId;
  if (!supabase || !workspaceId || !observationId) return;

  const obs = {
    id: observationId,
    entity_id: ctx.entityId ?? null,
    companyId: ctx.companyId ?? null,
    contactId: ctx.contactId ?? null,
    property: ctx.type ? `interaction.${ctx.type}` : 'interaction.meeting_held',
    type: ctx.type ?? null,
    source: ctx.source ?? 'root',
    summary: ctx.summary ?? null,
    description: ctx.description ?? null,
    rawData: ctx.rawData ?? null,
    occurredAt: ctx.occurredAt ?? null,
  };

  try {
    const internalCtx = await loadInternalContext(supabase, workspaceId);
    const cls = classifyActivity(obs, internalCtx);
    if (cls.isInternal) {
      ctx.isInternal = true;
      await saveActivityClassification(supabase, workspaceId, observationId, cls, 'rules');
      return;
    }
  } catch (err) {
    console.warn('[voiceActivityHook] pre-classify failed:', err?.message || err);
  }

  void processActivityForVoice(supabase, workspaceId, obs).catch((err) => {
    console.warn('[voiceActivityHook] failed:', err?.message || err);
  });
}
