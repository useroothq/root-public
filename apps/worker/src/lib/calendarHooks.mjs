// What happens after a calendar scan beyond the graph, registered at boot (src/index.mjs): booking
// meeting bots (GET-1095). Until something registers, it does nothing, like lib/meetingHooks.mjs.
const hooks = {
  /** After a scan of one connection: its raw events and the scan's context (loadScanContext). */
  afterScan: async (_supabase, _conn, _items, _ctx) => {},
};

export function registerCalendarHooks(h) {
  Object.assign(hooks, h);
}

export const calendarHooks = hooks;
