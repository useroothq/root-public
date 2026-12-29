// Running a routine.
//
// A scheduled run is not a special kind of agent — it is the SAME agent the user
// talks to on Home, handed the same kind of question, writing into the same kind
// of thread. That's deliberate: a brief the agent produced at 07:00 should be
// something you can reply to at 07:05 and keep pushing on. A scheduled result you
// can't interrogate is just a notification, and notifications get ignored.
//
// So we drain streamAgentTurn (nobody is watching the stream; we only want the
// final answer plus its tool trace) and persist it exactly as a chat turn.

import { dropStoppedRoutines } from '@useroothq/core';
import { getSupabaseClient, runScheduledFlow, flowRunsSteps, beforeMeetingOffset, workflowAiSource } from '@useroothq/core';
import { streamAgentTurn, loadMemberProfile } from './playgroundAgent.mjs';
import { requireUsage } from './meters.mjs';
import { getMeetings } from './calendar.mjs';
import { nextRunAt } from './routineSchedule.mjs';
import { isTeamWorkflow, runTeamWorkflow } from './teamWorkflowRun.mjs';
import { isLinearSyncWorkflow, runLinearSyncWorkflow } from './linearWorkflowTemplate.mjs';

const DAY = 86_400_000;

/**
 * Whether this occurrence runs on the step engine, and with what (runScheduledFlow's options), or
 * null for the chat turn. A canvas flow with steps runs its steps when no meeting pins it. Pure.
 */
export function stepEngineRun(routine, { meeting = null, entityId = null } = {}) {
  if (!meeting && flowRunsSteps(routine)) return {};
  return null;
}

/**
 * What the agent is actually asked. For a meeting routine we pin the call it is about, because
 * "brief me on my next meeting" run at 06:00 for a 07:00 call must brief THAT call — not whatever
 * is next by the time it executes. A meeting prep reads the account through get_context, which
 * carries what the workspace has learned for it (the Intelligence, GET-1042). Pure.
 */
export function routineQuestion(routine, { meeting = null, entityId = null } = {}) {
  if (meeting) {
    return [
      routine.prompt,
      '',
      'The meeting this is about:',
      `  ${meeting.title}`,
      `  starts ${meeting.when}`,
      meeting.with ? `  with ${meeting.with}${meeting.company ? ` (${meeting.company})` : ''}` : '',
      meeting.entity_id ? `  entity id: ${meeting.entity_id}` : '',
      'Read the account with get_context (intent meeting_prep) first: it carries the Intelligence, what this workspace has learned that bears on it (the objection answers that worked, the battlecard for a competitor named on it, why we win and lose). Use it in the brief and cite the point ids you use.',
    ].filter(Boolean).join('\n');
  }
  if (entityId) return `${routine.prompt}\n\n(This is about the account with entity id: ${entityId}. Start with get_account to read its record and memory, then act.)`;
  return routine.prompt;
}

/**
 * Execute one routine occurrence and land the result in a thread.
 *
 * `dedupeKey` identifies the OCCURRENCE (this Monday's slot, that specific call),
 * not the moment — the unique index on it is what makes a double-fire impossible,
 * whether the cause is a worker restart, an overlapping tick, or a calendar re-sync.
 *
 * Returns { status, thread_id } — or { status: 'skipped' } when this occurrence
 * already ran.
 */
export async function runRoutine(routine, { dedupeKey, meeting = null, entityId = null } = {}) {
  // A retired RevBox job (GET-1763) never runs: no run row, no model call.
  if (routine?.revbox_id) return { status: 'skipped', skipped: 'revbox_retired' };
  // Auto-provisioned Linear Reality Sync workflow: runs linearReconcile + Jev with real step traces.
  if (isLinearSyncWorkflow(routine)) return runLinearSyncWorkflow(getSupabaseClient(), routine, { trigger: 'schedule', dedupeKey });
  // An in-app workflow (GET-1438) runs on its own runtime: its model on OpenRouter, usage recorded,
  // the spend cap checked. It claims the occurrence with the same dedupe key.
  if (isTeamWorkflow(routine)) return runTeamWorkflow(routine, { trigger: 'schedule', dedupeKey });
  const supabase = getSupabaseClient();

  // Claim the occurrence FIRST. If another worker (or an earlier tick) already
  // has it, the unique constraint rejects us and we stop here — before spending a
  // model call, not after.
  const { data: run, error: claimErr } = await supabase
    .from('agent_routine_runs')
    .insert({
      routine_id:   routine.id,
      workspace_id: routine.workspace_id,
      dedupe_key:   dedupeKey,
      status:       'running',
      entity_id:    meeting?.entity_id ?? entityId ?? null,
    })
    .select('id')
    .single();

  if (claimErr) {
    if (claimErr.code === '23505') return { status: 'skipped' };   // already ran
    throw claimErr;
  }

  try {
    const question = routineQuestion(routine, { meeting, entityId });

    const memberProfile = routine.user_id
      ? await loadMemberProfile(supabase, routine.workspace_id, routine.user_id).catch(() => null)
      : null;

    // Credit gate — scheduled routines are a full agent entry point; skip the run
    // (don't stream the model) when the team is out of credits, so autopilot cron
    // can't run the agent for free past the wallet / trial cap. Unlimited plans pass.
    const viaSteps = stepEngineRun(routine, { meeting, entityId });
    // A flow whose AI steps run on the owner's own Claude or Codex (GET-1374) spends no credits.
    const ownPlan = !!viaSteps && (await workflowAiSource(supabase, routine.workspace_id).catch(() => 'credits')) === 'own_plan';
    const gate = ownPlan ? { ok: true } : await requireUsage(supabase, routine.workspace_id);
    if (!gate.ok) {
      console.warn(`[routine] skipped "${routine.name}" — out of credits (ws ${routine.workspace_id})`);
      return { skipped: 'out_of_credits' };
    }

    // A canvas flow on a schedule runs its steps (GET-772): read, write, post, in order. Before,
    // it ran one chat turn on its prompt and its Slack or HubSpot steps never ran at all.
    if (viaSteps) {
      const row = await runScheduledFlow(supabase, routine.workspace_id, routine, { runId: run.id, ...viaSteps });
      await supabase.from('agent_routine_runs').update(row).eq('id', run.id);
      return { status: row.status ?? 'ok' };
    }

    let content = '';
    let toolCalls = [];
    for await (const ev of streamAgentTurn({
      supabase,
      workspaceId:  routine.workspace_id,
      history:      [],
      userMessage:  question,
      userId:       routine.user_id ?? null,
      // The routine runs AS its owner: their skill library (a private skill is invisible
      // to a null user, so without this a scheduled run could only reach the built-ins)
      // and their learned preferences. The READ boundary is untouched — see ownerUserId.
      ownerUserId:  routine.user_id ?? null,
      // A routine with no owner belongs to the workspace, so it keeps its writes. One whose owner
      // left still names them, and their missing seat refuses the write.
      systemTurn:   !routine.user_id,
      memberProfile,
      timezone:     routine.timezone || 'UTC',
    })) {
      if (ev.type === 'done') { content = ev.content; toolCalls = ev.toolCalls ?? []; }
    }

    // The thread. Titled for the routine (and the call, when there is one) so the
    // Threads list reads like a diary of what the agent did while you were away.
    //
    // playground_threads.user_id references the internal users.id (same id space
    // as routines and every other workspace object), so the routine's owner id
    // goes straight in — no auth-id translation needed.
    const title = meeting ? `${routine.name}: ${meeting.title}`.slice(0, 120) : routine.name;
    const { data: thread, error: threadErr } = await supabase
      .from('playground_threads')
      .insert({
        workspace_id: routine.workspace_id,
        user_id: routine.user_id ?? null,
        title,
      })
      .select('id')
      .single();
    if (threadErr) throw threadErr;

    // Persist as a normal chat turn: the ask, then the answer with its evidence.
    // This is why a routine result is continuable — it IS a conversation.
    await supabase.from('playground_messages').insert([
      { thread_id: thread.id, role: 'user',      content: question, tool_calls: null },
      { thread_id: thread.id, role: 'assistant', content, tool_calls: toolCalls.length ? toolCalls : null },
    ]);

    await supabase.from('agent_routine_runs')
      .update({ status: 'ok', thread_id: thread.id, finished_at: new Date().toISOString() })
      .eq('id', run.id);

    // Count it as usage, on its own surface. A briefing you didn't have to ask for
    // is still the agent working for you, and Adoption should say so.
    await supabase.from('workspace_system_log').insert({
      workspace_id: routine.workspace_id,
      user_id:      routine.user_id ?? null,
      source:       'schedule',
      event_type:   'routine.run',
      use_case:     meeting ? 'meeting_prep' : null,
      summary:      routine.name,
      metadata:     { routine_id: routine.id, tools: toolCalls.map(t => t.name) },
    }).then(() => {}, () => {});   // never fail a run over its own telemetry

    return { status: 'ok', thread_id: thread.id };
  } catch (err) {
    // A failed run must not consume the occurrence forever.
    //
    // The claim is written BEFORE the work (that's what makes double-firing
    // impossible), which means a run that dies holds a claim on a brief that never
    // happened. Left alone, the ledger would insist that Tuesday's call was already
    // briefed and quietly never brief it — the failure mode where you find out by
    // walking into the meeting cold.
    //
    // So on failure we keep the row (you should be able to see that it broke, and
    // why) but release its claim by making the key unique to this attempt. The next
    // tick is then free to try again, bounded naturally by the trigger window.
    await supabase.from('agent_routine_runs')
      .update({
        status: 'error',
        error: String(err.message ?? err).slice(0, 500),
        dedupe_key: `${dedupeKey}|failed|${run.id}`,
        finished_at: new Date().toISOString(),
      })
      .eq('id', run.id);
    throw err;
  }
}

/**
 * Evaluate a per-account watch's condition against the graph. Deterministic and
 * cheap — reads existing signals, never a model call. Returns whether it's tripped.
 *
 *   quiet_for { days }  — no interaction (an 'event' observation) for N days.
 *   at_time   { at }    — a moment has arrived (e.g. "after their SOC2 review").
 */
async function conditionTripped(supabase, r, now) {
  const c = r.condition || {};
  if (c.kind === 'at_time') {
    return c.at ? new Date(c.at) <= now : false;
  }
  if (c.kind === 'quiet_for') {
    if (!r.entity_id) return false;
    const days = Number(c.days) > 0 ? Number(c.days) : 10;
    const { data } = await supabase
      .from('observations')
      .select('observed_at')
      .eq('workspace_id', r.workspace_id)
      .eq('entity_id', r.entity_id)
      .eq('kind', 'event')
      .order('observed_at', { ascending: false })
      .limit(1);
    const last = data?.[0]?.observed_at;
    if (!last) return false;   // no interactions on record — don't fire into a void
    return (now - new Date(last)) / DAY >= days;
  }
  return false;
}

/**
 * The scheduler tick. Finds everything due and runs it.
 *
 * Called on a cron from the worker, and safe to call from anywhere: every run is
 * claimed through the unique index, so a concurrent tick can't double-fire.
 */
export async function tickRoutines({ now = new Date() } = {}) {
  const supabase = getSupabaseClient();
  const results = { clock: 0, meetings: 0, conditions: 0, skipped: 0, errors: 0 };

  const { data: listed } = await supabase
    .from('agent_routines')
    .select('*')
    .eq('enabled', true);
  // A lapsed trial runs nothing; a personal workflow stops when its owner leaves (GET-1087).
  // A retired RevBox job (GET-1763) is never due.
  const routines = await dropStoppedRoutines(supabase, (listed ?? []).filter(r => !r.revbox_id));

  for (const r of routines) {
    try {
      if (r.trigger_kind === 'clock') {
        // Due when the stored next_run_at has passed. A routine with none yet
        // (freshly created) gets one computed and waits for its slot — creating a
        // routine should never make it fire immediately.
        if (!r.next_run_at) {
          await supabase.from('agent_routines')
            .update({ next_run_at: nextRunAt(r, now)?.toISOString() ?? null })
            .eq('id', r.id);
          continue;
        }
        if (new Date(r.next_run_at) > now) continue;

        // Advance the clock BEFORE running. If the run throws, the routine still
        // moves to its next slot rather than retrying in a hot loop every tick.
        const slot = r.next_run_at;
        await supabase.from('agent_routines')
          .update({ next_run_at: nextRunAt(r, now)?.toISOString() ?? null, last_run_at: now.toISOString() })
          .eq('id', r.id);

        const out = await runRoutine(r, { dedupeKey: `clock|${slot}` });
        out.status === 'skipped' ? results.skipped++ : results.clock++;
      }

      // Before a meeting, as the job's own trigger or one of several (trigger_config.also, GET-873).
      // A clock job never has another trigger (core alsoTriggers ignores one).
      const offsetMin = beforeMeetingOffset(r);
      if (offsetMin != null) {
        // Look ahead exactly as far as the offset. A meeting is due for its brief
        // once we are inside the offset window — i.e. it starts within the next
        // `offset_minutes`. The unique dedupe key (this call, this start time)
        // means we brief each call once and only once, however often we look.
        const offsetMs = offsetMin * 60_000;
        const meetings = await getMeetings(supabase, r.workspace_id, {
          fromDays: 0,
          toDays: Math.ceil(offsetMs / DAY) + 1,
          upcomingOnly: true,
        }).catch(() => []);

        for (const m of meetings) {
          const startsIn = +new Date(m.when) - +now;
          if (startsIn < 0 || startsIn > offsetMs) continue;   // not yet inside the window (or already started)
          const out = await runRoutine(r, {
            dedupeKey: `meeting|${m.entity_id ?? 'none'}|${m.when}`,
            meeting: m,
          });
          out.status === 'skipped' ? results.skipped++ : results.meetings++;
        }
      }

      if (r.trigger_kind === 'condition') {
        // A per-account watch: an account that watches itself. Edge-triggered — it
        // fires on the false→true transition, then holds until the condition clears
        // and re-arms, so a deal that stays quiet doesn't nag every tick.
        const state = r.condition_state || {};
        const tripped = await conditionTripped(supabase, r, now);
        if (tripped && !state.tripped) {
          const firedAt = now.toISOString();
          // Flip the state (and retire a one-shot date watch) BEFORE running, so an
          // overlapping tick can't fire it twice; the run's unique dedupe key is the
          // final backstop.
          const patch = { condition_state: { ...state, tripped: true, fired_at: firedAt }, last_run_at: firedAt };
          if (r.condition?.kind === 'at_time') patch.enabled = false;   // a date fires once
          await supabase.from('agent_routines').update(patch).eq('id', r.id);
          if (r.action?.kind === 'play' && r.action.play && r.entity_id) {
            // Autopilot: the watch hands the account to the engine — a durable multi-step
            // play, not a one-shot draft. Dynamic import to avoid any load-order cycle.
            const { startPlay } = await import('./motion.mjs');
            await startPlay(supabase, {
              workspaceId: r.workspace_id, playKey: r.action.play, entityId: r.entity_id,
              userId: r.user_id, trigger: { via: 'watch', watch_id: r.id },
            }).catch((e) => console.error('[watch→play]', e.message));
            results.conditions++;
          } else {
            const out = await runRoutine(r, { dedupeKey: `condition|${r.id}|${firedAt}`, entityId: r.entity_id });
            out.status === 'skipped' ? results.skipped++ : results.conditions++;
          }
        } else if (!tripped && state.tripped) {
          // The account came back to life; re-arm so a future quiet stretch can fire.
          await supabase.from('agent_routines').update({ condition_state: { ...state, tripped: false } }).eq('id', r.id);
        }
      }
    } catch (err) {
      results.errors++;
      console.error(`[routines] ${r.name} (${r.id}):`, err.message);
    }
  }

  return results;
}
