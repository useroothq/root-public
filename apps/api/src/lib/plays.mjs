// Ready-made Plays (GET-1469): signals we already hold, turned into accounts to reach, each with why
// now. A Play is a fixed set of steps (the diagram on its page) and the accounts it found (the table
// under it), one row per account, its columns grouped by step. Each row waits for a person: Approve
// or Skip. Sending to a sequencer comes later; Approve marks it to send.
//
//   owes-reply            someone wrote last, or booked a call, and nobody answered (the Inbox's Reply)
//   promised-follow-up    a dated promise from a call or email is due or past due (the Inbox's Follow-up)
//   deal-went-quiet       an open deal nobody has worked for 9+ days: the person last talked to there,
//                         the deal, and the account's ICP fit (the Inbox's Stalled reason, lib/signalInbox).
//   champion-moved-jobs   someone who worked with you at an account with deals joined another company:
//                         heard on your calls and email (entity_affiliations, GET-1359), never a guess.
//
// Rows are kept in ri_recommendations (category 'play:<slug>', rec_key 'play:<slug>:…') so a decision
// sticks across runs, as the Inbox's do. Statuses: open = Waiting, acted = Approved, dismissed = Skipped.
import { inBook } from '@useroothq/core';
import { buildInbox } from './signalInbox.mjs';
import { requestBook } from './visibility.mjs';
import { fillFits, fitLine, brainIcp } from './playFit.mjs';
import { fillDrafts, draftsFor } from './playDraft.mjs';

const DAY = 86_400_000;
export const MOVED_DAYS = 180;

/** The Plays and their steps. Each step names the columns it adds to the table. */
const PERSON = { key: 'source', kind: 'source', title: 'Your calls and email', detail: 'Everyone you talk to', columns: [{ key: 'person', label: 'Person' }, { key: 'account', label: 'Account' }] };
// Why it fits (GET-1477): checked against the ICP in the Brain, one line per account (lib/playFit.mjs).
const FIT_COLUMNS = [{ key: 'score', label: 'Fit' }, { key: 'fit_line', label: 'Why it fits' }];
const FIT = { key: 'fit', kind: 'check', title: 'ICP fit', detail: 'Checked against the ICP in your Brain', columns: FIT_COLUMNS };
// The email, already written (GET-1479): the Plays about writing to someone draft it on every row.
const DRAFT = { key: 'draft', kind: 'draft', title: 'Draft', detail: 'Written from their history', columns: [{ key: 'draft', label: 'Draft' }] };
export const PLAYS = [
  {
    slug: 'owes-reply', name: 'You owe a reply', kind: 'reply',
    summary: 'People who wrote to you or booked a call and are still waiting for an answer.',
    trigger: 'Every day',
    steps: [PERSON,
      { key: 'waiting', kind: 'check', title: 'Waiting on you', detail: 'They wrote last, 2 to 60 days ago', columns: [{ key: 'signal', label: 'What happened' }, { key: 'days', label: 'Waiting' }] },
      FIT, DRAFT],
  },
  {
    slug: 'promised-follow-up', name: 'You promised a follow-up', kind: 'followup',
    summary: 'Promises made on calls and email that are due or past due.',
    trigger: 'Every day',
    steps: [PERSON,
      { key: 'promise', kind: 'check', title: 'Promise due', detail: 'A dated promise, due or past due', columns: [{ key: 'signal', label: 'Promise' }, { key: 'since', label: 'From' }] },
      FIT, DRAFT],
  },
  {
    slug: 'deal-went-quiet', name: 'Deal went quiet',
    summary: 'Open deals nobody has worked for 9 days or more, and the person to write to.',
    trigger: 'Every day',
    steps: [
      { key: 'deal', kind: 'source', title: 'Open deals', detail: 'From your CRM', columns: [{ key: 'account', label: 'Account' }, { key: 'deal', label: 'Deal' }, { key: 'stage', label: 'Stage' }, { key: 'value', label: 'Value' }] },
      { key: 'quiet', kind: 'check', title: 'Gone quiet', detail: 'No call or email for 9+ days', columns: [{ key: 'days', label: 'Quiet for' }, { key: 'last_at', label: 'Last activity' }] },
      { key: 'person', kind: 'find', title: 'Who to write to', detail: 'The person you last talked to there', columns: [{ key: 'person', label: 'Person' }, { key: 'last_title', label: 'Last talked about' }] },
      FIT,
      DRAFT,
    ],
  },
  {
    slug: 'champion-moved-jobs', name: 'Champion moved jobs',
    summary: 'People who worked with you at an account with deals, now at a new company.',
    trigger: 'Every day',
    steps: [
      { key: 'source', kind: 'source', title: 'People you worked with', detail: 'Contacts at accounts with deals', columns: [{ key: 'person', label: 'Person' }, { key: 'was_at', label: 'Was at' }] },
      { key: 'moved', kind: 'check', title: 'Changed jobs', detail: 'Heard on your calls and email', columns: [{ key: 'now_at', label: 'Now at' }, { key: 'role', label: 'Role' }, { key: 'since', label: 'Since' }] },
      { ...FIT, detail: 'Their new company, against your ICP' },
    ],
  },
];
export const playOf = (slug) => PLAYS.find((p) => p.slug === slug) ?? null;

const STATUS = { open: 'waiting', acted: 'approved', dismissed: 'skipped' };
const ACTION = { approve: 'acted', skip: 'dismissed', reopen: 'open' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const dayOf = (at) => String(at ?? '').slice(0, 10);

/** Deal went quiet: the Inbox's stalled rows, every one (not only an account's strongest reason). Pure over buildInbox. */
export function quietRows(stalled) {
  return stalled.map((r) => ({
    key: `play:deal-went-quiet:${dayOf(r.since)}`, target_id: r.target_id,
    account: r.account, person: r.person,
    why: `No call or email for ${plural(r.days, 'day')}${r.deal?.stage ? ` at ${r.deal.stage}` : ''}${r.person?.name ? `. ${r.person.name} is who you last talked to` : ''}.`,
    cells: {
      account: r.account?.name ?? null, deal: r.deal?.name ?? null, stage: r.deal?.stage ?? null, value: r.deal?.value ?? null,
      days: r.days, last_at: r.since, person: r.person?.name ?? null, last_title: r.last?.title ?? null, score: r.icp?.score ?? null,
    },
  }));
}

/**
 * Champion moved jobs, from the job-change log. Pure.
 *   changes   entity_affiliations rows the reader may see: { person_entity_id, company_entity_id, company_name, change, role, said_at }
 *   dealCompanies  company ids with any deal
 *   people    person id → { name, email }
 *   accounts  company id → { name, domain }
 *   icp       company id → { score }
 */
export function movedRows({ changes = [], dealCompanies = new Set(), people = new Map(), accounts = new Map(), icp = new Map(), now = Date.now(), days = MOVED_DAYS } = {}) {
  const byPerson = new Map();
  for (const c of changes) (byPerson.get(c.person_entity_id) ?? byPerson.set(c.person_entity_id, []).get(c.person_entity_id)).push(c);
  const out = [];
  for (const [person, list] of byPerson) {
    const sorted = [...list].sort((a, b) => String(b.said_at).localeCompare(String(a.said_at)));
    const joined = sorted.find((c) => c.change === 'joined');
    if (!joined || now - Date.parse(joined.said_at) > days * DAY) continue;
    // Where they were: a company they left that has deals with you, and not the one they joined.
    const left = sorted.find((c) => c.change === 'left' && c.company_entity_id && dealCompanies.has(c.company_entity_id)
      && c.company_entity_id !== joined.company_entity_id);
    if (!left) continue;
    const p = people.get(person) ?? {};
    const was = accounts.get(left.company_entity_id)?.name ?? left.company_name;
    const nowAt = (joined.company_entity_id && accounts.get(joined.company_entity_id)?.name) || joined.company_name;
    out.push({
      key: `play:champion-moved-jobs:${joined.company_name.toLowerCase()}`, target_id: person,
      account: { id: joined.company_entity_id ?? null, name: nowAt, domain: joined.company_entity_id ? accounts.get(joined.company_entity_id)?.domain ?? null : null },
      person: { id: person, name: p.name ?? null, email: p.email ?? null },
      why: `Worked with you at ${was}. Joined ${nowAt}${joined.role ? ` as ${joined.role}` : ''}.`,
      cells: {
        person: p.name ?? null, was_at: was, now_at: nowAt, role: joined.role ?? null, since: joined.said_at,
        score: joined.company_entity_id ? icp.get(joined.company_entity_id)?.score ?? null : null,
      },
    });
  }
  return out.sort((a, b) => String(b.cells.since).localeCompare(String(a.cells.since)));
}

/** You owe a reply, You promised a follow-up: the Inbox's person rows of one kind. Pure. */
export function personRows(slug, rows) {
  return rows.map((r) => ({
    key: `play:${slug}:${r.key}`, target_id: r.target_id, account: r.account, person: r.person,
    why: r.signal,
    cells: { person: r.person?.name ?? r.person?.email ?? null, account: r.account?.name ?? null, signal: r.signal, days: r.days, since: r.since, score: r.icp?.score ?? null },
  }));
}

export async function rowsOf(supabase, ws, req, slug, { now = Date.now(), deps = {} } = {}) {
  const play = playOf(slug);
  if (play?.kind) {
    const inbox = await (deps.inbox ?? buildInbox)(supabase, ws, req, { now, only: play.kind });
    return personRows(slug, inbox.filter((r) => r.kind === play.kind));
  }
  if (slug === 'deal-went-quiet') {
    const inbox = await (deps.inbox ?? buildInbox)(supabase, ws, req, { now, only: 'stalled' });
    return quietRows(inbox.filter((r) => r.kind === 'stalled'));
  }
  // champion-moved-jobs
  const viewer = req.internalUserId ?? null;
  const since = new Date(now - (MOVED_DAYS + 365) * DAY).toISOString();
  const { data: changes, error } = await supabase.from('entity_affiliations')
    .select('person_entity_id, company_entity_id, company_name, change, role, said_at, visibility, owner_user_id')
    .eq('workspace_id', ws).is('archived_at', null).in('change', ['joined', 'left']).gte('said_at', since)
    .order('said_at', { ascending: false }).limit(5000);
  if (error) return [];
  const book = await (deps.book ?? requestBook)(supabase, ws, req);
  const seen = (changes ?? []).filter((c) => (c.visibility === 'shared' || c.owner_user_id === viewer)
    && inBook(book, c.person_entity_id) && (!c.company_entity_id || inBook(book, c.company_entity_id)));
  const companyIds = [...new Set(seen.map((c) => c.company_entity_id).filter(Boolean))];
  const personIds = [...new Set(seen.map((c) => c.person_entity_id))];
  const [deals, contacts, accounts, scores] = await Promise.all([
    inChunks(companyIds, (ids) => supabase.from('entity_list_rows').select('company_id').eq('workspace_id', ws).eq('kind', 'deal').in('company_id', ids)),
    inChunks(personIds, (ids) => supabase.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).in('id', ids)),
    inChunks(companyIds, (ids) => supabase.from('entity_list_rows').select('entity_id, name, domain').eq('workspace_id', ws).eq('kind', 'account').in('entity_id', ids)),
    inChunks(companyIds, (ids) => supabase.from('companies').select('id, icp_score').eq('workspace_id', ws).in('id', ids)),
  ]);
  return movedRows({
    changes: seen, now,
    dealCompanies: new Set(deals.map((d) => d.company_id)),
    people: new Map(contacts.map((c) => [c.id, { name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || null, email: c.email ?? null }])),
    accounts: new Map(accounts.map((a) => [a.entity_id, { name: a.name, domain: a.domain }])),
    icp: new Map(scores.filter((c) => c.icp_score != null).map((c) => [c.id, { score: c.icp_score }])),
  });
}

async function inChunks(ids, read) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await read(ids.slice(i, i + 100));
    out.push(...(data ?? []));
  }
  return out;
}

/** A kept row as the page shows it. Pure. */
export function shapePlayRow(r) {
  const e = r.evidence ?? {};
  return { id: r.id, status: STATUS[r.status] ?? 'waiting', why: r.text, account: e.account ?? null, person: e.person ?? null,
    cells: { ...(e.cells ?? {}), fit_line: fitLine(e.fit), draft: e.draft?.subject ?? null }, fit: e.fit ? { fits: e.fit.fits, line: e.fit.line } : null,
    draft: e.draft ? { subject: e.draft.subject, body: e.draft.body } : null, found_at: r.created_at, decided_at: r.decided_at ?? null };
}

/**
 * A Play's rows today: new ones written (a decided row keeps its decision), open ones whose reason is
 * gone expired (only on a whole-workspace read), and every current row returned, waiting first.
 */
export async function syncPlay(supabase, ws, req, slug, opts = {}) {
  const play = playOf(slug);
  if (!play) return null;
  const rows = await rowsOf(supabase, ws, req, slug, opts);
  const category = `play:${slug}`;
  const records = rows.map((r) => ({
    workspace_id: ws, category, rec_key: r.key, target_type: 'entity', target_id: r.target_id, text: r.why, status: 'open',
    evidence: { account: r.account, person: r.person, cells: r.cells },
  }));
  for (let i = 0; i < records.length; i += 200) {
    const { error } = await supabase.from('ri_recommendations')
      .upsert(records.slice(i, i + 200), { onConflict: 'workspace_id,target_type,target_id,rec_key', ignoreDuplicates: true });
    if (error) throw error;
  }
  const live = new Map(records.map((r) => [`${r.rec_key}|${r.target_id}`, r]));
  const { data: keptRows } = await supabase.from('ri_recommendations').select('id, rec_key, target_id, text, evidence, status, created_at, decided_at')
    .eq('workspace_id', ws).eq('category', category).in('status', ['open', 'acted', 'dismissed']).order('created_at', { ascending: false }).limit(1000);
  // Decided rows stay on the page, so on a closed workspace they too are cut to the caller's book
  // (GET-1757): a teammate's approved row names their account, their person and their draft.
  const book = await requestBook(supabase, ws, req);
  const all = (keptRows ?? []).map((r) => ({ ...r }));   // as read, before any expiry below
  const kept = book ? all.filter((r) => rowInBook(book, r)) : all;
  const stale = all.filter((r) => r.status === 'open' && !live.has(`${r.rec_key}|${r.target_id}`)).map((r) => r.id);
  if (stale.length && (req.viewerScope ?? 'admin') === 'admin') {
    for (let i = 0; i < stale.length; i += 100) {
      await supabase.from('ri_recommendations').update({ status: 'expired', updated_at: new Date().toISOString() }).in('id', stale.slice(i, i + 100));
    }
  }
  const order = { waiting: 0, approved: 1, skipped: 2 };
  const out = kept
    // An open row shows while its reason holds; a decided one stays, with the facts as they are now.
    .filter((r) => r.status !== 'open' || live.has(`${r.rec_key}|${r.target_id}`))
    .map((r) => { const f = live.get(`${r.rec_key}|${r.target_id}`); return shapePlayRow(f ? { ...r, text: f.text, evidence: { ...f.evidence, fit: r.evidence?.fit ?? null, draft: r.evidence?.draft ?? null } } : r); })
    .sort((a, b) => order[a.status] - order[b.status]);
  // Rows with no line yet are checked behind the request (GET-1477); the page reads again while checking.
  const shown = new Set(out.map((r) => r.id));
  const unfit = kept.filter((r) => shown.has(r.id) && r.evidence?.account?.id);
  const icp = opts.fit !== false && unfit.length ? await brainIcp(supabase, ws).catch(() => null) : null;
  const drafting = opts.fit !== false && draftsFor(slug) && out.some((r) => r.status === 'waiting' && !r.draft && r.person?.id);
  const checking = (!!icp && out.some((r) => !r.fit && r.account?.id)) || drafting;
  if (icp) (opts.fillFits ?? fillFits)(supabase, ws, slug, unfit, { icp }).catch((e) => console.warn(`[play-fit] ${slug}: ${e?.message ?? e}`));
  if (drafting) (opts.fillDrafts ?? fillDrafts)(supabase, ws, slug, kept.filter((r) => shown.has(r.id)), { viewer: req.internalUserId ?? null }).catch((e) => console.warn(`[play-draft] ${slug}: ${e?.message ?? e}`));
  return { play, rows: out, counts: countsOf(out), checking };
}

export const countsOf = (rows) => ({
  waiting: rows.filter((r) => r.status === 'waiting').length,
  approved: rows.filter((r) => r.status === 'approved').length,
  skipped: rows.filter((r) => r.status === 'skipped').length,
});

/** A Play row's person and account must both be in the book. */
const rowInBook = (book, r) => inBook(book, r.target_id) && inBook(book, r.evidence?.account?.id) && inBook(book, r.evidence?.person?.id);

/** approve | skip | reopen one row. False when there is no such row, or it is outside the caller's
 *  book on a closed workspace (GET-1757). */
export async function actOnPlayRow(supabase, ws, slug, id, action, req = {}) {
  const status = ACTION[action];
  if (!status || !playOf(slug)) throw Object.assign(new Error('invalid_action'), { status: 400 });
  const { data: row, error: readError } = await supabase.from('ri_recommendations').select('id, target_id, evidence')
    .eq('workspace_id', ws).eq('category', `play:${slug}`).eq('id', id).maybeSingle();
  if (readError) throw readError;
  if (!row) return false;
  const book = await requestBook(supabase, ws, req);
  if (book && !rowInBook(book, row)) return false;
  const now = new Date().toISOString();
  const { data, error } = await supabase.from('ri_recommendations')
    .update({ status, decided_at: status === 'open' ? null : now, updated_at: now })
    .eq('workspace_id', ws).eq('category', `play:${slug}`).eq('id', id).select('id');
  if (error) throw error;
  return !!data?.length;
}

// ── On by default (GET-1475, GET-1477) ───────────────────────────────────────
// Every workspace runs the ready-made Plays: nobody turns them on. `ready_plays` empty means all on;
// once a Play is paused it holds the ones still on, and PAUSED_ALL when none are.

const MISSING_COLUMN = new Set(['42703', 'PGRST204']);
export const PAUSED_ALL = 'none';

/** The ready-made Plays on, from the stored list. Pure. */
export function playsOn(stored) {
  const list = Array.isArray(stored) ? stored : [];
  if (!list.length) return PLAYS.map((p) => p.slug);
  const on = new Set(list);
  return PLAYS.filter((p) => on.has(p.slug)).map((p) => p.slug);
}

/** The ready-made Plays this workspace runs, in catalog order. A database without the column: all. */
export async function enabledPlays(supabase, ws) {
  const { data, error } = await supabase.from('workspaces').select('ready_plays').eq('id', ws).maybeSingle();
  if (error) { if (MISSING_COLUMN.has(error.code)) return playsOn([]); throw error; }
  return playsOn(data?.ready_plays);
}

/** What to store for these Plays on. Pure. */
export function storedPlays(on) {
  const next = PLAYS.filter((p) => on.has(p.slug)).map((p) => p.slug);
  return next.length === PLAYS.length ? [] : next.length ? next : [PAUSED_ALL];
}

/** Turn a ready-made Play on or off. Returns the slugs now on. Throws 400 on an unknown slug. */
export async function setPlayEnabled(supabase, ws, slug, on) {
  if (!playOf(slug)) throw Object.assign(new Error('unknown_play'), { status: 400 });
  const now = new Set(await enabledPlays(supabase, ws));
  if (on) now.add(slug); else now.delete(slug);
  const { error } = await supabase.from('workspaces').update({ ready_plays: storedPlays(now) }).eq('id', ws);
  if (error) throw error;
  return playsOn(storedPlays(now));
}
