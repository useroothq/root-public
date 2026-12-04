// Book meeting bots from each calendar scan (GET-1095). calendarSync is the one reader of a calendar
// and it already sees moves and cancellations, so this is a second calendar integration in nothing:
// it reconciles what the scan just read with the workspace's meeting_recordings.
import { recallClient, recallConfig, meetingBotStore, scheduleBots } from '@useroothq/core/features';
import { normalizeCalendarEvent, externalAttendees, emailDomainOf } from '../utils/calendarEvent.mjs';

/** A scan's raw items as scheduleBots() wants them. Pure. */
export function eventsForBots(items, ctx) {
  const events = [];
  const cancelledIds = [];
  for (const raw of items ?? []) {
    if (raw?.status === 'cancelled') {
      if (raw.id) cancelledIds.push(String(raw.id));
      continue;
    }
    const event = normalizeCalendarEvent(raw);
    if (!event) continue;
    const outside = new Set(externalAttendees(event, { ...ctx, ownEmail: ctx.ownEmail || event.selfEmail }).map(a => a.email));
    const organizer = event.organizerEmail;
    events.push({
      ...event,
      externalCount: outside.size,
      organizerIsOurs: !!organizer && (organizer === event.selfEmail || organizer === ctx.ownEmail
        || !!ctx.internal?.has(organizer) || !!ctx.internalDomains?.has(emailDomainOf(organizer))),
      attendeesForBot: event.attendees.map(a => ({ email: a.email, name: a.name, external: outside.has(a.email) })),
    });
  }
  return { events, cancelledIds };
}

export async function bookBotsAfterScan(supabase, conn, items, ctx) {
  const config = recallConfig();
  if (!config) return;
  const store = meetingBotStore(supabase);
  const planAllowed = await store.planAllowed(conn.workspace_id, conn.owner_user_id ?? null);
  const out = await scheduleBots({
    store, client: recallClient(config), planAllowed,
    workspaceId: conn.workspace_id, userId: conn.owner_user_id ?? null, ...eventsForBots(items, ctx),
  });
  if (out.booked || out.moved || out.removed) {
    console.log(`[MEETING_BOT] workspace=${conn.workspace_id}: ${out.booked} booked, ${out.moved} moved, ${out.removed} removed`);
  }
}
