// The context library's RevBox side (GET-875; split out 2026-10-29 when the library itself went open
// source, @useroothq/core context/library.mjs). Library files are TAGGED to RevBoxes (revbox_context_links),
// so one file serves several boxes, and a box's RUN reads only the files linked to it, whatever their
// visibility. supabase/cloud/migrations/2026_10_15_context_library_links.sql copied every legacy
// revbox_context row into a file with the same id plus one link; until that table is retired, a box's
// context is its linked files plus any legacy row the copy has not adopted yet.
//
// On import this registers the boxes with the library (registerContextBoxes): who can see a 'boxes'
// file (its creator and the people who can open a box it is tagged to) and who may retag it. The whole
// library is re-exported, so Cloud code keeps importing it from here.
import { listRevboxes, loadRevbox } from './revboxes.mjs';
import { registerContextBoxes, loadContextFile, createContextFile, contextFileOut, missingLibrary } from '../../context/library.mjs';

export * from '../../context/library.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
async function rows(q) { const { data, error } = await q; if (error) throw error; return data ?? []; }
async function one(q) { const { data, error } = await q; if (error) throw error; return data; }
const now = () => new Date().toISOString();
const clean = (s, n) => typeof s === 'string' ? s.trim().slice(0, n) : '';
const MAX_BODY = 262144;

/** The viewer's boxes and access: Map(id -> 'owner'|'editor'|'viewer') plus the rows. */
async function viewerBoxes(sb, ws, uid) {
  const boxes = await listRevboxes(sb, ws, uid);
  return { boxes, access: new Map(boxes.map(b => [b.id, b.access])) };
}
async function linksOf(sb, ws, fileIds = null) {
  let q = sb.from('revbox_context_links').select('revbox_id, context_file_id, created_at').eq('workspace_id', ws);
  if (fileIds) { if (!fileIds.length) return []; q = q.in('context_file_id', fileIds); }
  return rows(q);
}

/** Tag/untag: add or remove links so the file is on exactly `wanted` among the boxes the viewer can open. */
async function retag(sb, ws, uid, fileId, current, access, wanted) {
  const want = new Set(wanted);
  for (const id of want) if (!access.has(id)) fail(404, 'RevBox not found.');
  const add = [...want].filter(id => !current.includes(id));
  const drop = current.filter(id => access.has(id) && !want.has(id));   // a box the viewer cannot see keeps its tag
  for (const id of [...add, ...drop]) if (!['owner', 'editor'].includes(access.get(id))) fail(403, 'Only an owner or editor of a RevBox can change its context.');
  for (const id of add) await rows(sb.from('revbox_context_links').upsert({ revbox_id: id, context_file_id: fileId, workspace_id: ws, created_by: uid }, { onConflict: 'revbox_id,context_file_id', ignoreDuplicates: true }));
  for (const id of drop) await unlinkContext(sb, ws, id, fileId);
  for (const id of [...add, ...drop]) await rows(sb.from('revboxes').update({ updated_at: now() }).eq('workspace_id', ws).eq('id', id));
  return [...current.filter(id => !drop.includes(id)), ...add];
}

// A deleted file's legacy box copies go with it (the links cascade).
const dropped = (sb, ws, fileId) => rows(sb.from('revbox_context').delete().eq('workspace_id', ws).eq('id', fileId));

registerContextBoxes({ viewerBoxes, linksOf, retag, dropped });

/** Remove a file from one box: the link and the legacy revbox_context row with the same id. */
export async function unlinkContext(sb, ws, boxId, fileId) {
  try { await rows(sb.from('revbox_context_links').delete().eq('workspace_id', ws).eq('revbox_id', boxId).eq('context_file_id', fileId)); }
  catch (e) { if (!missingLibrary(e)) throw e; }
  await rows(sb.from('revbox_context').delete().eq('workspace_id', ws).eq('revbox_id', boxId).eq('id', fileId));
}

/** Tag an existing library file to a box (the box's "Add from library"). Box edit rights; file visible. */
export async function linkContextFile(sb, ws, uid, boxId, fileId) {
  await loadRevbox(sb, ws, uid, boxId, true);
  const { file, links, role, access, boxes } = await loadContextFile(sb, ws, uid, fileId);
  const next = await retag(sb, ws, uid, file.id, links, access, [...new Set([...links.filter(id => access.has(id)), boxId])]);
  return contextFileOut(file, next, access, boxes, uid, role);
}

/**
 * A box's context, in the shape revbox_context rows had ({ id, title, body, document_id, created_by,
 * created_at }) plus kind and visibility: the files linked to the box, then any legacy row not yet
 * adopted (same id = same file). Before the migration, the legacy rows. No access check: callers
 * have loaded the box. Ordered by when each was added to the box.
 */
export async function revboxContextRows(sb, ws, boxId) {
  const legacy = await rows(sb.from('revbox_context').select('id, title, body, document_id, created_by, created_at').eq('workspace_id', ws).eq('revbox_id', boxId).order('created_at'));
  let links;
  try { links = await rows(sb.from('revbox_context_links').select('context_file_id, created_at').eq('workspace_id', ws).eq('revbox_id', boxId).order('created_at')); }
  catch (e) { if (missingLibrary(e)) return legacy.map(r => ({ ...r, kind: 'reference', visibility: 'boxes' })); throw e; }
  const ids = links.map(l => l.context_file_id);
  const files = ids.length ? await rows(sb.from('workspace_context_files').select('id, title, kind, body, document_id, visibility, created_by, created_at').eq('workspace_id', ws).in('id', ids)) : [];
  const byId = new Map(files.map(f => [f.id, f]));
  const out = [];
  for (const l of links) {
    const f = byId.get(l.context_file_id);
    // A file shared with operators or named people stays with them, whatever box it's tagged to.
    if (f && !['operators', 'people'].includes(f.visibility)) out.push({ id: f.id, title: f.title, body: f.body ?? '', document_id: f.document_id ?? null, kind: f.kind, visibility: f.visibility, created_by: f.created_by, created_at: l.created_at ?? f.created_at });
  }
  const seen = new Set(out.map(r => r.id));
  for (const r of legacy) if (!seen.has(r.id)) out.push({ ...r, body: r.body ?? '', kind: 'reference', visibility: 'boxes' });
  return out.map((r, i) => [r, i]).sort((a, b) => String(a[0].created_at ?? '').localeCompare(String(b[0].created_at ?? '')) || a[1] - b[1]).map(([r]) => r);
}

/**
 * Add context to a box from the box page: a new library file tagged to it ({ title, body } or
 * { document_id }), or an existing one ({ file_id }). Before the migration, a legacy row.
 */
export async function addBoxContext(sb, ws, uid, boxId, body) {
  await loadRevbox(sb, ws, uid, boxId, true);
  if (body?.file_id) return linkContextFile(sb, ws, uid, boxId, body.file_id);
  if (typeof body?.title !== 'string' || !body.title.trim() || body.title.length > 200 || typeof body.body !== 'string' || Buffer.byteLength(body.body) > MAX_BODY) fail(400, 'Upload a text reference up to 256 KB.');
  try {
    return await createContextFile(sb, ws, uid, { title: body.title, body: body.document_id ? '' : body.body, ...(body.document_id ? { document_id: body.document_id } : {}), revbox_ids: [boxId] });
  } catch (e) {
    if (!missingLibrary(e)) throw e;
    return one(sb.from('revbox_context').insert({ workspace_id: ws, revbox_id: boxId, created_by: uid, title: clean(body.title, 200), body: body.document_id ? '' : body.body, document_id: body.document_id ?? null }).select('*').single());
  }
}
