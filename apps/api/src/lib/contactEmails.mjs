// A person's email addresses, edited by hand on their record (GET-1358): list them, add one, change
// one, remove one, mark the primary.
//
// Addresses are identifiers (entity_identifiers, kind 'email'): every active one resolves mail and
// calls to this person, so a person can have several. Identity resolution is the rule here too: an
// address that is already active on SOMEONE ELSE is refused with who holds it, never moved, so the
// caller can offer a merge instead of quietly splitting one person's history across two records.
//
// Removing retires the row (the only other status the CHECK allows); nothing is deleted. The primary
// is the one the record and the lists show: `is_primary` (2026_11_15_primary_email.sql). Until that
// migration is applied the column is missing, and the primary falls back to the oldest address.
import { normaliseIdentifier, upsertIdentifier } from '@useroothq/core';

const MISSING_COLUMN = '42703';
const isMissingColumn = (error) => error?.code === MISSING_COLUMN || /is_primary/.test(String(error?.message ?? ''));

/** The person's active addresses, the primary first: [{ email, primary }]. */
export async function listEmails(db, ws, entityId) {
  const base = () => db.from('entity_identifiers').select('id, value, first_seen_at')
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('kind', 'email').eq('status', 'active');
  let { data, error } = await db.from('entity_identifiers').select('id, value, first_seen_at, is_primary')
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('kind', 'email').eq('status', 'active');
  if (error && isMissingColumn(error)) ({ data, error } = await base());
  if (error) throw new Error(error.message);
  return orderEmails(data ?? []);
}

/** Pure: the primary first (flagged, else the oldest), then the rest oldest first. */
export function orderEmails(rows) {
  const sorted = [...rows].sort((a, b) => String(a.first_seen_at ?? '').localeCompare(String(b.first_seen_at ?? '')) || String(a.value).localeCompare(String(b.value)));
  const primary = sorted.find(r => r.is_primary === true) ?? sorted[0] ?? null;
  return [primary, ...sorted.filter(r => r !== primary)].filter(Boolean).map(r => ({ email: r.value, primary: r === primary }));
}

/** Who holds an address actively, other than this person: { id, name } or null. A record merged into
 *  this one is not someone else: its leftover address is ours to take. */
export async function otherHolder(db, ws, entityId, email) {
  const { data } = await db.from('entity_identifiers').select('id, entity_id')
    .eq('workspace_id', ws).eq('kind', 'email').eq('value', email).eq('status', 'active').neq('entity_id', entityId);
  for (const row of data ?? []) {
    const { data: ent } = await db.from('entities').select('id, status, merged_into').eq('id', row.entity_id).maybeSingle();
    if (ent?.status === 'merged' && ent.merged_into === entityId) continue;
    return { id: row.entity_id, row_id: row.id, name: await nameOf(db, row.entity_id) };
  }
  return null;
}

async function nameOf(db, id) {
  const { data: p } = await db.from('contacts').select('id, first_name, last_name, email').eq('id', id).maybeSingle();
  if (p) return [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || null;
  const { data: c } = await db.from('companies').select('id, name').eq('id', id).maybeSingle();
  return c?.name ?? null;
}

/** Make `email` this person's only flagged primary. Quietly does nothing before the migration. */
async function flagPrimary(db, ws, entityId, email) {
  const clear = await db.from('entity_identifiers').update({ is_primary: false })
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('kind', 'email').neq('value', email);
  if (clear.error) return isMissingColumn(clear.error) ? false : Promise.reject(new Error(clear.error.message));
  const set = await db.from('entity_identifiers').update({ is_primary: true })
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('kind', 'email').eq('value', email).eq('status', 'active');
  if (set.error) return isMissingColumn(set.error) ? false : Promise.reject(new Error(set.error.message));
  return true;
}

/** Retire one active address on this person, its primary flag with it (when the column exists). */
async function retire(db, ws, entityId, email) {
  const q = (upd) => db.from('entity_identifiers').update(upd)
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('kind', 'email').eq('value', email).eq('status', 'active');
  let r = await q({ status: 'retired', is_primary: false });
  if (r.error && isMissingColumn(r.error)) r = await q({ status: 'retired' });
  if (r.error) throw new Error(r.error.message);
}

const fail = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
const done = async (db, ws, entityId, extra = {}) => ({ status: 200, body: { emails: await listEmails(db, ws, entityId), ...extra } });

/** Add an address. Refused when it is someone else's (409 email_belongs_to_other, with who). */
export async function addEmail(db, ws, entityId, raw, { primary = false } = {}) {
  const email = normaliseIdentifier('email', String(raw ?? ''));
  if (!email) return fail(400, 'invalid_email_format');
  const holder = await otherHolder(db, ws, entityId, email);
  if (holder) return fail(409, 'email_belongs_to_other', { other: { id: holder.id, name: holder.name } });
  const before = await listEmails(db, ws, entityId);
  const merged = await db.from('entity_identifiers').select('id, entity_id')
    .eq('workspace_id', ws).eq('kind', 'email').eq('value', email).eq('status', 'active').neq('entity_id', entityId);
  // Left on a record merged into this one: bring it over rather than insert a second active row.
  for (const row of merged.data ?? []) await db.from('entity_identifiers').update({ entity_id: entityId }).eq('id', row.id);
  if (!(merged.data ?? []).length) {
    const ok = await upsertIdentifier(db, ws, entityId, 'email', email);
    // The insert lost a race with another record taking the same address.
    if (!ok) {
      const late = await otherHolder(db, ws, entityId, email);
      return fail(409, 'email_belongs_to_other', { other: late ? { id: late.id, name: late.name } : null });
    }
  }
  if (primary || !before.length) await flagPrimary(db, ws, entityId, email);
  return done(db, ws, entityId);
}

/** Retire an address. The primary moves to the oldest one left. */
export async function removeEmail(db, ws, entityId, raw) {
  const email = normaliseIdentifier('email', String(raw ?? ''));
  if (!email) return fail(400, 'invalid_email_format');
  const before = await listEmails(db, ws, entityId);
  const was = before.find(e => e.email === email);
  if (!was) return fail(404, 'email_not_found');
  await retire(db, ws, entityId, email);
  const rest = before.filter(e => e.email !== email);
  if (was.primary && rest.length) await flagPrimary(db, ws, entityId, rest[0].email);
  return done(db, ws, entityId);
}

/** Mark one of this person's addresses the primary. */
export async function setPrimaryEmail(db, ws, entityId, raw) {
  const email = normaliseIdentifier('email', String(raw ?? ''));
  if (!email) return fail(400, 'invalid_email_format');
  const before = await listEmails(db, ws, entityId);
  if (!before.some(e => e.email === email)) return fail(404, 'email_not_found');
  const flagged = await flagPrimary(db, ws, entityId, email);
  if (!flagged) return fail(503, 'primary_needs_migration');
  return done(db, ws, entityId);
}

/** Change an address: the new one takes the old one's place (and its primary), the old is retired. */
export async function changeEmail(db, ws, entityId, fromRaw, toRaw) {
  const from = normaliseIdentifier('email', String(fromRaw ?? ''));
  const to = normaliseIdentifier('email', String(toRaw ?? ''));
  if (!from || !to) return fail(400, 'invalid_email_format');
  if (from === to) return done(db, ws, entityId);
  const before = await listEmails(db, ws, entityId);
  const was = before.find(e => e.email === from);
  if (!was) return fail(404, 'email_not_found');
  const added = await addEmail(db, ws, entityId, to, { primary: was.primary });
  if (added.status !== 200) return added;
  await retire(db, ws, entityId, from);
  if (was.primary) await flagPrimary(db, ws, entityId, to);
  return done(db, ws, entityId);
}
