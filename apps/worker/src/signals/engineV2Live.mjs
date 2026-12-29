// Conversation engine v2, live (GET-1174): every new call is read by the four passes and filed, on
// the workspace's credits, as the CLI backfill reads them on someone's Claude plan. The passes and
// the filing are core's (engineV2/run.mjs, engineV2/file.mjs); this file is what the worker adds:
// the model door, the account's running state from the last read and the facts on file, and the
// workspace's own task writer and fact links.
//
// On unless ENGINE_V2_LIVE=false. Runs on INGESTION_MODEL (with ENGINE_V2_MODEL /
// ENGINE_V2_SORT_MODEL still honored as eval overrides). Who we are: ENGINE_V2_COMPANY /
// ENGINE_V2_SELLS when set, else the workspace's name and its positioning or ICP.
import {
  createMessage, ingestionModel, readConversation, peopleFor, accountKeyOf, newAccountState, fileConversation, linkCertainMentions,
  engineV2ParseAnswer, engineV2UuidOf, emptyTaskProvenance, recordObservations, settleClaimTargets, nameIndex, namesIn, isSyncOnly, whoWeAreFor,
  writeConversationCard, markConversationFailed, writeConversationPassages, markMeetingUnread, withWorkspace,
  getInternalEntityIds, factThemes, pickKnown,
} from '@useroothq/core';
import { catalogueFor } from './alreadyHave.mjs';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { queueSummaries } from './summaryRefresh.mjs';
import { queueTopics } from './topicRefresh.mjs';
import { lossDealsFor, lossReadLines, readLossReason, fileLossReasons, gtmBrain } from '@useroothq/core';

export const LIVE_LABEL = 'live';
export const engineV2Live = () => (process.env.ENGINE_V2_LIVE ?? '').trim().toLowerCase() !== 'false';
export const ENGINE_V2_DEFAULT_MODEL = 'openai/gpt-6-luna';
const env = (k, src = process.env) => (src[k] || '').trim();
const models = (src = process.env) => {
  const main = env('ENGINE_V2_MODEL', src) || env('INGESTION_MODEL', src) || env('EXTRACTION_MODEL', src) || ingestionModel();
  const sort = env('ENGINE_V2_SORT_MODEL', src) || main;
  return { read: main, interpret: main, sort, account: main };
};
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * The `ask` the passes call: one pass through the model door, its answer parsed; a second try when
 * the JSON did not come back. `door` is the model door's createMessage (the extraction eval hands
 * in the same one); `onAttempt` sees every try, so the eval can count answers without JSON and
 * empty answers per pass (GET-1614).
 */
export function makeEngineV2Ask({ door = createMessage, onAttempt = null } = {}) {
  return async function ask(pass, model, system, user) {
    let last = null;
    for (let tries = 0; tries < 2; tries++) {
      const started = Date.now();
      const msg = await door({
        feature: `engine-v2-${pass}`, model, max_tokens: 16_000, system, messages: [{ role: 'user', content: user }], fallback: false,
        // Sort classifies (sections, signals, themes against the catalog): the same facts should sort the same way twice (GET-1845).
        ...(pass === 'sort' ? { temperature: 0 } : {}),
        accept: (text) => !!engineV2ParseAnswer(text),
      });
      const text = msg.content?.find?.(b => b.type === 'text')?.text ?? '';
      const parsed = engineV2ParseAnswer(text);
      onAttempt?.({ pass, model: msg.model ?? model, ok: !!parsed, empty: !text.trim(), ms: Date.now() - started, usage: msg.usage ?? {}, cost: msg.cost_usd ?? 0, ...(parsed ? {} : { text: text.slice(0, 300) }) });
      if (parsed) return { text, parsed, model: msg.model ?? model, usage: msg.usage ?? {}, cost: msg.cost_usd ?? 0, ms: Date.now() - started };
      last = new Error(`engine v2 ${pass}: no JSON in the answer`);
    }
    throw last;
  };
}
const ask = makeEngineV2Ask();

/** Who we are, for the prompts. */
async function whoWeAre(supabase, workspaceId) {
  const company = env('ENGINE_V2_COMPANY') || (await supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle()).data?.name || 'our company';
  const sells = env('ENGINE_V2_SELLS') || (await catalogueFor(supabase, workspaceId).catch(() => null)) || 'not on file yet';
  return { company, sells: String(sells).slice(0, 600) };
}

/**
 * The account's state before this call: the story and stakeholders from its last read, the v2
 * facts on file on it and its people as the open list (with `known`, their text → claim, so a change
 * this call reads retires the right fact), and the promises our side made them that are still open
 * (GET-1900), so a promise said again is not filed again and a changed one replaces it.
 */
export async function accountState(supabase, workspaceId, acc) {
  const state = newAccountState(acc.name ?? 'Unknown', acc.entity_id);
  const known = new Map();
  if (!acc.entity_id) return { state, known };
  const last = must(await supabase.from('engine_v2_runs').select('output').eq('workspace_id', workspaceId).eq('kind', 'account')
    .eq('entity_id', acc.entity_id).order('created_at', { ascending: false }).limit(1))[0]?.output ?? null;
  if (last) { state.story = last.story ?? ''; state.stakeholders = last.stakeholders ?? []; }
  const people = must(await supabase.from('relationships').select('from_entity_id').eq('workspace_id', workspaceId).eq('type', 'works_at')
    .is('valid_to', null).eq('to_entity_id', acc.entity_id).limit(200)).map(r => r.from_entity_id);
  const facts = must(await supabase.from('claims').select('id, value, valid_from').eq('workspace_id', workspaceId).like('property', 'note.%')
    .is('invalid_at', null).eq('value->metadata->>engine', 'v2').in('entity_id', [acc.entity_id, ...people])
    .order('valid_from', { ascending: false }).limit(60));
  state.seq = 1;
  for (const [k, f] of facts.reverse().entries()) {
    const fact = f.value?.content;
    if (!fact || f.value?.metadata?.side === 'ours') continue;
    state.open.push({ id: `o0.${k + 1}`, fact, on: String(f.valid_from ?? '').slice(0, 10), section: f.value?.metadata?.section ?? null, claim: f.id });
    known.set(norm(fact), f.id);
  }
  // The promises on file (GET-1856): on the account or its people, not retired, not yet delivered.
  const promises = must(await supabase.from('claims').select('id, value, valid_from').eq('workspace_id', workspaceId).like('property', 'note.%')
    .is('invalid_at', null).not('value->metadata->promise', 'is', null).in('entity_id', [acc.entity_id, ...people])
    .order('valid_from', { ascending: false }).limit(PROMISES_MAX));
  for (const [k, c] of promises.reverse().filter(c => c.value?.metadata?.promise_check?.delivered !== 'yes').entries()) {
    const p = c.value?.metadata?.promise ?? {};
    const fact = c.value?.content ?? p.deliverable;
    if (!fact) continue;
    state.promises.push({ id: `pr${k + 1}`, deliverable: p.deliverable || fact, fact, to: p.promised_to ?? null, by: p.due_phrase ?? null,
      when: p.due_at ?? null, on: String(c.value?.said_at ?? c.valid_from ?? '').slice(0, 10), claim: c.id });
    known.set(norm(fact), c.id);
  }
  return { state, known };
}

/** The to-dos, as tasks: the same action_item claims the Tasks tab reads. */
function todoWriter(supabase, workspaceId) {
  return async (todos) => {
    const rows = todos.map((t) => {
      const property = `action_item.manual_${engineV2UuidOf(t.externalId)}`;
      return {
        workspaceId, entityId: t.entityId, kind: 'state', property, source: 'root:task', method: 'manual', externalId: t.externalId,
        observedAt: t.date ?? new Date().toISOString(),
        value: { ...emptyTaskProvenance(), title: t.title, owner_kind: 'user', status: 'open', due_at: t.dueAt ?? null, due_phrase: null,
          quote: t.quote ?? null, stated_by: t.statedBy ?? null, source_type: 'meeting', source_id: t.sourceRef, source_ref: t.sourceRef ?? null, source_title: t.sourceTitle ?? null,
          source_url: null, occurred_at: t.date ?? new Date().toISOString(), deal_id: null, deal_link: null, owner_email: null, owner_name: null,
          created_by: t.owner ?? null, awaiting_them: t.awaitingThem },
      };
    });
    const have = new Set(must(await supabase.from('observations').select('external_id').eq('workspace_id', workspaceId).eq('source', 'root:task')
      .in('external_id', rows.map(r => r.externalId))).map(r => r.external_id));
    const fresh = rows.filter(r => !have.has(r.externalId));
    if (fresh.length) {
      await recordObservations(supabase, fresh);
      await settleClaimTargets(supabase, workspaceId, fresh.map(r => ({ entityId: r.entityId, property: r.property }))).catch(() => {});
    }
    return rows.map(r => ({ entityId: r.entityId, property: r.property }));
  };
}

const PROMISES_MAX = 40;

/**
 * The workspace's people, companies, confirmed aliases and members, loaded once per read: the known
 * records the conversation names (pickKnown, GET-1900) come from it before the read, the fact links
 * (linkFacts) after. Never in a prompt whole.
 */
export async function workspaceNames(supabase, workspaceId) {
  const [people, companies, aliases, members] = await Promise.all([
    supabase.from('contacts').select('id, first_name, last_name, email, job_title, company, company_id').eq('workspace_id', workspaceId).limit(10000).then(must),
    supabase.from('companies').select('id, name, domain, industry').eq('workspace_id', workspaceId).limit(10000).then(must),
    supabase.from('entity_aliases').select('entity_id, spoken').eq('workspace_id', workspaceId).eq('source', 'confirmed').limit(10000).then(must),
    supabase.from('workspace_members').select('users(name, email)').eq('workspace_id', workspaceId).then(must),
  ]);
  return { people, companies, aliases, members };
}

/** The records a conversation names, for Read's KNOWN list (GET-1900). `exclude` the ids never listed. Pure over `names`. */
export function knownFor(text, names, exclude = []) {
  return pickKnown(text, { companies: names.companies, people: names.people, aliases: names.aliases,
    members: names.members.map(m => ({ name: m.users?.name, email: m.users?.email })), exclude });
}

/** The people and accounts the new facts name (the network's fact links), as the API files them. */
async function linkFacts(supabase, workspaceId, claimIds, names = null) {
  if (!claimIds.length) return 0;
  const { people, companies, aliases, members } = names ?? await workspaceNames(supabase, workspaceId);
  // The workspace's own members are who the network is seen from, never a node in it.
  const own = new Set(members.flatMap(m => [m.users?.email, m.users?.name, m.users?.email?.split('@')[0]]).filter(Boolean).map(x => String(x).toLowerCase().replace(/\s+/g, '')));
  const isOwn = (p) => [p.email, [p.first_name, p.last_name].filter(Boolean).join(''), p.email?.split('@')[0]].filter(Boolean).some(x => own.has(String(x).toLowerCase().replace(/\s+/g, '')));
  const aka = new Map();
  for (const a of aliases) aka.set(a.entity_id, [...(aka.get(a.entity_id) ?? []), a.spoken]);
  const records = [
    ...people.filter(p => !isOwn(p)).map(p => ({ id: p.id, kind: 'person', first_name: p.first_name, last_name: p.last_name, aliases: aka.get(p.id) ?? [] })),
    ...companies.map(c => ({ id: c.id, kind: 'company', name: c.name, domain: c.domain, aliases: aka.get(c.id) ?? [] })),
  ];
  const index = nameIndex(records);
  const claims = must(await supabase.from('claims').select('id, entity_id, value').eq('workspace_id', workspaceId).in('id', claimIds));
  const rows = [];
  for (const c of claims) {
    for (const n of namesIn(`${c.value?.content ?? ''} ${c.value?.metadata?.context ?? ''}`, index, c.entity_id)) {
      rows.push({ workspace_id: workspaceId, claim_id: c.id, entity_id: n.id, spoken: n.spoken, method: 'engine' });
    }
  }
  if (rows.length) must(await supabase.from('fact_entities').upsert(rows, { onConflict: 'claim_id,entity_id', ignoreDuplicates: true }));
  return rows.length;
}

/**
 * Read one call with engine v2 and file it. `contactIds` are the people filed on the call.
 * Returns { skipped } or { filed: counts }.
 *
 * Every model call the read makes is this workspace's (GET-1753): a workspace that runs its AI on
 * Codex (GET-1740) reads on its runner. The passes call the door without naming a workspace, so
 * without this the read went to our models, and failed there on a box that has none to spare.
 */
export function readWithEngineV2(supabase, workspaceId, opts) {
  return withWorkspace(workspaceId, () => readHere(supabase, workspaceId, opts));
}

async function readHere(supabase, workspaceId, { sourceRef, title = null, occurredAt = null, source = 'call', text = null, contactIds = [], force = false }) {
  const started = new Date().toISOString();
  // Filed now, read later (a sync), and a workspace out of credits reads nothing until it has them.
  if (isSyncOnly()) return { skipped: 'sync only', unread: true };
  const gate = await mayReadWorkspace(workspaceId).catch(() => ({ allowed: true }));
  if (gate?.allowed === false) {
    // Listed as not read, so it can be read once there are credits (GET-1270).
    // Own plan (GET-1289): not a failure, it waits for the person's runner.
    const why = gate.reason === 'own_plan' ? 'waiting for your plan' : 'no credits';
    if (gate.reason !== 'own_plan') await markConversationFailed(supabase, workspaceId, { ref: sourceRef, title, occurredAt, error: why }).catch(() => {});
    // Not read, so not looking read: a backfill or a re-read picks it up (GET-1267).
    await markMeetingUnread(supabase, workspaceId, sourceRef).catch(() => {});
    return { skipped: why, unread: true };
  }
  // Read once unless forced or queued for re-read after a relationship change (GET-1157):
  // a meeting can arrive twice (its summary, then the transcript), and each read is paid.
  let effectiveForce = force;
  if (!effectiveForce) {
    const rereadRow = await supabase
      .from('call_relationships')
      .select('reread_requested_at')
      .eq('workspace_id', workspaceId)
      .eq('source_ref', sourceRef)
      .maybeSingle()
      .then((r) => r?.data?.reread_requested_at ?? null, () => null);
    if (rereadRow) effectiveForce = true;
  }
  if (!effectiveForce) {
    const had = must(await supabase.from('engine_v2_runs').select('id').eq('workspace_id', workspaceId).eq('run_label', LIVE_LABEL)
      .eq('kind', 'conversation').eq('source_ref', sourceRef).limit(1));
    if (had.length) return { skipped: 'already read' };
  }
  // What it reads is the document the call was filed as, as the CLI reads it; the text handed in
  // when there is none yet.
  const doc = must(await supabase.from('claims').select('value').eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>source_ref', sourceRef).in('value->metadata->>doc_type', ['transcript', 'meeting_notes']).limit(10))
    .map(d => d.value).sort((a, b) => (b?.metadata?.doc_type === 'transcript') - (a?.metadata?.doc_type === 'transcript') || String(b?.content ?? '').length - String(a?.content ?? '').length)[0];
  text = doc?.content || text;
  title = title ?? doc?.metadata?.title ?? null;
  // Who we are: the confirmed company page and the profile of whoever recorded the call (GET-1174).
  const owner = doc?.metadata?.owner_user_id ?? null;
  if (!text) return { skipped: 'nothing to read' };
  const [members, contactRows, rel, us] = await Promise.all([
    supabase.from('workspace_members').select('user_id, users(name, email)').eq('workspace_id', workspaceId).then(must),
    contactIds.length ? supabase.from('contacts').select('id, first_name, last_name, email, job_title, company, company_id, memory_summary').eq('workspace_id', workspaceId).in('id', contactIds).then(must) : [],
    supabase.from('call_relationships').select('group_key').eq('workspace_id', workspaceId).eq('source_ref', sourceRef).order('updated_at', { ascending: false }).limit(1).then(must),
    whoWeAre(supabase, workspaceId),
  ]);
  // Their company by its account's name, as the CLI reads it.
  const coIds = [...new Set(contactRows.map(c => c.company_id).filter(Boolean))];
  const coName = new Map((coIds.length ? must(await supabase.from('companies').select('id, name, domain').in('id', coIds)) : []).map(c => [c.id, c.name || c.domain]));
  const contacts = contactRows.map(c => ({ ...c, company: coName.get(c.company_id) ?? c.company ?? null }));
  // Contacts marked internal (a co-founder who is no member) are our side too (GET-1808).
  const internal = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  const people = peopleFor(members.map(m => ({ id: m.user_id, name: m.users?.name, email: m.users?.email })), contacts, internal);
  const acc = accountKeyOf(people, sourceRef);
  const { state, known } = await accountState(supabase, workspaceId, acc);
  // The records the conversation names (GET-1900): never anyone on the call or a teammate. A load that
  // fails reads without them, as before.
  const names = await workspaceNames(supabase, workspaceId).catch(() => null);
  const knownHere = names ? knownFor(text, names, [...people.map(p => p.id).filter(Boolean), ...internal]) : [];
  const tags = new Set(must(await supabase.from('claims').select('value->>label').eq('workspace_id', workspaceId).like('property', 'note.%')
    .eq('value->metadata->>engine', 'v2').not('value->>label', 'is', null).limit(500)).map(r => r.label).filter(Boolean));
  // The workspace's themes (GET-1845) and known competitors (brain/competitors/), so Sort names
  // each fact's theme and consistently tags named competitors as `competitor`.
  const [themes, competitorFiles] = await Promise.all([
    factThemes.themeList(supabase, workspaceId),
    gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'competitors' }).catch(() => []),
  ]);
  const competitorNames = (competitorFiles ?? []).filter(f => f && f.status !== 'archived').map(f => f.title ?? f.name).filter(Boolean);

  const conv = { ref: sourceRef, title, date: occurredAt ?? new Date().toISOString(), system: source, content: text };
  const aboutUs = await whoWeAreFor(supabase, workspaceId, owner ?? (members.length === 1 ? members[0].user_id : null)).catch(() => '');
  let r;
  try {
    r = await readConversation({ ask, conv, people, group: rel[0]?.group_key ?? null, account: state, tags, themes, known: knownHere, competitors: competitorNames, ourCompany: us.company, whatWeSell: us.sells, aboutUs, models: models() });
  } catch (err) {
    // A read that failed is a call not read, never a call that looks read (GET-1267, GET-1270).
    await markConversationFailed(supabase, workspaceId, { ref: sourceRef, title, occurredAt: conv.date, ownerUserId: owner, error: err?.message })
      .catch(() => {});
    await markMeetingUnread(supabase, workspaceId, sourceRef).catch(() => {});
    throw err;
  }
  if (r.skipped) return { skipped: r.skipped };
  // On a deal that did not close, the reason the buyer gave (GET-1847): a pass of its own, only then.
  // Never fails the read; a model that gives no answer leaves the deal on the rules.
  const loss = await lossReasonOf(supabase, workspaceId, { acc, conv, people, us, ask, competitorNames })
    .catch(err => { console.warn(`[ENGINE_V2] ${workspaceId} ${sourceRef}: loss reason not read: ${err.message}`); return null; });
  if (loss) { r.output.loss_reason = loss.reason; r.usage.loss_reason = loss.usage; }

  must(await supabase.from('engine_v2_runs').insert({ workspace_id: workspaceId, run_label: LIVE_LABEL, kind: 'conversation', source_ref: sourceRef,
    occurred_at: conv.date, title, output: r.output, usage: r.usage }));
  // The conversation card (GET-1270): one record an agent can list, filter, then open. Never fails the read.
  await writeConversationCard(supabase, workspaceId, { ref: sourceRef, title, occurredAt: conv.date, ownerUserId: owner, output: r.output })
    .catch(err => console.warn(`[ENGINE_V2] ${workspaceId} ${sourceRef}: conversation card not written: ${err.message}`));
  // Its words, in passages an agent can search (GET-1272). Never fails the read.
  await writeConversationPassages(supabase, workspaceId, sourceRef, text)
    .catch(err => console.warn(`[ENGINE_V2] ${workspaceId} ${sourceRef}: passages not written: ${err.message}`));
  if (r.account.entity_id) {
    must(await supabase.from('engine_v2_runs').insert({ workspace_id: workspaceId, run_label: LIVE_LABEL, kind: 'account', entity_id: r.account.entity_id,
      occurred_at: conv.date, title: r.account.name, output: r.accountOutput, usage: { account: r.usage.account } }));
  }
  const filed = await fileConversation(supabase, workspaceId, { source_ref: sourceRef, occurred_at: conv.date, title, output: r.output },
    // A forced re-read files again (its earlier facts retired, kept as history); without force a
    // call already filed would be read and paid for, then skipped (GET-1856).
    { label: LIVE_LABEL, known, force: effectiveForce, fileTodos: todoWriter(supabase, workspaceId) });
  if (loss) filed.counts.loss_reasons = await fileLossReasons(supabase, workspaceId, { reason: loss.reason, deals: loss.deals, sourceRef, title, occurredAt: conv.date }).catch(() => 0);
  const linked = await linkCertainMentions(supabase, workspaceId, started).catch(() => 0);
  const factLinks = await linkFacts(supabase, workspaceId, filed.claimIds, names).catch(() => 0);
  // Their themes (GET-1840): each new fact joins the nearest theme of its kind or starts one. Not
  // awaited and never throws: theming never holds up or fails a read. A fact the reader already
  // themed (GET-1845, linked by fileConversation) is skipped here.
  void factThemes.themeClaims(supabase, workspaceId, filed.claimIds);
  // Their summaries, from the facts just filed (GET-1273): the people and companies the facts are on,
  // plus the account the call was read for. Queued; never fails the read.
  await entitiesOf(supabase, workspaceId, filed.claimIds)
    .then(ids => Promise.all([
      queueSummaries(supabase, workspaceId, [...ids, r.account.entity_id]),
      // Their topics (GET-1276): bootstrap on live reads so workspaces don't stay stuck at 0 topics.
      queueTopics(supabase, workspaceId, [...ids], { allowBootstrap: true }),
    ]))
    .catch(err => console.warn(`[ENGINE_V2] ${workspaceId} ${sourceRef}: summaries not queued: ${err.message}`));
  // Stamp Stage C's inferred relationship onto brand-new contacts without ever overwriting a
  // user's manual relationship override (ignoreDuplicates: true, GET-1991).
  await stampInferredContactRelationships(supabase, workspaceId, contactIds, filed.frame?.type ?? null, internal).catch(() => {});
  // Trigger a debounced Brain Learn pass once new facts land so Brain proposals appear minutes after
  // a call instead of waiting for the 04:40 UTC daily cron.
  if (filed.claimIds.length) queueBrainLearn(supabase, workspaceId);
  console.log(`[ENGINE_V2] ${workspaceId} ${sourceRef}: ${JSON.stringify({ ...filed.counts, mentions_linked: linked, fact_links: factLinks, frame: filed.frame?.type ?? null })}`);
  return { filed: filed.counts };
}

const FRAME_TO_GROUP_KEY = Object.freeze({
  sale: 'prospect',
  customer: 'customer',
  partner_planning: 'partner',
  investor: 'investor',
  personal: 'network',
  vendor: 'vendor',
});

/** Auto-stamp inferred relationship from Engine V2's call frame onto contacts with no relationship yet. */
export async function stampInferredContactRelationships(supabase, workspaceId, contactIds, frameType, internalIds = new Set()) {
  const frameKey = String(frameType ?? '').toLowerCase().trim();
  const groupKey = FRAME_TO_GROUP_KEY[frameKey];
  if (!groupKey) return 0;
  const targets = [...new Set((contactIds ?? []).filter((id) => id && !internalIds.has(id)))];
  if (!targets.length) return 0;
  const now = new Date().toISOString();
  const rows = targets.map((contact_id) => ({
    workspace_id: workspaceId,
    contact_id,
    group_key: groupKey,
    status: 'proposed',
    confidence: 0.85,
    evidence: `Inferred from ${frameKey.replace(/_/g, ' ')} call`,
    proposed_at: now,
    set_at: now,
    set_by: null,
  }));
  const { error } = await supabase
    .from('contact_relationships')
    .upsert(rows, { onConflict: 'workspace_id,contact_id', ignoreDuplicates: true });
  if (error) {
    console.warn('[ENGINE_V2] stampInferredContactRelationships failed:', error.message ?? error);
    return 0;
  }
  return rows.length;
}

const brainLearnTimers = new Map();
const BRAIN_LEARN_COALESCE_MS = 2 * 60_000;
function queueBrainLearn(supabase, workspaceId) {
  if (!workspaceId || brainLearnTimers.has(workspaceId)) return;
  const timer = setTimeout(() => {
    brainLearnTimers.delete(workspaceId);
    gtmBrain.learnFromMemory(supabase, workspaceId)
      .then((res) => { if (res?.proposed || res?.merged) console.log(`[ENGINE_V2_BRAIN_LEARN] ${workspaceId}: ${JSON.stringify({ proposed: res.proposed, merged: res.merged })}`); })
      .catch((err) => console.warn(`[ENGINE_V2_BRAIN_LEARN] ${workspaceId}:`, err?.message ?? err));
  }, BRAIN_LEARN_COALESCE_MS);
  timer.unref?.();
  brainLearnTimers.set(workspaceId, timer);
}

/**
 * The deals an account closed without winning (deal_outcomes), with their names where the deal has one. []
 * when there is no account.
 */
export async function lostDealsOf(supabase, workspaceId, accountId) {
  if (!accountId) return [];
  const rows = must(await supabase.from('deal_outcomes').select('deal_id, outcome, closed_at').eq('workspace_id', workspaceId)
    .eq('entity_id', accountId).in('outcome', ['lost', 'no_decision']).not('deal_id', 'is', null).limit(50));
  if (!rows.length) return [];
  const names = new Map(must(await supabase.from('claims').select('entity_id, value').eq('workspace_id', workspaceId)
    .in('entity_id', rows.map(r => r.deal_id)).eq('property', 'name').is('invalid_at', null)).map(c => [c.entity_id, typeof c.value === 'string' ? c.value : c.value?.value ?? null]));
  return rows.map(r => ({ ...r, name: names.get(r.deal_id) ?? null }));
}

/**
 * The loss-reason pass for one live read: null when the conversation is on no deal that did not close
 * near it, else { reason, deals, usage }. The account's deals come from deal_outcomes.
 */
async function lossReasonOf(supabase, workspaceId, { acc, conv, people, us, ask, competitorNames = null }) {
  const deals = lossDealsFor(await lostDealsOf(supabase, workspaceId, acc.entity_id), conv.date);
  if (!deals.length) return null;
  const read = lossReadLines({ content: conv.content, people });
  if (!read) return null;
  const names = Array.isArray(competitorNames)
    ? competitorNames
    : (await gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'competitors' }).catch(() => []))
        .filter(f => f && f.status !== 'archived').map(f => f.title ?? f.name).filter(Boolean);
  const model = models().interpret;
  const { reason, answer } = await readLossReason({ ask, model, ...read, deals, competitorNames: names, ourCompany: us.company, whatWeSell: us.sells, date: conv.date, sourceType: conv.system });
  return { reason, deals, usage: { model: answer?.model ?? model, cost: +(answer?.cost ?? 0).toFixed(4), ms: answer?.ms } };
}

/** The entities a set of claims is on. */
async function entitiesOf(supabase, workspaceId, claimIds) {
  const ids = [...new Set(claimIds ?? [])];
  const out = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    for (const c of must(await supabase.from('claims').select('entity_id').eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 200)))) out.add(c.entity_id);
  }
  return [...out];
}

/** A skip that means the old reader should have the call instead: there is no transcript to read. */
export const v2CannotRead = (r) => r?.skipped === 'no transcript (summary only)' || r?.skipped === 'nothing to read';

// For the one-time loss-reason pass (backfillLossReasons.mjs, GET-1847): the live read's models and who we are.
export { models as engineV2Models, whoWeAre as engineV2WhoWeAre };
