// The GTM Brain in the workspace's git repo (GET-1415): the core half.
//
// Every brain write (an accepted suggestion, an edit, a new file, the map) is announced to whoever
// listens (onBrainWrite). The API listens when the workspace has a repo connected and commits the
// file (apps/api/src/lib/brainRepo.mjs); with no listener, or no repo, nothing changes. A member's own
// file (brain/people/<name>.md) is never announced: it never leaves the app. A write that came FROM the
// repo (actor kind 'repo') is announced too, and the listener knows not to send it back.
//
// brainCommitMessage names what changed and the evidence behind it, e.g.
//   competitors/attio.md: +2 lines from 3 calls (Acme, 4 Nov; Brightwell, 6 Nov) · accepted by Bennet

import { lineDiff, diffStat, isPersonalPath } from './markdown.mjs';
import { cleanEvidence } from './sections.mjs';

const listeners = new Set();

/** Listen to every brain write: fn(db, ws, event). -> a function that stops listening. */
export function onBrainWrite(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Tell the listeners a brain file was written. `event`: { file (the row), path, before, after, actor
 * { kind, userId, name }, note, evidence, accepted }. Never throws: a listener failing never fails the write.
 */
export async function brainWritten(db, ws, event) {
  if (!listeners.size || !event?.path || isPersonalPath(event.path)) return;
  for (const fn of [...listeners]) {
    try { await fn(db, ws, event); } catch (e) { console.warn('[brain-sync] listener failed:', e?.message ?? e); }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** What the evidence was: "from 3 calls (Acme, 4 Nov; Brightwell, 6 Nov)", or null. Pure. */
export function evidencePhrase(evidence) {
  const e = cleanEvidence(evidence);
  const c = e.counts ?? {};
  const noun = c.calls ? plural(c.calls, 'call') : c.emails ? plural(c.emails, 'email') : c.deals ? plural(c.deals, 'deal')
    : c.mentions ? plural(c.mentions, 'mention') : c.accounts ? plural(c.accounts, 'account') : e.sources?.length ? plural(e.sources.length, 'source') : null;
  const where = [];
  for (const q of e.quotes ?? []) {
    const name = q.account || null;
    if (!name || where.some(w => w.name === name)) continue;
    where.push({ name, day: q.at ? shortDay(q.at) : null });
  }
  for (const a of e.accounts ?? []) if (!where.some(w => w.name === a.name)) where.push({ name: a.name, day: null });
  const list = where.slice(0, 3).map(w => (w.day ? `${w.name}, ${w.day}` : w.name)).join('; ');
  const more = where.length > 3 ? `; +${where.length - 3}` : '';
  if (!noun && !list) return null;
  return `from ${noun ?? 'evidence'}${list ? ` (${list}${more})` : ''}`;
}

/** Who did it, as the message's tail: "accepted by Bennet", "by Bennet's agent", "by Root". Pure. */
function byPhrase(actor = {}, accepted = false) {
  const first = String(actor.name ?? '').trim().split(/\s+/)[0] || null;
  const who = actor.kind === 'agent' ? (first ? `${first}'s agent` : 'an agent') : actor.kind === 'person' ? first ?? 'a teammate'
    : actor.kind === 'repo' ? first ?? 'the repo' : 'Root';
  return `${accepted ? 'accepted by' : 'by'} ${who}`;
}

/**
 * One commit's message for a brain write. `before`/`after`: the file's text either side ('' for a new
 * file); `note`: the version's change note, used when there is no evidence to name.
 * When `approval` or `proposalId` is supplied (GET-1977), standard Git trailers are appended after a
 * blank line so approved revisions stay traceable in git history without cluttering the subject line. Pure.
 */
export function brainCommitMessage({ path, before = '', after = '', evidence = null, actor = {}, note = null, accepted = false, proposalId = null, approval = null } = {}) {
  const rel = String(path ?? '').replace(/^brain\//, '');
  let change;
  if (!String(before ?? '').trim()) change = 'new file';
  else {
    // The front matter's date moves on every write: it is no change worth naming.
    const plain = (t) => String(t ?? '').replace(/^updated: .*$/m, '');
    const s = diffStat(lineDiff(plain(before), plain(after)));
    const add = s?.added ?? 0, del = s?.removed ?? 0;
    change = add || del ? `${[add ? `+${add}` : null, del ? `-${del}` : null].filter(Boolean).join(' ')} line${add + del === 1 ? '' : 's'}` : 'no text change';
  }
  const from = evidencePhrase(evidence);
  const why = from ? ` ${from}` : note && !/^(accepted|edited|added)\b/i.test(note) ? ` (${clip(note, 80)})` : '';
  const subject = clip(`${rel}: ${change}${why} · ${byPhrase(actor, accepted)}`, 250);
  const trailers = [];
  if (approval?.revision) trailers.push(`Revision: ${approval.revision}`);
  if (proposalId) trailers.push(`Proposal: ${proposalId}`);
  const reviewerNames = Array.isArray(approval?.reviewer_names)
    ? approval.reviewer_names.filter(Boolean)
    : Array.isArray(approval?.reviewers)
      ? approval.reviewers.map((r) => r?.name || r?.user_id).filter(Boolean)
      : [];
  if (reviewerNames.length) trailers.push(`Approved-by: ${[...new Set(reviewerNames)].join(', ')}`);
  if (approval?.rule) trailers.push(`Rule: ${approval.rule}${approval.mode ? ` (${approval.mode})` : ''}`);
  if (approval?.unreviewed) trailers.push('Review-status: unreviewed-system');
  return trailers.length ? `${subject}\n\n${trailers.join('\n')}` : subject;
}
