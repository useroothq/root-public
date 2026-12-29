import { importWindow } from '@useroothq/core';
import { randomUUID, createHash } from 'node:crypto';
import { estimateBackfill } from './backfillBudget.mjs';
import { backfillUsageUsd, usageCovers } from './backfillUsage.mjs';
import { workspaceMeters, readingGate } from './meters.mjs';
import { isSelfHosted } from './plans.mjs';

const groups = {
  gmail_oauth:'mail', gmail:'mail', smtp:'mail', google_calendar:'calendar',
  granola:'meetings', fireflies:'meetings', fathom:'meetings', wispr:'meetings', fellow:'meetings',
  cal_com:'scheduling', calendly:'scheduling', slack_personal:'communication', linkedin:'communication',
};
const read = async q => { const { data,error } = await q; if (error) throw error; return data; };
const fail = (message,status=409) => { throw Object.assign(Error(message), { publicMessage:message,status }); };

// Tracks background metadata estimates so slow multi-year mailboxes never hit the 60s reverse-proxy
// timeout or spawn duplicate worker scans. Keyed by `${workspaceId}:${userId}`.
const inflightEstimates = new Map();
const ESTIMATE_ERROR_TTL_MS = 5 * 60_000;
const ESTIMATE_WORKER_TIMEOUT_MS = 300_000;
const ESTIMATE_FAST_WAIT_MS = 8_000;

export function clearEstimateCache() { inflightEstimates.clear(); }

function formatQuoteSummary(quote) {
  const { slackSources, ...summary } = quote.estimate;
  return {
    providers: quote.scope.providers,
    id: quote.id,
    expires: quote.expires_at,
    start: quote.scope.start,
    end: quote.scope.end,
    estimate: summary,
  };
}

export function pricedEstimate(stats) {
  if (!stats || !Array.isArray(stats.unavailable) || stats.unavailable.length ||
    !['emails','threads','meetings','events','bookings','people','conversations'].every(k => Number.isSafeInteger(stats[k]) && stats[k]>=0)
    || stats.threads>stats.emails || (stats.emails>0 && !stats.threads)) return null;
  const { credits } = estimateBackfill({ email_thread:stats.threads + stats.conversations, meeting:stats.meetings });
  const usd = backfillUsageUsd(credits);
  return Number.isFinite(usd) && (credits === 0 || usd > 0) ? { ...stats, usd } : null;
}

export function validQuote(quote, id, scope, now=Date.now()) {
  return !!quote && quote.id === id && Date.parse(quote.expires_at)>now &&
    JSON.stringify(quote.scope.ids) === JSON.stringify(scope.ids) && quote.scope.signature === scope.signature &&
    pricedEstimate(quote.estimate)?.usd === quote.estimate.usd && Number.isFinite(quote.estimate.usd);
}

const identity = c => createHash('sha256').update(JSON.stringify([
  c.id,c.created_at,c.owner_user_id,c.account_email,c.composio_connection_id,c.provider.name
])).digest('hex');

export async function historySelection(db, ws, uid, admin, policy, connections, now = new Date()) {
  const jobs = [];
  for (let offset = 0; ; offset += 500) {
    const page = await read(db.from('contact_enrichment_jobs')
      .select('status,start:state->approved_history->>start,end:state->approved_history->>end,ids:state->approved_history->ids,identities:state->approved_history->identities,failed:state->sync_failed_sources')
      .eq('workspace_id',ws).eq('state->>reason','import_history')
      .order('created_at').order('job_id').range(offset,offset+499));
    jobs.push(...page);
    if (page.length < 500) break;
  }
  // Jobs created before the date was persisted also establish an anchor.
  const window = importWindow(policy.read_from || jobs[0]?.start?.slice(0,10), now);
  const selected = connections.filter(c => {
    if (c.owner_user_id !== uid && !(admin && !c.owner_user_id)) return false;
    const provider = c.provider?.name;
    if (!groups[provider] || policy[groups[provider]] === false) return false;
    const source = provider === 'gmail_oauth' ? 'gmail' : provider;
    return !jobs.some(j => j.status === 'done' && j.ids?.includes(c.id) &&
      !j.failed?.includes(source) && !j.failed?.includes(provider) &&
      Date.parse(j.start) <= Date.parse(window.start) &&
      (!c.created_at || Date.parse(c.created_at) <= Date.parse(j.end)) &&
      (!j.identities || j.identities[c.id] === identity(c)));
  });
  return {window,selected};
}

async function scopeFor(db, ws, uid) {
  const member = await read(db.from('workspace_members').select('role').eq('workspace_id',ws).eq('user_id',uid).maybeSingle());
  if (!member) fail('Workspace membership required.',403);
  const admin = ['admin','owner'].includes(member.role);
  const policy = await read(db.from('import_history_settings').select('*').eq('workspace_id',ws).maybeSingle()) ?? {};
  const connections = await read(db.from('workflow_provider_connections')
    .select('id,owner_user_id,created_at,account_email,composio_connection_id,provider:workflow_providers(name)')
    .eq('workspace_id',ws).eq('is_verified',true).order('id'));
  const now = new Date();
  const {window,selected} = await historySelection(db,ws,uid,admin,policy,connections,now);
  const ids = selected.map(c=>c.id);
  const rel = await read(db.from('relationship_imports').select('status,requested_at').eq('workspace_id',ws).eq('user_id',uid).maybeSingle());
  const relationshipIds = rel?.status === 'selected' ? connections.filter(c=>c.owner_user_id === uid && ['gmail_oauth','google_calendar'].includes(c.provider?.name)).map(c=>c.id) : [];
  const signature = JSON.stringify([window,admin,relationshipIds,rel?.requested_at,rel?.status,Object.keys(groups).map(k=>policy[groups[k]] !== false),policy.read_from,
    selected.map(identity)]);
  return {ids,relationshipIds,signature,admin,readFrom:window.readFrom,
    start:new Date(window.start).toISOString(),end:now.toISOString(),
    identities:Object.fromEntries(selected.map(c=>[c.id,identity(c)])),providers:selected.map(c=>c.provider.name)};
}

export async function currentEstimateState(db, ws, uid, { now = Date.now() } = {}) {
  const scope = await scopeFor(db, ws, uid);
  if (!scope.ids.length && !scope.relationshipIds.length) {
    return { quote: null, estimating: false, estimateError: null, estimateProgress: null };
  }
  const cacheKey = `${ws}:${uid}`;
  const entry = inflightEstimates.get(cacheKey);
  if (entry && entry.signature === scope.signature && entry.status === 'running') {
    return { quote: null, estimating: true, estimateError: null, estimateProgress: entry.progress ?? null };
  }
  const stored = await read(db.from('history_quotes').select('*').match({ workspace_id: ws, user_id: uid }).maybeSingle());
  if (stored && validQuote(stored, stored.id, scope, now)) {
    if (entry && entry.signature === scope.signature) inflightEstimates.delete(cacheKey);
    return { quote: formatQuoteSummary(stored), estimating: false, estimateError: null, estimateProgress: null };
  }
  if (entry && entry.signature === scope.signature && entry.status === 'failed' && now - entry.finishedAt < ESTIMATE_ERROR_TTL_MS) {
    return { quote: null, estimating: false, estimateError: entry.error, estimateProgress: null };
  }
  return { quote: null, estimating: false, estimateError: null, estimateProgress: null };
}

export async function historyAction(db, ws, uid, action, id, { waitMs = ESTIMATE_FAST_WAIT_MS, fetchImpl = fetch } = {}) {
  if (!ws || !uid || typeof ws!=='string') fail('Sign in to select a workspace.',400);
  const key = {workspace_id:ws,user_id:uid};
  const scope = await scopeFor(db,ws,uid);
  if (!scope.ids.length && !scope.relationshipIds.length) fail('No new history selected. Connect a source or adjust the date.');
  if (action === 'estimate') {
    const url = process.env.ROOT_WORKER_URL;
    if (!url || !process.env.WORKER_SECRET) fail('The estimate service is unavailable.',503);
    const cacheKey = `${ws}:${uid}`;
    let entry = inflightEstimates.get(cacheKey);
    if (!entry || entry.signature !== scope.signature || entry.status !== 'running') {
      const connIds = [...new Set([...scope.ids, ...scope.relationshipIds])];
      const providerById = new Map(scope.ids.map((cid, i) => [cid, scope.providers[i] ?? 'source']));
      const pendingLabels = connIds.map(cid => providerById.get(cid) ?? 'relationships');
      const progress = {
        done: 0,
        total: connIds.length,
        pct: 0,
        completed: [],
        pending: [...pendingLabels],
        counts: { emails: 0, threads: 0, meetings: 0, events: 0, bookings: 0, conversations: 0, people: 0 },
      };
      const work = (async () => {
        try {
          const merged = {
            emails: 0, threads: 0, events: 0, meetings: 0, bookings: 0, conversations: 0, people: 0,
            slackSources: [], unavailable: [],
            ...(scope.relationshipIds.length ? { relationshipEmails: 0, relationshipMeetings: 0 } : {}),
          };
          const endpoint = url.replace(/\/+$/, '') + '/internal/history-estimate';
          await Promise.all(connIds.map(async (cid) => {
            const label = providerById.get(cid) ?? 'relationships';
            const subIds = scope.ids.includes(cid) ? [cid] : [];
            const subRel = scope.relationshipIds.includes(cid) ? [cid] : [];
            const response = await fetchImpl(endpoint, {
              method: 'POST', signal: AbortSignal.timeout(ESTIMATE_WORKER_TIMEOUT_MS),
              headers: { 'content-type': 'application/json', 'x-worker-secret': process.env.WORKER_SECRET },
              body: JSON.stringify({ workspaceId: ws, ids: subIds, relationshipIds: subRel, start: scope.start, end: scope.end }),
            });
            if (!response.ok) fail('The sources could not be counted. Try again.', 503);
            const part = await response.json();
            for (const k of ['emails', 'threads', 'events', 'meetings', 'bookings', 'conversations', 'people']) {
              merged[k] += Number(part?.[k] || 0);
              progress.counts[k] = merged[k];
            }
            if (Array.isArray(part?.slackSources)) merged.slackSources.push(...part.slackSources);
            if (Array.isArray(part?.unavailable)) merged.unavailable.push(...part.unavailable);
            if (scope.relationshipIds.length) {
              merged.relationshipEmails += Number(part?.relationshipEmails || 0);
              merged.relationshipMeetings += Number(part?.relationshipMeetings || 0);
            }
            progress.done += 1;
            progress.pct = Math.round((progress.done / Math.max(1, progress.total)) * 100);
            progress.completed.push(label);
            const idx = progress.pending.indexOf(label);
            if (idx >= 0) progress.pending.splice(idx, 1);
          }));
          if (merged.unavailable.length) fail('No complete estimate for '+merged.unavailable.join(', ')+'. Retry or turn off that category. Nothing was imported.');
          const estimate = pricedEstimate(merged);
          if (!estimate) fail('Incomplete count or price. Nothing was imported.');
          const quote = {...key,id:randomUUID(),scope,estimate,expires_at:new Date(Date.now()+15*60000).toISOString()};
          await read(db.from('history_quotes').upsert(quote));
          if (inflightEstimates.get(cacheKey)?.promise === work) inflightEstimates.delete(cacheKey);
          return formatQuoteSummary(quote);
        } catch (err) {
          const message = err?.publicMessage || (err?.name === 'TimeoutError'
            ? 'Counting took too long. Try a shorter date range or turn off five-year relationships.'
            : 'The sources could not be counted. Try again.');
          console.error(`[import-estimate] ws=${ws} failed:`, err?.message || err);
          if (inflightEstimates.get(cacheKey)?.promise === work) {
            inflightEstimates.set(cacheKey, { signature: scope.signature, status: 'failed', finishedAt: Date.now(), error: message });
          }
          throw Object.assign(Error(message), { publicMessage: message, status: err?.status || 503 });
        }
      })();
      // Prevent unhandled rejection if the request already returned 202 before work settled.
      work.catch(() => {});
      entry = { signature: scope.signature, status: 'running', startedAt: Date.now(), promise: work, progress };
      inflightEstimates.set(cacheKey, entry);
    }
    const sentinel = Symbol('pending');
    let timer;
    try {
      const result = await Promise.race([
        entry.promise,
        new Promise((resolve) => { timer = setTimeout(() => resolve(sentinel), Math.max(0, waitMs)); }),
      ]);
      if (result === sentinel) return { status: 'estimating', providers: scope.providers, progress: entry.progress };
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
  if (action !== 'start') fail('Unknown action.',400);
  const quote=await read(db.from('history_quotes').select('*').match(key).maybeSingle());
  if (!validQuote(quote,id,scope)) fail('Settings changed or the estimate expired. Estimate again.');
  const {estimate,scope:approved}=quote;
  const active = await read(db.from('contact_enrichment_jobs').select('job_id')
    .eq('workspace_id',ws).eq('state->>owner_user_id',uid).eq('state->>reason','import_history')
    .in('status',['pending','running']).limit(1));
  if (active.length && active[0].job_id !== id) fail('An import is already running.');
  if (scope.relationshipIds.length && (!Number.isInteger(estimate.relationshipEmails) || !Number.isInteger(estimate.relationshipMeetings))) fail('Missing relationship estimate.');
  const hasHistory=estimate.emails+estimate.events+estimate.meetings+estimate.bookings+estimate.conversations>0;
  if (!hasHistory && !scope.relationshipIds.length) fail('No history to import.');
  const meters=await workspaceMeters(db,ws,{fresh:true});
  if (!meters && !isSelfHosted()) fail('Usage could not be verified.',503);
  if (!readingGate(meters).allowed || !usageCovers(meters,estimate.usd).ok) fail('Your plan or remaining usage does not cover this estimate. Check Billing.',402);
  // Only a confirmed import fixes the default. Never overwrite an admin edit.
  await read(db.from('import_history_settings').upsert({workspace_id:ws,read_from:approved.readFrom},{ignoreDuplicates:true}));
  await read(db.from('import_history_settings').update({read_from:approved.readFrom}).eq('workspace_id',ws).is('read_from',null));
  const startRelationships = async () => {
    if (scope.relationshipIds.length) await read(db.from('relationship_imports').update({status:'pending',connection_ids:scope.relationshipIds})
      .match({...key,status:'selected'}));
  };
  if (!hasHistory) { await startRelationships(); return {jobId:id}; }
  const contacts=await read(db.from('contacts').select('id,email,first_name,last_name,company,company_id')
    .eq('workspace_id',ws).not('email','is',null).order('last_activity_at',{ascending:false,nullsFirst:false}).limit(2000));
  const days=Math.max(1,Math.ceil((Date.parse(approved.end)-Date.parse(approved.start))/86400000));
  const state={reason:'import_history',owner_user_id:uid,started_at:new Date().toISOString(),source:'usage',
    usage_estimate_usd:estimate.usd,confirmed_window_days:days,
    approved_history:{ids:approved.ids,identities:approved.identities,providers:approved.providers,start:approved.start,end:approved.end,estimate,admin:scope.admin}};
  const {error}=await db.from('contact_enrichment_jobs').insert({job_id:id,workspace_id:ws,contacts,
    contact_ids:contacts.map(c=>c.id),window_days:days,status:'pending',state});
  if (error && error.code !== '23505') throw error;
  await startRelationships();
  return {jobId:id};
}
