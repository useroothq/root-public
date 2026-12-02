// GET /api/claims/:id/context?workspaceId= — where a fact was said (GET-1147): its quote, who said
// it, why it came up and the lines of the call it sits on, with a few lines either side.
//
// The memory layer's mention (GET-1152, memory_mentions) is read first: it holds the line range,
// speaker and "why" the summary found, under its own visibility (personal mentions to their owner
// only). Without one, the quote is located in the call's own transcript in code (locateQuote).
// The words around it are transcript text, so they go only to the call's owner or an admin, as the
// Meetings page keeps transcripts; anyone else who may see the fact gets the quote, the speaker and
// the line range. Never more than the fact already shows to someone who can't read the call.
import { Router } from 'express';
import { getSupabaseClient, listNotes, locateQuote } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember } from '../../lib/authz.mjs';
import { entityVisibleToMember } from '../../lib/visibility.mjs';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The mention that best fits the fact's quote: the one whose quote overlaps it, else the first. Pure. */
export function bestMention(mentions = [], quote = '') {
  const q = norm(quote);
  return mentions.find(m => m.quote && q && (norm(m.quote).includes(q) || q.includes(norm(m.quote)))) ?? mentions[0] ?? null;
}

export function claimContextRouter({
  db = getSupabaseClient, auth = verifySupabaseAuth, visible = entityVisibleToMember,
  roles = { member: isWorkspaceMember, admin: isWorkspaceAdmin }, readNotes = listNotes,
} = {}) {
  const router = Router();

  router.get('/:id/context', auth, async (req, res) => {
    try {
      const supabase = db();
      const { id } = req.params;
      const workspaceId = req.query.workspaceId;
      const viewer = req.internalUserId ?? null;
      if (!UUID.test(id) || typeof workspaceId !== 'string') return res.status(400).json({ error: 'invalid params' });
      if (!viewer || !await roles.member(supabase, workspaceId, viewer)) return res.status(403).json({ error: 'not_a_member' });
      const { data: claim } = await supabase.from('claims').select('id, entity_id, value')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      // Not visible reads as not there.
      if (!claim || !await visible(supabase, workspaceId, viewer, claim.entity_id, { isAdmin: req.viewerScope === 'admin' })) {
        return res.status(404).json({ error: 'not_found' });
      }
      const meta = claim.value?.metadata ?? {};
      const quote = typeof meta.quote === 'string' && meta.quote.trim() ? meta.quote.trim() : null;
      const sourceRef = typeof meta.source_ref === 'string' ? meta.source_ref : null;
      const out = {
        quote, speaker: typeof meta.speaker === 'string' ? meta.speaker : null, speaker_uncertain: false,
        why: null, source_ref: sourceRef, line_from: null, line_to: null, around: [],
      };
      if (!sourceRef) return res.json(out);

      // 1. The memory layer's mention of this record in this source, as this viewer may see it.
      const { data: mentions, error: mErr } = await supabase.from('memory_mentions')
        .select('quote, why, speaker, speaker_uncertain, line_start, line_end, visibility, owner_user_id')
        .eq('workspace_id', workspaceId).eq('source_id', sourceRef).eq('resolved_entity_id', claim.entity_id).limit(20);
      const mention = bestMention((mErr ? [] : mentions ?? []).filter(m => m.visibility === 'shared' || m.owner_user_id === viewer), quote);
      if (mention) {
        Object.assign(out, {
          why: mention.why ?? null, speaker: mention.speaker ?? out.speaker, speaker_uncertain: !!mention.speaker_uncertain,
          line_from: mention.line_start ?? null, line_to: mention.line_end ?? null,
        });
      }

      // 2. The call's transcript: located in code, and its words only for the call's owner or an admin.
      if (!quote) return res.json(out);
      const { data: docRow } = await supabase.from('claims').select('entity_id, owner:value->metadata->>owner_user_id')
        .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
        .eq('value->metadata->>doc_type', 'meeting_notes').eq('value->metadata->>source_ref', sourceRef).limit(1).maybeSingle();
      if (!docRow) return res.json(out);
      const mayRead = docRow.owner === viewer || await roles.admin(supabase, workspaceId, viewer);
      const notes = await readNotes(supabase, workspaceId, { entityId: docRow.entity_id, limit: 200 }, viewerReadContext(req, workspaceId)).catch(() => []);
      const doc = (notes ?? []).find(n => n?.metadata?.doc_type === 'meeting_notes' && n?.metadata?.source_ref === sourceRef);
      const at = doc ? locateQuote(doc.content, quote) : null;
      if (at) {
        out.line_from ??= at.line_from;
        out.line_to ??= at.line_to;
        if (!mention) out.speaker = at.speaker ?? out.speaker;
        if (mayRead) out.around = at.around;
      }
      return res.json(out);
    } catch (err) {
      console.error('[GET /api/claims/:id/context]', err.message);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}
