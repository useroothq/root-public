// Studio — one-shot AI drafting: the follow-up email behind the Inbox's Draft button.
// The campaign brief, LinkedIn draft, note and task endpoints left with the Studio and Focus
// pages (GET-1305).
//
// POST /api/studio/draft  { workspaceId, entityId, title }
//   Draft a follow-up email for a person you owe one, grounded in their account
//   record and written in the operator's voice. This is the first credit-spending
//   AI ACTION outside the Threads agent: it goes through the same requireUsage
//   gate and records to llm_usage as 'studio-email-draft' (already in the credit
//   registry). It then saves a pending_action so the operator edits and sends it
//   from their own Gmail via the existing /api/actions/:id/approve flow.

import { Router } from 'express';
import { mirrorDraftAsDecision, isPrivateMessageType, canReadMessage } from '@useroothq/core';
import { requestMessageViewer, viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { createMessage, messageText } from '../../lib/llm.mjs';
import { getSupabaseClient, getAccountRecord } from '@useroothq/core';
import { requireUsage } from '../../lib/meters.mjs';
import { trackLlmUsage } from '../../lib/llmUsage.mjs';
import { loadMemberProfile, buildMemberBlock } from '../../lib/agentDirectives.mjs';
import { pickRecipientEmail } from '../../lib/recipientEmail.mjs';
import { EMAIL_DRAFT_SYSTEM, parseEmailDraft, DEFAULT_SUBJECT } from '../../lib/emailDraft.mjs';



export const studioRouter = Router();

// Every Studio output is prose a person sends or reads: the model door's writing tier
// (WRITING_MODEL). Until GET-242 this was a hardcoded Sonnet call.

// Human labels for the interaction properties on the timeline.
const ACTIVITY_LABEL = {
  'interaction.email_sent': 'Email sent',
  'interaction.email_received': 'Email received',
  'interaction.email_reply': 'Reply',
  'interaction.reply': 'Reply',
  'interaction.meeting_held': 'Meeting',
  'interaction.meeting_scheduled': 'Meeting scheduled',
  'interaction.meeting_cancelled': 'Meeting cancelled',
  'interaction.linkedin_message': 'LinkedIn message',
  'interaction.linkedin_invite': 'LinkedIn invite',
  'interaction.call': 'Call',
};

/** The person's recent interactions, newest first, as clean {label, detail, date} rows.
 *  A message's detail (its subject or text) is shown only to the people who were on it (GET-244);
 *  everyone else gets the row with no detail. This list used to show every teammate's email text. */
async function recentActivity(supabase, workspaceId, entityId, viewer = null) {
  try {
    const { data } = await supabase
      .from('observations')
      .select('property, value, observed_at, owner_user_id, raw')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', entityId)
      .like('property', 'interaction.%')
      .order('observed_at', { ascending: false })
      .limit(12);
    return (data ?? []).map((o) => {
      const v = o.value;
      const hidden = viewer && isPrivateMessageType(o.property) && !canReadMessage(o, viewer);
      const detail = hidden ? null : typeof v === 'string' ? v
        : (v?.subject ?? v?.title ?? v?.text ?? v?.summary ?? null);
      const p = o.property;
      const type = /email|reply/.test(p) ? 'email'
        : /meeting/.test(p) ? 'meeting'
        : /linkedin/.test(p) ? 'linkedin'
        : /call/.test(p) ? 'call' : 'other';
      return {
        type,
        label: ACTIVITY_LABEL[p] ?? p.replace(/^interaction\./, '').replace(/_/g, ' '),
        detail: detail ? String(detail).slice(0, 140) : null,
        date: o.observed_at,
      };
    });
  } catch {
    return [];
  }
}

// The drafting brief lives in lib/emailDraft.mjs, shared with the detector automations
// (GET-685), so a follow-up written here reads like every other one.
const SYSTEM = EMAIL_DRAFT_SYSTEM;

studioRouter.post('/draft', async (req, res) => {
  try {
    const { workspaceId, entityId, title, recId } = req.body || {};
    if (!workspaceId || !entityId) return res.status(400).json({ error: 'workspaceId_and_entityId_required' });

    const supabase = getSupabaseClient();

    // Reuse a draft already waiting for this person — reopening a task should show
    // the SAME draft, not spend another credit generating a new one. Only undecided
    // (pending) email drafts qualify; a sent/discarded one won't be picked up.
    const { data: existing } = await supabase
      .from('pending_actions').select('*')
      .eq('workspace_id', workspaceId).eq('entity_id', entityId)
      .eq('kind', 'email').eq('status', 'pending')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (existing) {
      const recent = await recentActivity(supabase, workspaceId, entityId, await requestMessageViewer(supabase, req, workspaceId));
      return res.json({ action: existing, recent, reused: true });
    }

    // Credits — the same hard gate every AI action uses (only when we actually draft).
    const gate = await requireUsage(supabase, workspaceId);
    if (!gate.ok) return res.status(gate.status).json(gate.body);

    // The draft is written for the person asking: only what they may read goes in (GET-253).
    const acc = await getAccountRecord(supabase, workspaceId, entityId, viewerReadContext(req, workspaceId));
    if (!acc) return res.status(404).json({ error: 'entity_not_found' });
    const claims = acc.claims ?? {};
    const val = (k) => claims[k]?.value ?? null;
    const recipient =
      val('name')
      ?? ([val('first_name'), val('last_name')].filter(Boolean).join(' ') || 'there');

    // Recipient address — an active email, the one they last wrote from when known (GET-255). No
    // address, no draft; tell the caller so they can add one instead of a dead composer.
    const toEmail = await pickRecipientEmail(supabase, workspaceId, entityId);
    if (!toEmail) return res.status(200).json({ error: 'no_email', recipient });

    // Grounding — the account's derived intel + durable memory, trimmed.
    const context = JSON.stringify({
      recipient,
      job_title: val('job_title'),
      company: val('company'),
      claims: Object.fromEntries(Object.entries(claims).slice(0, 40).map(([k, c]) => [k, c?.value ?? c])),
      facts: (acc.facts ?? []).slice(0, 15),
      documents: (acc.documents ?? []).slice(0, 4),
    }).slice(0, 8000);

    // The operator's own agent directives — their role, the rules they set ("never
    // pitch on the first touch"), and their instructions all apply here too, not just
    // in chat. Skip the answer-format prefs (an email is not a brief).
    const profile = await loadMemberProfile(supabase, workspaceId, req.internalUserId);
    const memberBlock = buildMemberBlock(profile, { includePrefs: false });
    const draftSystem = memberBlock ? `${SYSTEM}\n\n${memberBlock}` : SYSTEM;

    const resp = await createMessage({
      meter: false, workspaceId,
      feature: 'studio-email-draft',
      tier: 'writing',
      max_tokens: 1000,
      system: draftSystem,
      messages: [{
        role: 'user',
        content: `Recipient: ${recipient}\nWhat you owe them (write the email that does exactly this): ${title || 'a timely, specific follow-up'}\n\nAccount record:\n${context}`,
      }],
    });

    // Meter it — this is what spends the credit (studio-email-draft is billed).
    trackLlmUsage(supabase, {
      workspaceId, userId: req.internalUserId ?? null,
      feature: 'studio-email-draft', model: resp.model, usage: resp.usage,
    });

    // Parse "Subject <line>\n\n<body>" (colon-free per the rules above).
    const { subject, body } = parseEmailDraft(messageText(resp));

    const { data, error } = await supabase.from('pending_actions').insert({
      workspace_id: workspaceId,
      user_id: req.internalUserId ?? null,
      kind: 'email',
      entity_id: entityId,
      recipient,
      recipient_email: toEmail,
      subject: subject || DEFAULT_SUBJECT,
      body,
      rationale: null,
      rec_id: recId ?? null,
    }).select('*').single();
    if (error) return res.status(500).json({ error: 'could_not_save_draft', detail: error.message });
    await mirrorDraftAsDecision(supabase, workspaceId, data, { actionType: 'email_send', category: 'outreach' });

    // Recent activity on this person — so the detail view shows what's going on
    // without a second round trip. Interactions only; state/enrichment writes are
    // not "activity" a human wants to read.
    const recent = await recentActivity(supabase, workspaceId, entityId, await requestMessageViewer(supabase, req, workspaceId));

    return res.json({ action: data, recent });
  } catch (err) {
    console.error('[POST /api/studio/draft]', err);
    return res.status(500).json({ error: 'internal_error', detail: err?.message });
  }
});
