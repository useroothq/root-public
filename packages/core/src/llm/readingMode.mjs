// Who pays for reading (GET-1289). A workspace reads either on our credits ('hosted', as it always
// did) or on its people's own Claude or ChatGPT plans ('own_plan'). In own-plan mode nothing is read
// on our model: new conversations are filed unread, and each person's runner (`root runner`) reads
// them on their plan. The only way back to our model is the fallback the workspace opted into: when
// every runner has been away for `fallback_after_hours`, hosted reading opens again.

export const READING_MODES = ['hosted', 'own_plan'];
/** A runner seen this recently is online. Its heartbeat comes every 30 seconds. */
export const RUNNER_ONLINE_MS = 2 * 60_000;
export const MAX_FALLBACK_HOURS = 24 * 14;

/** The workspace's reading setting, whatever was stored. Pure. */
export function readingOf(raw) {
  const mode = READING_MODES.includes(raw?.mode) ? raw.mode : 'hosted';
  const h = Number(raw?.fallback_after_hours);
  const fallback_after_hours = Number.isInteger(h) && h >= 1 && h <= MAX_FALLBACK_HOURS ? h : null;
  return { mode, fallback_after_hours };
}

/**
 * May our model read for this workspace, outside a person's own-plan read? Pure.
 * `lastSeenAt`: the newest heartbeat of any runner in the workspace (ms or ISO), or null for never.
 * Returns { allowed, reason }: reason 'own_plan' while the runners are expected to read,
 * 'fallback' when the workspace's opt-in fallback has opened hosted reading.
 */
export function hostedReadAllowed(reading, lastSeenAt, now = Date.now()) {
  const r = readingOf(reading);
  if (r.mode !== 'own_plan') return { allowed: true, reason: null };
  if (r.fallback_after_hours != null) {
    const seen = lastSeenAt == null ? null : (typeof lastSeenAt === 'number' ? lastSeenAt : Date.parse(lastSeenAt));
    // Never seen counts as away since forever: a workspace that opted in still gets read.
    if (seen == null || !Number.isFinite(seen) || now - seen > r.fallback_after_hours * 3_600_000) return { allowed: true, reason: 'fallback' };
  }
  return { allowed: false, reason: 'own_plan' };
}

/** A runner is online when its heartbeat is recent. Pure. */
export function runnerOnline(lastSeenAt, now = Date.now()) {
  const seen = lastSeenAt == null ? NaN : Date.parse(lastSeenAt);
  return Number.isFinite(seen) && now - seen <= RUNNER_ONLINE_MS;
}

/** The workspace's reading setting and its newest runner heartbeat. Throws on a database error. */
export async function loadReading(supabase, workspaceId) {
  const [{ data: ws, error }, { data: runners, error: rErr }] = await Promise.all([
    supabase.from('workspaces').select('reading').eq('id', workspaceId).maybeSingle(),
    supabase.from('own_model_runners').select('last_seen_at').eq('workspace_id', workspaceId).order('last_seen_at', { ascending: false }).limit(1),
  ]);
  if (error) throw error;
  // A database without the runners table yet (an install before this migration) has none.
  const lastSeenAt = rErr ? null : (runners?.[0]?.last_seen_at ?? null);
  return { reading: readingOf(ws?.reading), lastSeenAt };
}
