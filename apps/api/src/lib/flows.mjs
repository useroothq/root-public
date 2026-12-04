// Automation flows (GET-523) — what the API accepts as a flow, and how a flow is written
// back into the columns the older runners read.
//
import { monitorConfig } from '@useroothq/core';

// Mirrors apps/frontend/src/lib/flows.ts. The frontend builds; this checks. A flow that gets
// past here is a trigger this table allows and a list of steps of kinds the runner knows,
// each with an object for its settings and nothing larger than a flow has any reason to be.

export const FLOW_TRIGGERS = [
  // conversations
  { key: 'call_ended', family: 'conversations', label: 'When a call ends' },
  { key: 'before_meeting', family: 'conversations', label: 'Before a meeting' },
  { key: 'email_received', family: 'conversations', label: 'When a reply comes in' },
  { key: 'reply_owed', family: 'conversations', label: 'When a reply is owed' },
  { key: 'thread_quiet', family: 'conversations', label: 'When a thread goes quiet' },
  // account signals
  { key: 'account_signal', family: 'signals', label: 'When a signal lands' },
  { key: 'posthog_event', family: 'signals', label: 'When a PostHog event fires' },
  // changes on an account (GET-1179): their own group; same keys
  { key: 'health_changed', family: 'changes', label: 'When account health changes' },
  { key: 'champion_quiet', family: 'changes', label: 'When the champion goes quiet' },
  { key: 'committee_joined', family: 'changes', label: 'When someone joins the committee' },
  { key: 'icp_tier_changed', family: 'changes', label: 'When the ICP tier changes' },
  { key: 'expansion_signal', family: 'changes', label: 'When an expansion signal shows' },
  { key: 'promise_overdue', family: 'changes', label: 'When a promise is overdue' },
  // deals
  { key: 'deal_stage_changed', family: 'deals', label: 'When a deal changes stage' },
  { key: 'deal_closed_won', family: 'deals', label: 'When a deal is won' },
  { key: 'deal_closed_lost', family: 'deals', label: 'When a deal is lost' },
  { key: 'deal_stalled', family: 'deals', label: 'When a deal stalls' },
  { key: 'deal_created', family: 'deals', label: 'When a deal is created' },
  { key: 'hubspot_field_changed', family: 'deals', label: 'When a HubSpot field changes' },
  // the workspace's own records (GET-1213)
  { key: 'record_created', family: 'records', label: 'When a record is created' },
  { key: 'record_field_changed', family: 'records', label: 'When a field changes' },
  // the world outside (GET-1261): a source watched on a cadence, each finding matched to an account
  { key: 'monitor', family: 'monitors', label: 'When a monitor finds something' },
  // other
  { key: 'clock', family: 'other', label: 'On a schedule' },
  { key: 'webhook_in', family: 'other', label: 'When a webhook arrives' },
  { key: 'manual', family: 'other', label: 'When I run it' },
];

export const FLOW_TRIGGER_KEYS = new Set(FLOW_TRIGGERS.map(t => t.key));

export const STEP_TYPES = new Set([
  'agent', 'hubspot', 'gmail', 'slack', 'email', 'webhook', 'document', 'only_if', 'wait', 'approval',
  // The workspace's own records (GET-1215).
  'update_record', 'create_record',
  // A monitor's posts, read together, scored and filed (GET-1261).
  'pick_posts',
  // A list of rows saved into a named workspace table, made when missing (GET-1372).
  'save_rows',
  // Root memory opened to the AI step after it, and counted (GET-1375).
  'memory',
  // Outside data, on Root's keys as data credits (GET-1480, core dataSteps.mjs).
  'linkedin_posts', 'linkedin_engagers', 'find_companies', 'company_signals', 'find_people', 'find_email', 'icp_check',
  // A live dashboard in Artifacts, made once from a built-in layout (GET-1376).
  'save_dashboard',
]);
/** Steps only the system writes: never offered on the public API, never accepted from it. */
export const INTERNAL_STEP_TYPES = new Set();

/**
 * Step types the engine's extension adds (GET-868, GET-874, GET-910): a flow may hold them, and they
 * are internal: only the system writes them. Cloud registers its own at boot (hosted/index.mjs).
 */
export function registerInternalStepTypes(types) {
  for (const t of types) { STEP_TYPES.add(t); INTERNAL_STEP_TYPES.add(t); }
}

const MAX_STEPS = 20;
const MAX_MAPPINGS = 60;
const MAX_FLOW_BYTES = 60_000;

/**
 * Check a flow. Returns { ok: true, steps, triggerConfig } or { ok: false, error, message }.
 * `when` has been checked against FLOW_TRIGGER_KEYS by the caller.
 */
export function checkFlow({ when, steps, trigger_config: triggerConfig }) {
  // A webhook workflow is whole without steps: its trigger makes the record (GET-1238).
  if (when === 'webhook_in' && (steps === undefined || (Array.isArray(steps) && !steps.length))) steps = [];
  else if (!Array.isArray(steps) || !steps.length) {
    return { ok: false, error: 'no_steps', message: 'Add at least one step.' };
  }
  if (steps.length > MAX_STEPS) {
    return { ok: false, error: 'too_many_steps', message: `A flow holds up to ${MAX_STEPS} steps.` };
  }
  const ids = new Set();
  const clean = [];
  for (const s of steps) {
    if (!s || typeof s !== 'object') return { ok: false, error: 'bad_step' };
    const id = String(s.id ?? '').slice(0, 40);
    if (!id || ids.has(id)) return { ok: false, error: 'bad_step_id' };
    if (!STEP_TYPES.has(s.type)) return { ok: false, error: 'unknown_step', step: s.type };
    const config = s.config && typeof s.config === 'object' && !Array.isArray(s.config) ? s.config : {};
    ids.add(id);
    clean.push({ id, type: s.type, config });
  }
  let tc = triggerConfig && typeof triggerConfig === 'object' && !Array.isArray(triggerConfig) ? { ...triggerConfig } : {};
  // A monitor's settings (GET-1261), cleaned: source, keywords, subreddits, accounts, cadence. A half
  // set one still saves (the editor says what is missing); the runner skips it until it is whole.
  if (when === 'monitor') tc = monitorConfig(tc);
  // A clock's schedule (GET-1370): checked here so a bad one is a clear 400, not a database error.
  if (when === 'clock') {
    const sched = clockSchedule(tc);
    if (sched.error) return { ok: false, error: 'bad_schedule', message: sched.error };
    tc = sched.tc;
  }
  // A webhook's field mapping (GET-1212): [{ field, path }], strings only, at most MAX_MAPPINGS.
  if ('mapping' in tc) {
    if (!Array.isArray(tc.mapping)) return { ok: false, error: 'bad_mapping', message: 'The field mapping must be a list.' };
    tc.mapping = tc.mapping.filter(m => m && typeof m === 'object' && typeof m.field === 'string' && m.field)
      .slice(0, MAX_MAPPINGS).map(m => ({ field: m.field.slice(0, 80), path: String(m.path ?? '').slice(0, 200), ...(typeof m.label === 'string' ? { label: m.label.slice(0, 80) } : {}) }));
  }
  if (JSON.stringify({ clean, tc }).length > MAX_FLOW_BYTES) {
    return { ok: false, error: 'flow_too_large', message: 'That flow is larger than a flow should be.' };
  }
  return { ok: true, steps: clean, triggerConfig: tc };
}

const CLOCK_FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Is this an IANA time zone this server knows ("Europe/Berlin")? Pure. */
export function isTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }); return true; } catch { return false; }
}

/**
 * A clock trigger's settings, checked: { frequency: daily | weekly | monthly | quarterly, at: 'HH:MM',
 * timezone?: IANA zone, day_of_week?: 0-6 or a day's name (weekly), day_of_month?: 1-28 (monthly,
 * quarterly) }. -> { tc } with them normalised, or { error }. Pure.
 */
export function clockSchedule(tc = {}) {
  const out = { ...tc };
  // Left blank is left unset: the defaults apply (daily, 08:00, the routine's zone).
  for (const k of ['frequency', 'at', 'timezone', 'day_of_week', 'day_of_month']) if (out[k] === '' || out[k] === null) delete out[k];
  if (out.frequency != null) {
    const f = String(out.frequency).trim().toLowerCase();
    if (!CLOCK_FREQUENCIES.includes(f)) return { error: `frequency must be one of ${CLOCK_FREQUENCIES.join(', ')}.` };
    out.frequency = f;
  }
  if (out.at != null) {
    const m = String(out.at).trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
    if (!m) return { error: 'at must be a time of day, HH:MM (24-hour).' };
    out.at = `${m[1].padStart(2, '0')}:${m[2]}`;
  }
  if (out.timezone != null) {
    if (!isTimeZone(out.timezone)) return { error: 'timezone must be an IANA time zone, like Europe/Berlin or America/New_York.' };
    out.timezone = String(out.timezone).trim();
  }
  if (out.day_of_week != null) {
    const raw = String(out.day_of_week).trim().toLowerCase();
    const n = /^\d$/.test(raw) ? Number(raw) : WEEKDAYS.findIndex(d => d === raw || d.slice(0, 3) === raw);
    if (!(n >= 0 && n <= 6)) return { error: 'day_of_week must be 0-6 (0 is Sunday) or a day name.' };
    out.day_of_week = n;
  }
  if (out.day_of_month != null) {
    const n = Number(out.day_of_month);
    if (!Number.isInteger(n) || n < 1 || n > 28) return { error: 'day_of_month must be 1-28.' };
    out.day_of_month = n;
  }
  return { tc: out };
}

/**
 * The legacy columns for a flow's trigger: trigger_kind and the schedule shape the table's
 * constraint demands (a clock carries a frequency and an hour, a before-meeting its offset,
 * everything else neither).
 */
export function scheduleColumns(when, tc) {
  return {
    trigger_kind: when,
    frequency: when === 'clock' ? String(tc.frequency ?? 'daily') : null,
    at_time: when === 'clock' ? String(tc.at ?? '08:00') : null,
    offset_minutes: when === 'before_meeting' ? (Number(tc.offset) || 30) : null,
    tools: Array.isArray(tc.tools) && tc.tools.length ? tc.tools.map(String) : null,
    // A monitor (GET-1261) runs on the next tick after a save: watching starts now, with the new settings.
    ...(when === 'monitor' ? { next_run_at: null } : {}),
    // A clock's zone and day (GET-1370), when set; its next slot is worked out again on the next tick.
    ...(when === 'clock' ? {
      next_run_at: null,
      ...(isTimeZone(tc.timezone) ? { timezone: String(tc.timezone).trim() } : {}),
      ...(Number.isInteger(tc.day_of_week) ? { day_of_week: tc.day_of_week } : {}),
      ...(Number.isInteger(tc.day_of_month) ? { day_of_month: tc.day_of_month } : {}),
    } : {}),
  };
}

/**
 * The first delivery step as the legacy destination, so a simple flow (agent → Slack) still
 * lands where it says under the runner that reads `destination`.
 */
export function destinationColumns(steps) {
  const s = steps.find(x => x.type === 'slack' || x.type === 'email' || x.type === 'webhook');
  if (!s) return { destination: 'none', destination_target: null };
  if (s.type === 'slack') return { destination: 'slack', destination_target: String(s.config.channel ?? '').trim() || null };
  if (s.type === 'webhook') return { destination: 'webhook', destination_target: String(s.config.url ?? '').trim() || null };
  const to = [s.config.to, s.config.cc].map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
  return { destination: 'email', destination_target: to || null };
}

/**
 * True when a write failed because a migration has not run on this database: the flows columns, or
 * a trigger the trigger_kind check does not list yet (the record triggers, 2026_11_08_workflows_on_records.sql).
 */
export function isMissingFlowColumn(error) {
  const m = String(error?.message ?? '');
  if (/agent_routines_trigger_kind_check/.test(m)) return true;
  return /steps|trigger_config/.test(m) && /column|schema cache/i.test(m);
}
