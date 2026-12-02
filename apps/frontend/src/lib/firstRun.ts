// The first pages a new person sees (GET-1189). Pure, so tests/firstRun.test.ts pins it.
//
//   workspace  name and company domain. Only the person who made the workspace, alone in it.
//   google     Gmail and Google Calendar. Required: the sync reads from them. One or more inboxes;
//              the step stays until they press Continue, so they can add another (GET-1204).
//              Once both are connected the same step is "Your email and calendar" (GET-1328): another
//              inbox, and for the person who made the workspace, personal addresses, who sees what and
//              how far back to read. Continue saves and moves on.
//   notes      meeting notetakers. Optional. One or more; it stays until Continue or Skip (GET-1204).
//   (ai        "Use your AI subscription" left onboarding in GET-1453: a pop-up on Home sends the
//              maker to Settings › Inference instead.)
//   book       "Book a guided setup" (GET-1328): the booking calendar. Only the person who made the
//              workspace; Skip for now.
//   setup      the setting-up screen, then Home.

export type FirstRunStep = "workspace" | "brain" | "google" | "notes" | "agent" | "setup";

export type FirstRunState = {
  creator: boolean;
  /** The workspace has a name and a domain already (saved on the first page). */
  named: boolean;
  gmail: boolean;
  calendar: boolean;
  notes: boolean;
  /** Pressed Continue on the Google step on this run (GET-1204). */
  googleDone: boolean;
  /** Skipped the notetaker on this run. */
  notesSkipped: boolean;
  /** Pressed Continue on the notes step on this run, with one or more connected (GET-1204). */
  notesDone: boolean;
  /** Went on from the GTM Brain research (GET-1418); it keeps running on the server either way. */
  brainDone?: boolean;
  /** Went on from Connect your agent (GET-1428). */
  agentDone?: boolean;
};

/** Every step this person goes through, in order. */
export function firstRunSteps(s: Pick<FirstRunState, "creator">): FirstRunStep[] {
  return s.creator ? ["workspace", "brain", "google", "notes", "agent", "setup"] : ["google", "notes", "agent", "setup"];
}

/** Where they are: the first step not done yet. */
export function currentStep(s: FirstRunState): FirstRunStep {
  if (s.creator && !s.named) return "workspace";
  // The workspace's maker sees their GTM Brain researched from the website first (GET-1418).
  if (s.creator && !s.brainDone) return "brain";
  // Google is optional (GET-1504): Skip, or Continue with what's connected, marks it done.
  if (!s.googleDone) return "google";
  if (!s.notesSkipped && !(s.notes && s.notesDone)) return "notes";
  // Last, connect your own agent (Claude, Claude Code, ChatGPT, Cursor) and paste the onboarding prompt (GET-1428).
  if (!s.agentDone) return "agent";
  return "setup";
}

/** How far back the first read goes (GET-1328): three choices, and longer is "Talk to us". */
export const HISTORY_CHOICES: { days: number; label: string; talk?: boolean }[] = [
  { days: 90, label: "3 months" }, { days: 180, label: "6 months" }, { days: 365, label: "12 months" },
  { days: 730, label: "24 months", talk: true }, { days: 1460, label: "48 months", talk: true },
];

/** A typed website or email domain as a bare domain, or null when it isn't one. */
export function cleanDomain(raw: string): string | null {
  const d = String(raw ?? "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#\s]/)[0].replace(/^.*@/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(d) ? d : null;
}

/** A company name guessed from its domain: "acme-labs.com" → "Acme Labs". */
export function nameFromDomain(domain: string | null): string {
  const base = (domain ?? "").split(".")[0] ?? "";
  return base.split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** One step of the setting-up screen: a title and a grey line under it, each with one bold part. */
export type SetupLine = { label: string; detail: string };

/** What the setting-up screen ticks off, one at a time (GET-1192; a checklist since GET-1428). */
export function setupLines(domain: string | null): SetupLine[] {
  return [
    { label: "Your GTM Brain", detail: domain ? `Saved from ${domain}` : "Saved from your research" },
    { label: "Your email and calendar", detail: "Syncing, the last months first" },
    { label: "Your meeting notes", detail: "Calls mapped to your Brain" },
    { label: "Your accounts and people", detail: "Linked, with who decides" },
    { label: "Your agent", detail: "Ready for your first prompt" },
  ];
}

/** The whole setting-up screen takes this long at most (GET-1195), even when the save is slow. */
export const SETUP_MAX_MS = 15_000;

/** How long each step shows: 3 seconds, and 15 seconds at most for all of them (GET-1204). */
export const setupStepMs = (count: number) => Math.min(3_000, Math.floor(SETUP_MAX_MS / Math.max(1, count)));
