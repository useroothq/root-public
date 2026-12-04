// The payoff of onboarding: the two reports, as documents.
//
// The backfill finishes and, for the first time, this workspace holds every call, email and
// deal in one graph. That is the moment the operator should see what they have never been able
// to see — and until now it arrived as an EMAIL from a worker service, written by a different
// code path than the plugin's, with a different idea of what a revenue report is.
//
// Now the agent writes them, with the same skills the plugin runs, into a real thread the
// operator can reply to. Each lands as a document in the dock: openable, citable, and still
// there next week.
//
//   Revenue report — the retrospective: what happened, what stood out, what nobody was tracking.
//   Win/loss      — the dedicated read on closed deals. The revenue report carries the SHAPE of
//                   the outcomes and points here; this is the analysis.
//
// Headless, exactly like a scheduled routine: drain streamAgentTurn, persist the turn as a
// normal conversation. Nobody is watching the stream; we only want what it produced.

import { getSupabaseClient } from '@useroothq/core';
import { streamAgentTurn, loadMemberProfile } from './playgroundAgent.mjs';
import { requireUsage } from './meters.mjs';

// FOR NOW these runs get GLM 5.2 (Bennet, 2026-09-14, GET-242): the Anthropic credit has been
// empty since 09-12, so an Opus report could not run at all, and Opus costs ~$5–8 per admin seat
// against ~$0.30 on GLM 5.2. The reasoning below is why Opus was chosen; switch REPORT_MODEL back
// to 'claude-opus-4-8' once the credit is restored and the quality gap is worth the price.
//
// Originally: these two runs got OPUS, not the workspace default.
//
// A brief is a read of one account; these reconstruct six months across the whole book, hold
// the live pipeline against the shape of past wins, and split losses into controllable versus
// structural versus no-decision. That is reasoning over hundreds of records where the finding
// IS the product — the one place where the cheaper model produces a report that looks right and
// says nothing. It runs twice per workspace, at onboarding, so the cost is bounded and the
// moment is the one that decides whether they believe the tool.
const REPORT_MODEL = 'glm-5.2';
const REPORT_MAX_TURNS = 18;
// Ten sections of typed blocks is a large single tool call — the first real run was cut off
// mid-JSON at 16k and produced no document at all. A report gets room to write itself.
const REPORT_MAX_TOKENS = 48000;

/**
 * What a seat gets when their backfill lands, which is decided by what they could connect.
 *
 * An ADMIN connected the company's CRM, so their backfill reconstructed the whole book —
 * every deal, every owner, every close date — and the reports that read it are about the
 * business. A MEMBER connected their own notetaker and mailbox, so their backfill covers
 * their calls and their threads and nothing else. Handing a rep a "revenue report" built
 * from one seat's meetings would be a report about the company written from a keyhole, and
 * the first number they checked would be wrong.
 */
const MEMBER_REPORTS = [
  {
    key: 'personal-read',
    title: 'Your first read',
    prompt:
      'My backfill just finished — my own calls, emails and meetings. Give me the read on MY '
      + 'accounts as a document: who I am actually working, what moved and what went quiet, '
      + 'anything I said I would send and never did, and where a conversation is waiting on me. '
      + 'This is my seat, not the team — say so if something needs a source I have not '
      + 'connected. Lead with the picture, not the counts.',
  },
];

/** The runs, in order. ONE report (GET-416: win/loss, the market read and the team view are
 *  its sections 05, 07 and the whole-book read), then the ICP rewrite that reads it. */
const ADMIN_REPORTS = [
  {
    key: 'revenue-report',
    title: 'Revenue report',
    prompt:
      'My backfill just finished. Run the revenue-report skill over everything that landed and '
      + 'hand me the report as one document. This is the first time I am seeing all of it in one '
      + 'place, so lead with the picture, not the counts. If there are no closed deals on record, '
      + 'keep section 05 to the counts and say so in one line instead of writing about nothing.',
  },
  {
    key: 'icp-from-deals',
    title: 'ICP, rewritten from your deals',
    // The point of the whole exercise, and the reason win/loss runs before it.
    //
    // Until now the ICP was drafted from their WEBSITE — which is what a company says about
    // itself, i.e. aspiration. It is the honest thing to have on day one, when no deal has
    // closed and there is nothing else to read. It is the wrong thing to keep once six months
    // of outcomes have landed: the accounts that actually bought are the only real evidence of
    // who this product is for, and they routinely disagree with the homepage.
    //
    // So this runs LAST, after win/loss has done the reading, and replaces the draft rather
    // than appending to it. It states its own provenance in the document, because an ICP that
    // does not say where it came from is one nobody can argue with.
    prompt:
      'Now rewrite my ICP from what actually closed, not from my website. Read section 05 of the '
      + 'revenue report you just produced — why deals are lost — and the closed-won accounts behind it: what they have in '
      + 'common that the losses do not — size, segment, the trigger that started it, who '
      + 'championed it, what they were replacing. Then call write_icp with the new version and '
      + 'build_icp_model to rebuild the scoring model on it. '
      + 'Open the ICP by saying where it came from and how much evidence is behind it — '
      + '"drawn from 23 closed-won and 41 closed-lost deals, Mar–Sep" — and if the sample is '
      + 'thin (under about ten closings) say so in the first line and keep the website version\'s '
      + 'claims where the deals do not contradict them. Never invent a pattern from four deals. '
      + 'Do not hand me a document for this one: one short paragraph in the chat saying what '
      + 'changed and why, and what it means for scoring.',
    // Not a document: an ICP already has a home (the vault + the scoring model), and a second
    // copy of it in the docs list is a second thing to keep in step.
    noDocument: true,
  },
];

/** Is this seat an admin — the person who connected the company's sources? */
async function isWorkspaceAdmin(supabase, workspaceId, userId) {
  if (!userId) return true;   // no seat named = the workspace's own run, i.e. the founder's
  const { data } = await supabase
    .from('workspace_members').select('role')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  return ['owner', 'admin', 'founder'].includes(String(data?.role ?? '').toLowerCase());
}

/**
 * Who the reports are for: the member whose backfill this was, else the workspace's founder.
 * A report with no owner has nowhere to live — playground_threads.user_id is the internal id.
 */
async function resolveOwner(supabase, workspaceId, userId) {
  if (userId) return userId;
  const { data: ws } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
  if (!ws?.team_id) return null;
  const { data: founder } = await supabase
    .from('team_members').select('user_id').eq('team_id', ws.team_id).eq('role', 'founder').maybeSingle();
  if (founder?.user_id) return founder.user_id;
  // No founder on the team (the first customer's has three admins and no founder row): the
  // earliest admin or owner is the report's owner. A report with no owner has nowhere to live.
  const { data: admin } = await supabase
    .from('team_members').select('user_id').eq('team_id', ws.team_id).in('role', ['owner', 'admin'])
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  return admin?.user_id ?? null;
}

/** One report: run the agent, persist the thread. Returns the thread id, or null if it produced nothing. */
async function runOne(supabase, { workspaceId, userId, report }) {
  const memberProfile = userId
    ? await loadMemberProfile(supabase, workspaceId, userId).catch(() => null)
    : null;

  let content = '';
  let toolCalls = [];
  for await (const ev of streamAgentTurn({
    supabase,
    workspaceId,
    history: [],
    userMessage: report.prompt,
    userId: userId ?? null,
    // Runs AS the owner: their skill library and their preferences, same as a routine.
    ownerUserId: userId ?? null,
    memberProfile,
    tier: REPORT_MODEL,
    // The report's budget: load_skill, whoami, five payload tools, two metrics, present_document
    // is ten calls with no slack, and the first real run spent its tenth re-calling a payload and
    // never presented. A report is not a chat turn; it gets room (GET-416).
    maxTurns: REPORT_MAX_TURNS,
    maxTokens: REPORT_MAX_TOKENS,
  })) {
    if (ev.type === 'done') { content = ev.content; toolCalls = ev.toolCalls ?? []; }
  }
  if (!content && !toolCalls.length) return null;

  const { data: thread, error } = await supabase
    .from('playground_threads')
    .insert({ workspace_id: workspaceId, user_id: userId ?? null, title: report.title })
    .select('id')
    .single();
  if (error) throw error;

  // A normal chat turn, which is what makes the report continuable: "now draft the follow-up
  // to the three that went dark" works because this IS a conversation, not a generated file.
  await supabase.from('playground_messages').insert([
    { thread_id: thread.id, role: 'user',      content: report.prompt, tool_calls: null },
    { thread_id: thread.id, role: 'assistant', content, tool_calls: toolCalls.length ? toolCalls : null },
  ]);

  return thread.id;
}

/**
 * Write the onboarding reports for a workspace. Idempotent by intent, not by lock: the caller
 * fires it once, when a backfill completes.
 */
export async function generateOnboardingReports(workspaceId, { userId = null } = {}) {
  const supabase = getSupabaseClient();

  const owner = await resolveOwner(supabase, workspaceId, userId);

  // The same gate every agent entry point uses. A report is a full agent run; an out-of-credit
  // workspace shouldn't get two of them for free.
  const gate = await requireUsage(supabase, workspaceId);
  if (!gate.ok) return { skipped: 'out_of_credits' };

  const admin = await isWorkspaceAdmin(supabase, workspaceId, owner);

  // What they ASKED for, if we asked. `onboarding_reports` is written by the agent's
  // queue_reports tool at the end of the welcome conversation:
  //
  //   null  nobody was asked (an older workspace, or a backfill that beat the conversation)
  //         → the role default, which is what this did before the question existed.
  //   []    asked and declined. A real answer. Writing two reports at someone who said no
  //         is worse than never asking, so this path writes nothing.
  //   [...] their picks, filtered to what this seat can honestly produce — a member cannot
  //         be handed a whole-book report built from one seat's meetings, however it was
  //         stored, because the first number they checked would be wrong.
  // A member's picks live on their SEAT; an owner's on the workspace, because an owner is
  // choosing what gets written about the company and a member only about themselves.
  const [{ data: ws }, { data: seat }] = await Promise.all([
    supabase.from('workspaces').select('onboarding_reports').eq('id', workspaceId).maybeSingle(),
    owner
      ? supabase.from('workspace_members').select('onboarding_reports')
          .eq('workspace_id', workspaceId).eq('user_id', owner).maybeSingle()
          .then(r => r, () => ({ data: null }))
      : Promise.resolve({ data: null }),
  ]);
  const stored = admin ? ws?.onboarding_reports : (seat?.onboarding_reports ?? ws?.onboarding_reports);
  const chosen = Array.isArray(stored) ? stored : null;

  const available = admin ? ADMIN_REPORTS : MEMBER_REPORTS;
  let reports = chosen === null
    ? available
    : available.filter(r => chosen.includes(r.key));

  // The ICP rewrite is not something we offer as a choice — it is what the report's win/loss
  // section is FOR. It reads that analysis, so it rides on the report: pick the report and your
  // ICP gets rebuilt from the deals behind it; decline it and the website draft stands. A stored
  // choice of 'win-loss' from before GET-416 means the report.
  const wantsReport = reports.some(r => r.key === 'revenue-report') || (chosen ?? []).includes('win-loss');
  if (wantsReport && !reports.some(r => r.key === 'revenue-report')) reports = [ADMIN_REPORTS[0], ...reports];
  const icpStep = ADMIN_REPORTS.find(r => r.key === 'icp-from-deals');
  if (wantsReport && icpStep && !reports.includes(icpStep)) reports = [...reports, icpStep];
  if (!wantsReport) reports = reports.filter(r => r.key !== 'icp-from-deals');

  if (!reports.length) {
    console.log(`[ONBOARDING_REPORTS] ws=${workspaceId} nothing requested`);
    return { threads: [], skipped: chosen && !chosen.length ? 'declined' : 'nothing_for_this_seat' };
  }

  const threads = [];
  for (const report of reports) {
    try {
      const id = await runOne(supabase, { workspaceId, userId: owner, report });
      if (id) threads.push({ report: report.key, thread_id: id });
    } catch (err) {
      // One report failing must not cost the other. A missing win/loss is a gap; a missing
      // revenue report because win/loss threw is a bug the operator would never understand.
      console.error(`[ONBOARDING_REPORTS] ${report.key} failed:`, err?.message || err);
    }
  }

  await supabase.from('workspace_system_log').insert({
    workspace_id: workspaceId,
    user_id: owner,
    source: 'system',
    event_type: 'onboarding.reports',
    summary: `${threads.length} report${threads.length === 1 ? '' : 's'} written`,
    metadata: { threads, scope: admin ? 'workspace' : 'personal' },
  }).then(() => {}, () => {});

  console.log(`[ONBOARDING_REPORTS] ws=${workspaceId} wrote ${threads.length}`);
  return { threads };
}
