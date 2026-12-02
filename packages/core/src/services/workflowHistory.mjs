// The history check (GET-1381): before the win/loss job judges a deal, how far back does memory go
// for its account? A deal that ran nine months, whose account memory starts last month, would be
// filed "Not enough evidence" when the evidence simply hasn't been read yet. So the memory step
// compares the account's first conversation on file with the day the deal opened, and when memory is
// shorter it starts reading the missing months for that account and holds the deal back ("Reading
// history"); a later run judges it once the read is done.
//
// It reuses the existing history read, never a new pipeline: a contact_enrichment_jobs row for the
// account's people with window_days reaching back to the deal's start. On the owner's own plan
// (workflow_ai_source own_plan) it is an own-plan job (status own_model_pending, state.own_model),
// which the worker's ownBackfillJobs starts and `root runner` answers: the enricher files the
// window's email and calls for those people (enrichContactHistory, ownPlan), then reads them. On
// credits it is a hosted job (status pending) for those people, the same shape a CSV import enqueues:
// filed and read by contactEnrichmentJobs on the month's credits, under the usual credit gate.
//
// Each job carries state.workflow_history { account_ids, since, routine_id }, so the next run knows a
// read is under way (still "Reading history") or done (judge it with what is there, never ask again).

/** Grace: memory starting this many days after the deal opened still counts as covering it. */
export const HISTORY_GRACE_DAYS = 14;
/** The furthest back one history read reaches. */
export const HISTORY_MAX_DAYS = 730;
/** History reads one run may start, so one quarter's backlog doesn't queue a hundred jobs. */
export const HISTORY_READS_PER_RUN = 10;

const DAY = 86_400_000;
const OPEN = ['pending', 'running', 'own_model_pending', 'own_model_running', 'paused_own_model', 'paused_no_credits', 'paused_provider'];

/**
 * Does memory cover the deal? `first`: the account's first conversation on file (null: none);
 * `opened`: when the deal opened (null: unknown, so it can't be judged short). -> { short, days } with
 * `days` the window a read needs to reach the deal's start. Pure.
 */
export function historyGap({ first = null, opened = null, closed = null, now = Date.now() } = {}) {
  const start = Date.parse(String(opened ?? ''));
  if (!Number.isFinite(start)) return { short: false, days: 0 };
  const f = Date.parse(String(first ?? ''));
  const covered = Number.isFinite(f) && f <= start + HISTORY_GRACE_DAYS * DAY;
  if (covered) return { short: false, days: 0 };
  // A deal that opened and closed inside the last few days has nothing older to read.
  const end = Date.parse(String(closed ?? '')) || now;
  if (end - start < HISTORY_GRACE_DAYS * DAY && Number.isFinite(f)) return { short: false, days: 0 };
  return { short: true, days: Math.min(HISTORY_MAX_DAYS, Math.ceil((now - start) / DAY) + HISTORY_GRACE_DAYS) };
}

/**
 * Where an account's history read stands, from the jobs that name it: 'reading' (one is open),
 * 'read' (one finished that reached back far enough, or any finished: it read what there is), or
 * 'none'. Pure.
 */
export function historyReadOf(jobs = [], accountId) {
  const mine = (jobs ?? []).filter(j => (j.state?.workflow_history?.account_ids ?? []).includes(accountId));
  if (mine.some(j => OPEN.includes(j.status))) return 'reading';
  if (mine.some(j => j.status === 'done' || j.done === true)) return 'read';
  return 'none';
}

/** The workflow history reads in this workspace, newest first. */
export async function historyReads(supabase, workspaceId) {
  const { data, error } = await supabase.from('contact_enrichment_jobs').select('job_id, status, done, state, created_at')
    .eq('workspace_id', workspaceId).eq('state->>reason', 'workflow_history').order('created_at', { ascending: false }).limit(200);
  if (error) return [];
  return data ?? [];
}

/**
 * Start reading an account's history back to the deal's start. -> { job_id } | { error }. `ownPlan`
 * and `ownerUserId` decide whose plan reads it (see the top of this file).
 */
export async function startHistoryRead(supabase, workspaceId, { accountId, days, ownPlan = false, ownerUserId = null, routineId = null, now = Date.now() }) {
  const { data: people } = await supabase.from('contacts')
    .select('id, email, first_name, last_name, company, company_id, linkedin_url, linkedin_member_id')
    .eq('workspace_id', workspaceId).eq('company_id', accountId).not('email', 'is', null).limit(50);
  const contacts = (people ?? []).filter(c => c.email).map(c => ({
    id: c.id, email: String(c.email).toLowerCase().trim(), first_name: c.first_name || null, last_name: c.last_name || null,
    company: c.company || null, company_id: c.company_id || null, linkedin_url: c.linkedin_url || null, linkedin_member_id: c.linkedin_member_id || null,
  }));
  if (!contacts.length) return { error: 'no_people' };
  const { randomUUID } = await import('node:crypto');
  const job_id = randomUUID();
  const at = new Date(now).toISOString();
  const own = ownPlan && ownerUserId;
  const workflow_history = { account_ids: [accountId], since: new Date(now - days * DAY).toISOString().slice(0, 10), routine_id: routineId };
  const { error } = await supabase.from('contact_enrichment_jobs').insert({
    job_id, workspace_id: workspaceId, contacts, contact_ids: contacts.map(c => c.id), window_days: days, phase: 'deep',
    status: own ? 'own_model_pending' : 'pending',
    state: own
      ? { reason: 'workflow_history', workflow_history, owner_user_id: ownerUserId, confirmed_window_days: days, confirm: 'yes', own_model: { owner_user_id: ownerUserId, started_at: at } }
      : { reason: 'workflow_history', workflow_history, ...(ownerUserId ? { owner_user_id: ownerUserId } : {}) },
  });
  if (error) return { error: error.message };
  return { job_id };
}
