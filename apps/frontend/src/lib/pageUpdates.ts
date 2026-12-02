// How a Wiki page changes (GET-1184), for the Updates column. No imports: node --test runs it as is.

export type PageWriter = { id: string; name: string; mode: "live" | "adds"; enabled: boolean; on: string[]; last_run_at: string | null };

/** What the badge says, and where it goes. Pure. */
export function updatesOf(writers: PageWriter[] | undefined): { state: 'live' | 'off' | 'adds' | 'manual'; label: string; detail: string; href: string | null; lastRun: string | null } {
  const ws = writers ?? [];
  const live = ws.find(w => w.mode === 'live' && w.enabled) ?? null;
  const liveOff = ws.find(w => w.mode === 'live') ?? null;
  const adds = ws.find(w => w.mode === 'adds' && w.enabled) ?? null;
  const on = (w: PageWriter) => w.on.join(', ');
  if (live) return { state: 'live', label: 'Live', detail: on(live), href: `/workflows/${live.id}`, lastRun: live.last_run_at ?? null };
  if (adds) return { state: 'adds', label: `Added to by ${adds.name}`, detail: on(adds), href: `/workflows/${adds.id}`, lastRun: adds.last_run_at ?? null };
  if (liveOff) return { state: 'off', label: 'Live (off)', detail: on(liveOff), href: `/workflows/${liveOff.id}`, lastRun: null };
  return { state: 'manual', label: 'Manual', detail: '', href: null, lastRun: null };
}
