// The built-in drafters' email voice (GET-902), read for the drafters. RevBoxes are retired
// (GET-1763), but a workspace whose box held a built-in may have edited its "Email voice" file
// (an instructions file in the context library, tagged to that box). The drafters keep following it,
// so this reads it from the RevBox tables, which stay. A workspace without one drafts as it always did.
import { missingLibrary } from '../context/library.mjs';

const EMAIL_VOICE_TITLE = 'Email voice';
/** The built-ins that draft emails: the follow-up and the four detectors. */
const EMAIL_DRAFTING_BUILTINS = ['sales_follow_up', 'stale_deal', 'deal_signals', 'deal_risk', 'expansion'];

/** Is this context row an email voice? An instructions file titled "Email voice" (any case). Pure. */
const isEmailVoiceFile = (f) => !!f && (f.kind ?? 'instructions') === 'instructions' && String(f.title ?? '').trim().toLowerCase() === EMAIL_VOICE_TITLE.toLowerCase();
/** The email-drafting built-ins a box holds. Pure. */
const emailDraftingBuiltins = (box) => (Array.isArray(box?.builtin_jobs) ? box.builtin_jobs : []).filter(k => EMAIL_DRAFTING_BUILTINS.includes(k));

async function rows(q) { const { data, error } = await q; if (error) throw error; return data ?? []; }
const oldest = (a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.id).localeCompare(String(b.id));

/**
 * Each email-drafting built-in's voice, for the drafters (GET-902): Map(key -> { text, file_id,
 * box_id }) from the box that holds the built-in and its "Email voice" file. A built-in in no box,
 * or a box without the file (or the library or built-in columns not migrated), has no entry: the
 * drafter then writes as it always did. A linked document's voice is its current text. Three reads,
 * once per drafting pass, never per draft.
 */
export async function builtinEmailVoices(sb, ws) {
  const out = new Map();
  let boxes;
  try { boxes = await rows(sb.from('revboxes').select('id, builtin_jobs').eq('workspace_id', ws)); }
  catch (e) { if (['42703', 'PGRST204'].includes(e?.code) || /builtin_jobs/.test(e?.message ?? '')) return out; throw e; }
  const holding = boxes.filter(b => emailDraftingBuiltins(b).length);
  if (!holding.length) return out;
  let links, files;
  try {
    links = await rows(sb.from('revbox_context_links').select('revbox_id, context_file_id, created_at').eq('workspace_id', ws).in('revbox_id', holding.map(b => b.id)));
    const ids = [...new Set(links.map(l => l.context_file_id))];
    files = ids.length ? await rows(sb.from('workspace_context_files').select('id, title, kind, body, document_id, created_at').eq('workspace_id', ws).in('id', ids)) : [];
  } catch (e) { if (missingLibrary(e)) return out; throw e; }
  const voices = new Map(files.filter(isEmailVoiceFile).map(f => [f.id, f]));
  const docIds = [...voices.values()].map(f => f.document_id).filter(Boolean);
  const docs = docIds.length ? new Map((await rows(sb.from('documents').select('id, body_md, status').eq('workspace_id', ws).in('id', docIds))).filter(d => d.status !== 'deleted').map(d => [d.id, d.body_md ?? ''])) : new Map();
  for (const b of holding) {
    const f = links.filter(l => l.revbox_id === b.id && voices.has(l.context_file_id)).map(l => voices.get(l.context_file_id)).sort(oldest)[0];
    if (!f) continue;
    const text = String(f.document_id ? docs.get(f.document_id) ?? '' : f.body ?? '').trim();
    if (!text) continue;
    for (const key of emailDraftingBuiltins(b)) if (!out.has(key)) out.set(key, { text, file_id: f.id, box_id: b.id });
  }
  return out;
}
