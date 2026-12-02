// What Home shows above the numbers (GET-1137): the next meetings and the newest open tasks.
import { format, isToday, isTomorrow } from "date-fns";

export const AHEAD_ROWS = 5;

type Timed = { when: string };
type Recorded = { recorded_at: string };

/** Meetings still to come, soonest first. */
export function nextMeetings<T extends Timed>(meetings: T[], now = Date.now(), limit = AHEAD_ROWS): T[] {
  return meetings
    .filter((m) => Date.parse(m.when) >= now)
    .sort((a, b) => Date.parse(a.when) - Date.parse(b.when))
    .slice(0, limit);
}

/** Open tasks, newest first. */
export function newestTasks<T extends Recorded>(tasks: T[], limit = AHEAD_ROWS): T[] {
  return [...tasks].sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at)).slice(0, limit);
}

/** "Today, 14:00", "Tomorrow, 09:30" or "Fri, Nov 6, 14:00". */
export function meetingWhen(iso: string): string {
  const d = new Date(iso);
  const clock = format(d, "HH:mm");
  if (isToday(d)) return `Today, ${clock}`;
  if (isTomorrow(d)) return `Tomorrow, ${clock}`;
  return format(d, "EEE, MMM d, HH:mm");
}

type Linked = { company_id?: string | null; entity_id?: string | null };

/** Where a coming meeting opens (GET-1141): its account, else the person, else nowhere. It hasn't
 *  happened yet, so there is no meeting page to show. */
export function meetingHref(m: Linked): string | null {
  if (m.company_id) return `/companies/${encodeURIComponent(m.company_id)}`;
  if (m.entity_id) return `/contacts/${encodeURIComponent(m.entity_id)}`;
  return null;
}
