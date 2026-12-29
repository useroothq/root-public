// /v2/ingest — Push normalized external activities (meetings, emails, Buzz/WhatsApp/Slack excerpts,
// docs) into Root's immutable observation spine and extraction pipeline with full provenance.
//
//   POST /v2/ingest/activity
//     Body: {
//       channel: "meeting" | "call" | "email" | "buzz" | "whatsapp" | "slack" | "doc" | "note",
//       text: string,                    // required normalized transcript, email body, excerpt, or doc
//       source_ref: string,              // required (or external_id) for citation & dedup
//       external_id?: string,            // optional dedup key (defaults to source_ref)
//       source?: string,                 // originating tool name, e.g. "edda" (defaults to channel)
//       occurred_at?: string,            // ISO timestamp (defaults to now)
//       title?: string,
//       summary?: string,
//       speaker?: string | { name?, email?, role?, linkedin_url? },
//       focus?: string,                  // explicit entity id, email, domain, or LinkedIn URL
//       company?: string,                // company name or domain hint
//       participants?: Array<string | { name?, email?, role? }>,
//       project_id?: string,
//       is_internal?: boolean,
//       metadata?: object,
//       run_extraction?: boolean,        // default true
//     }

import { Router } from 'express';
import {
  companyDomainFromEmail,
  companyNameFromDomain,
  deriveSourceRef,
  detectIdentifier,
  getOrCreateEntity,
  getSupabaseClient,
  isFreeEmailDomain,
  recordObservation,
  saveNote,
  assertClaims,
} from '@useroothq/core';
import { inBook, requestBook } from '../../lib/visibility.mjs';
import { saveActivityClassification } from '../../lib/activityClassifier.mjs';
import { processActivityForVoice } from '../../lib/voiceWorker.mjs';

const CHANNEL_TO_INTERACTION = {
  meeting: { type: 'meeting_held', docType: 'meeting_notes', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer call' },
  call: { type: 'meeting_held', docType: 'meeting_notes', defaultInternalTag: 'Internal call', defaultExternalTag: 'Sales call' },
  email: { type: 'email_received', docType: 'email', defaultInternalTag: 'Internal email', defaultExternalTag: 'Customer email' },
  buzz: { type: 'message_received', docType: 'message', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  whatsapp: { type: 'message_received', docType: 'message', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  slack: { type: 'message_received', docType: 'message', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  message: { type: 'message_received', docType: 'message', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  doc: { type: 'document_shared', docType: 'document', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  document: { type: 'document_shared', docType: 'document', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
  note: { type: 'document_shared', docType: 'document', defaultInternalTag: 'Internal call', defaultExternalTag: 'Customer email' },
};

const LONG_DOC_CHANNELS = new Set(['meeting', 'call', 'doc', 'document']);
const MAX_TEXT_LEN = 200_000;

const str = (v, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function normalizeSpeaker(raw) {
  if (!raw) return { name: null, email: null, role: null, linkedin_url: null };
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.includes('@') && !s.includes(' ')) return { name: null, email: s.toLowerCase(), role: null, linkedin_url: null };
    return { name: s.slice(0, 160) || null, email: null, role: null, linkedin_url: null };
  }
  if (typeof raw === 'object') {
    return {
      name: str(raw.name, 160),
      email: str(raw.email, 254)?.toLowerCase() ?? null,
      role: str(raw.role, 120),
      linkedin_url: str(raw.linkedin_url, 300),
    };
  }
  return { name: null, email: null, role: null, linkedin_url: null };
}

function normalizeParticipants(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list.slice(0, 50)) {
    if (typeof p === 'string' && p.trim()) {
      const s = p.trim();
      out.push(s.includes('@') ? { email: s.toLowerCase() } : { name: s.slice(0, 160) });
    } else if (p && typeof p === 'object') {
      const email = str(p.email, 254)?.toLowerCase() ?? null;
      const name = str(p.name, 160);
      const role = str(p.role, 120);
      if (email || name) out.push({ ...(name ? { name } : {}), ...(email ? { email } : {}), ...(role ? { role } : {}) });
    }
  }
  return out;
}

export function createIngestV2Router({
  getClient = getSupabaseClient,
  getBook = requestBook,
  getEntity = getOrCreateEntity,
  appendObservation = recordObservation,
  storeDocument = saveNote,
  assertEntityClaims = assertClaims,
  saveClassification = saveActivityClassification,
  runVoiceExtraction = processActivityForVoice,
} = {}) {
  const router = Router();

  router.post('/activity', async (req, res) => {
    if (req.keyCapability === 'read_only') {
      return res.status(403).json({ error: 'read_only_key' });
    }
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });

    const body = req.body ?? {};
    const channel = String(body.channel || '').trim().toLowerCase();
    const channelInfo = CHANNEL_TO_INTERACTION[channel];
    if (!channelInfo) {
      return res.status(400).json({ error: 'invalid_channel', supported: Object.keys(CHANNEL_TO_INTERACTION) });
    }

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return res.status(400).json({ error: 'text_required' });
    }
    if (text.length > MAX_TEXT_LEN) {
      return res.status(400).json({ error: 'text_too_large', max_chars: MAX_TEXT_LEN });
    }

    const source = (str(body.source, 64) || channel).toLowerCase().replace(/[^a-z0-9._-]+/g, '_');
    const explicitSourceRef = str(body.source_ref, 500);
    const externalId = str(body.external_id, 300) || explicitSourceRef;
    if (!externalId) {
      return res.status(400).json({
        error: 'source_ref_or_external_id_required',
        detail: 'Provide source_ref or external_id so every ingested activity is citable and deduplicated.',
      });
    }
    const sourceRef = explicitSourceRef || deriveSourceRef(source, externalId);

    let occurredAt = new Date().toISOString();
    if (body.occurred_at != null && body.occurred_at !== '') {
      const parsed = new Date(String(body.occurred_at));
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: 'invalid_occurred_at', detail: 'occurred_at must be an ISO-8601 timestamp.' });
      }
      occurredAt = parsed.toISOString();
    }

    const title = str(body.title, 240);
    const summary = str(body.summary, 2000);
    const projectId = str(body.project_id, 160);
    const companyHint = str(body.company, 200);
    const speaker = normalizeSpeaker(body.speaker);
    const participants = normalizeParticipants(body.participants);
    const isInternalOverride = typeof body.is_internal === 'boolean' ? body.is_internal : null;
    const extraMeta = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? body.metadata : {};
    const runExtraction = body.run_extraction !== false;

    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);

      // Resolve target entity from explicit focus -> speaker -> company domain -> participant email -> workspace anchor
      let entityId = null;
      let companyId = null;
      let contactId = null;

      const focusStr = str(body.focus, 300);
      if (focusStr) {
        const ident = detectIdentifier(focusStr);
        if (!ident) {
          return res.status(400).json({
            error: 'invalid_focus',
            detail: 'focus must be an entity id, email, LinkedIn URL, or domain — not a bare name.',
          });
        }
        if (ident.kind === 'entity_id') {
          if (!inBook(book, ident.value)) {
            return res.status(404).json({ error: 'entity_not_found' });
          }
          const { data: ent } = await supabase
            .from('entities')
            .select('id, type')
            .eq('workspace_id', workspaceId)
            .eq('id', ident.value)
            .maybeSingle();
          if (!ent) return res.status(404).json({ error: 'entity_not_found' });
          entityId = ent.id;
          if (ent.type === 'company') companyId = ent.id;
          if (ent.type === 'person') contactId = ent.id;
        } else if (ident.kind === 'domain') {
          entityId = await getEntity(supabase, workspaceId, 'company', [{ kind: 'domain', value: ident.value, source }]);
          companyId = entityId;
        } else {
          entityId = await getEntity(supabase, workspaceId, 'person', [{ kind: ident.kind, value: ident.value, source }]);
          contactId = entityId;
        }
      } else if (speaker.email || speaker.linkedin_url) {
        const idents = [];
        if (speaker.email) idents.push({ kind: 'email', value: speaker.email, source });
        if (speaker.linkedin_url) idents.push({ kind: 'linkedin_url', value: speaker.linkedin_url, source });
        entityId = await getEntity(supabase, workspaceId, 'person', idents);
        contactId = entityId;
      } else if (companyHint && detectIdentifier(companyHint)?.kind === 'domain') {
        const dom = detectIdentifier(companyHint).value;
        entityId = await getEntity(supabase, workspaceId, 'company', [{ kind: 'domain', value: dom, source }]);
        companyId = entityId;
      } else {
        const firstEmail = participants.find((p) => p.email)?.email;
        if (firstEmail) {
          entityId = await getEntity(supabase, workspaceId, 'person', [{ kind: 'email', value: firstEmail, source }]);
          contactId = entityId;
        } else {
          entityId = await getEntity(supabase, workspaceId, 'workspace', [{ kind: 'workspace_id', value: workspaceId, source: 'root' }]);
        }
      }

      // Best-effort company link when we resolved a person with a work email domain
      if (contactId && !companyId) {
        const emailForDomain = speaker.email || participants.find((p) => p.email)?.email || null;
        const dom = emailForDomain ? companyDomainFromEmail(emailForDomain) : null;
        if (dom && !isFreeEmailDomain(dom)) {
          try {
            companyId = await getEntity(supabase, workspaceId, 'company', [{ kind: 'domain', value: dom, source }]);
            if (companyId) {
              await supabase.from('relationships').upsert(
                [{
                  workspace_id: workspaceId,
                  from_entity_id: contactId,
                  to_entity_id: companyId,
                  type: 'works_at',
                  valid_from: occurredAt,
                }],
                { onConflict: 'workspace_id,from_entity_id,to_entity_id,type', ignoreDuplicates: true },
              );
              const name = companyHint || companyNameFromDomain(dom);
              if (name) {
                const { data: cur } = await supabase.from('companies').select('name').eq('id', companyId).maybeSingle();
                if (!cur?.name) {
                  await assertEntityClaims(supabase, workspaceId, companyId, { values: { name }, source });
                }
              }
            }
          } catch { /* best-effort company link */ }
        }
      }

      const property = `interaction.${channelInfo.type}`;
      const ownerUserId = req.memberUserId && !req.noContent ? req.memberUserId : null;
      const raw = {
        ...extraMeta,
        channel,
        source,
        source_ref: sourceRef,
        external_id: externalId,
        occurred_at: occurredAt,
        ...(title ? { title } : {}),
        ...(summary ? { summary } : {}),
        text,
        ...(projectId ? { project_id: projectId } : {}),
        ...(companyHint ? { company_name: companyHint } : {}),
        ...(speaker.name ? { contact_name: speaker.name, speaker: speaker.name } : {}),
        ...(speaker.email ? { contact_email: speaker.email } : {}),
        ...(speaker.role ? { contact_role: speaker.role } : {}),
        ...(participants.length ? { participants } : {}),
        ...(isInternalOverride !== null ? { is_internal: isInternalOverride } : {}),
      };

      const obs = await appendObservation(supabase, {
        workspaceId,
        entityId,
        kind: 'event',
        property,
        value: {
          title: title ?? null,
          description: text,
          summary: summary ?? null,
          channel,
          speaker: speaker.name || speaker.email || null,
          project_id: projectId ?? null,
        },
        source,
        method: 'api',
        observedAt: occurredAt,
        externalId,
        sourceRef,
        raw,
        ownerUserId,
      });

      if (!obs) {
        return res.status(200).json({
          status: 'duplicate',
          deduplicated: true,
          external_id: externalId,
          source_ref: sourceRef,
          channel,
          project_id: projectId,
        });
      }

      // Store raw document claim for long-form meetings/calls/docs so Conversations & readFiledMeetings can open full text
      let documentStored = false;
      if (LONG_DOC_CHANNELS.has(channel) && text.length >= 40) {
        try {
          await storeDocument(supabase, workspaceId, {
            entityId,
            category: 'note',
            content: text,
            source,
            metadata: {
              doc_type: channelInfo.docType,
              source_ref: sourceRef,
              external_id: externalId,
              channel,
              occurred_at: occurredAt,
              ...(title ? { title } : {}),
              ...(speaker.name || speaker.email ? { speaker: speaker.name || speaker.email } : {}),
              ...(projectId ? { project_id: projectId } : {}),
              ...(ownerUserId ? { owner_user_id: ownerUserId } : {}),
              ...(req.apiKeyId ? { api_key_id: req.apiKeyId } : {}),
            },
          });
          documentStored = true;
        } catch (err) {
          console.warn('[POST /v2/ingest/activity] document store failed:', err?.message || err);
        }
      }

      // Respect explicit caller classification override so internal items never pollute external Voice/ARR
      if (isInternalOverride !== null) {
        try {
          await saveClassification(
            supabase,
            workspaceId,
            obs.id,
            {
              activityTag: isInternalOverride ? channelInfo.defaultInternalTag : channelInfo.defaultExternalTag,
              isInternal: isInternalOverride,
              routingAction: isInternalOverride ? 'internal_notes_only' : 'voice_and_crm',
              confidence: 1.0,
            },
            'human',
          );
        } catch (err) {
          console.warn('[POST /v2/ingest/activity] classification override failed:', err?.message || err);
        }
      }

      let extraction = { status: 'skipped' };
      if (runExtraction) {
        try {
          const out = await runVoiceExtraction(supabase, workspaceId, {
            ...obs,
            companyId,
            contactId,
            raw,
          });
          extraction = {
            status: 'completed',
            activity_tag: out?.classified?.activityTag ?? null,
            is_internal: Boolean(out?.classified?.isInternal),
            routed_to_voice: Boolean(out?.routedToVoice),
            routed_to_brain: Boolean(out?.routedToBrain),
            theme_id: out?.themeId ?? null,
            reason: out?.reason ?? null,
          };
        } catch (err) {
          console.warn('[POST /v2/ingest/activity] extraction failed:', err?.message || err);
          extraction = { status: 'failed', error: 'extraction_failed' };
        }
      }

      return res.status(201).json({
        status: 'ingested',
        deduplicated: false,
        observation_id: obs.id,
        entity_id: entityId,
        company_id: companyId,
        contact_id: contactId,
        property,
        channel,
        source,
        source_ref: sourceRef,
        external_id: externalId,
        occurred_at: occurredAt,
        project_id: projectId,
        document_stored: documentStored,
        extraction,
      });
    } catch (err) {
      console.error('[POST /v2/ingest/activity]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}

export const ingestV2Router = createIngestV2Router();
