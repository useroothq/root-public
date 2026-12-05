// Notification preferences (GET-636). Pure, so the plan rules and the channel mapping can be
// pinned by `node --test`. The stored shape is unchanged: `daily_digest` plus one
// `{ email, app }` per key, saved per member per workspace by PATCH /api/me/notification-prefs.
//
// Emailed to the address the member signed up with, from these same keys: the API-plan alerts
// (apps/api/src/lib/apiNotifications.mjs), the daily digest and account signals
// (apps/api/src/lib/memberNotifications.mjs). Sync failures go to Slack. The rest are saved
// now and applied as each channel ships.

export const NOTIF_ROWS: { key: string; label: string; desc: string }[] = [
  { key: "revenue_report",   label: "Weekly Revenue Report", desc: "The accounts you should reach out to this week." },
  { key: "account_signals",  label: "Signals",               desc: "A tracked account shows buying intent or goes quiet." },
  { key: "mentions",         label: "Mentions & replies",    desc: "Someone @mentions you, or replies to your comment." },
  { key: "task_assignments", label: "Task assignments",      desc: "You're assigned a task." },
  { key: "sync_failures",    label: "Sync failures",         desc: "A connected integration stops syncing." },
];

// The one balance a customer sees (GET-1799): conversations, at 80% and when reading pauses. On
// every plan with a conversation limit. Usage dollars and data credits are never an alert row.
export const BALANCE_ALERT_ROWS: { key: string; label: string; desc: string }[] = [
  { key: "conversations_low", label: "Conversations running low", desc: "You've read 80% of this month's conversations, or reading has paused." },
];

// Only on the API plan: it is the plan with keys and webhooks.
export const API_ALERT_ROWS: { key: string; label: string; desc: string }[] = [
  { key: "webhook_failures", label: "Webhook failures",      desc: "Your endpoint keeps returning errors." },
  ...BALANCE_ALERT_ROWS,
];
const API_ALERT_KEYS = API_ALERT_ROWS.map((r) => r.key);

// The API plan has no tasks, no comments and no revenue report.
export const API_NOTIF_KEYS = ["account_signals", "sync_failures", ...API_ALERT_KEYS];

export type NotifChannels = { email: boolean; app: boolean };
export type NotifPrefs = { daily_digest: boolean } & Record<string, boolean | NotifChannels>;

/** Rows off for a member who never saved anything (the api sends nothing for them unset). */
const OFF_BY_DEFAULT = ["account_signals"];
/** Alerts on, for a member who never saved anything, for the workspace's owners only. */
const OWNERS_ONLY = ["conversations_low"];

/**
 * What a member who never saved anything sees. Webhook failures are on for owners and admins and
 * off for everyone else; conversations running low is on for owners. That is what the api sends to
 * a member with nothing stored.
 */
export function defaultNotifPrefs({ admin = true, owner = admin }: { admin?: boolean; owner?: boolean } = {}): NotifPrefs {
  // The digest and account signals are emails nobody asked for yet: off until turned on.
  const p: NotifPrefs = { daily_digest: false };
  for (const r of NOTIF_ROWS) p[r.key] = OFF_BY_DEFAULT.includes(r.key) ? { email: false, app: false } : { email: true, app: true };
  for (const k of API_ALERT_KEYS) {
    const on = OWNERS_ONLY.includes(k) ? owner : admin;
    p[k] = { email: on, app: on };
  }
  return p;
}

/**
 * What the Notifications section shows: the role's defaults under what the member stored. The
 * defaults depend on the role (webhook failures are on for owners/admins only), and the role can arrive
 * after the stored prefs do, so this is recomputed from both rather than frozen at first load.
 */
export function effectiveNotifPrefs(stored: Partial<NotifPrefs> | null | undefined, admin: boolean, owner: boolean = admin): NotifPrefs {
  return { ...defaultNotifPrefs({ admin, owner }), ...(stored ?? {}) } as NotifPrefs;
}

/** The rows the Notifications section shows. One plan (GET-1446): the same four for everyone. */
export function notifRowsFor() {
  return [...NOTIF_ROWS, ...API_ALERT_ROWS].filter((r) => API_NOTIF_KEYS.includes(r.key));
}

export type ChannelMode = "both" | "email" | "app";

export function channelsOf(prefs: NotifPrefs, key: string): NotifChannels {
  const v = prefs[key];
  return v && typeof v === "object" ? v : { email: true, app: true };
}

/** A row is on when either channel is. */
export function isOn(prefs: NotifPrefs, key: string): boolean {
  const c = channelsOf(prefs, key);
  return c.email || c.app;
}

export function modeOf(prefs: NotifPrefs, key: string): ChannelMode {
  const c = channelsOf(prefs, key);
  return c.email && c.app ? "both" : c.app ? "app" : "email";
}

/** The switch: off clears both channels, on restores both. */
export function setOn(prefs: NotifPrefs, key: string, on: boolean): NotifPrefs {
  return { ...prefs, [key]: { email: on, app: on } };
}

/** Where an enabled row is delivered. */
export function setMode(prefs: NotifPrefs, key: string, mode: ChannelMode): NotifPrefs {
  return { ...prefs, [key]: { email: mode !== "app", app: mode !== "email" } };
}
