// Signals in the workflow trigger picker (GET-1177): what the picker calls them, which are on offer,
// and the trigger a tick makes. Pure, so tests/signalTrigger.test.ts can pin it.
//
// The shape is the one the runner already reads (GET-686, GET-873): an `account_signal` trigger whose
// config lists the kinds that start it, `{ signals: [kind, ...] }`. Several kinds = it starts on any of
// them; none = any signal. A workspace's own signal is the kind its runner writes, `custom_<id>`
// (customSignals.mjs publishCustomSignal). The trigger kind and the kinds keep their names: saved
// Workflows read the same.

/** The source's name in the picker, and the group's name wherever signals are listed. */
export const SIGNALS_LABEL = "Signals";
export const ANY_SIGNAL_LABEL = "Any signal";
export const SIGNAL_TRIGGER = "account_signal";

/**
 * Changes (GET-1179): what moved on an account, its own group beside Signals, so Signals holds
 * only what was said on a call or thread (and your own). The trigger kinds are the ones saved Rev
 * Plays already hold. "When a promise is overdue" is its own trigger kind (promise_overdue), not a
 * signal kind under account_signal, so it was never in the Signals checklist and needs no tick.
 */
export const CHANGES_LABEL = "Changes";
export const CHANGE_TRIGGERS = [
  "health_changed", "champion_quiet", "committee_joined", "icp_tier_changed", "expansion_signal", "promise_overdue",
] as const;
/** The Signals group's own trigger: the one checklist. */
export const SIGNALS_TRIGGERS = [SIGNAL_TRIGGER] as const;

export type SignalChoice = { kind: string; label: string };
type Trigger = { kind: string; config: { signals?: string[] } & Record<string, unknown> };

/** The kinds a trigger starts on. [] for any signal, and for a trigger that is not a signal one. */
export function pickedSignals(trigger: Trigger): string[] {
  return trigger.kind === SIGNAL_TRIGGER ? (trigger.config.signals ?? []).filter(Boolean) : [];
}

/** Any signal: a signal trigger that names none. */
export const anySignal = (trigger: Trigger) => trigger.kind === SIGNAL_TRIGGER && !pickedSignals(trigger).length;

/** What a signal trigger keeps of the config it had: nothing from another kind, and no recorder. */
function kept(trigger: Trigger): Record<string, unknown> {
  if (trigger.kind !== SIGNAL_TRIGGER) return {};
  const { tools: _tools, ...rest } = trigger.config as Record<string, unknown>;
  return rest;
}

/**
 * The trigger after ticking (`on`) or unticking one signal. Ticks add up in the order they were
 * made; unticking the last one leaves no trigger, never a silent "any signal".
 */
export function toggleSignal<T extends Trigger>(trigger: T, kind: string, on: boolean): { kind: string; config: T["config"] } {
  const picked = pickedSignals(trigger);
  const next = on ? (picked.includes(kind) ? picked : [...picked, kind]) : picked.filter(k => k !== kind);
  if (!next.length) return { kind: "", config: {} as T["config"] };
  return { kind: SIGNAL_TRIGGER, config: { ...kept(trigger), signals: next } as T["config"] };
}

/** Any signal ticked: a signal trigger naming none. Unticked: no trigger. */
export function toggleAnySignal<T extends Trigger>(trigger: T, on: boolean): { kind: string; config: T["config"] } {
  if (!on) return { kind: "", config: {} as T["config"] };
  return { kind: SIGNAL_TRIGGER, config: { ...kept(trigger), signals: [] } as T["config"] };
}

/**
 * What the list offers: the built-in signals, the workspace's own, then any kind the trigger
 * already holds that is no longer offered (a next step from before GET-954, an archived signal),
 * so it can be unticked.
 */
export function signalChoices(builtin: [string, string][], custom: SignalChoice[], picked: string[], known: [string, string][] = []): SignalChoice[] {
  const out: SignalChoice[] = [...builtin.map(([kind, label]) => ({ kind, label })), ...custom];
  const names = signalNameMap(known, custom);
  for (const k of picked) if (!out.some(c => c.kind === k)) out.push({ kind: k, label: names.get(k) ?? signalFallbackName(k) });
  return out;
}

/** Kind → name, built-ins and the workspace's own together. */
export function signalNameMap(builtin: [string, string][], custom: SignalChoice[] = []): Map<string, string> {
  return new Map<string, string>([...builtin, ...custom.map(c => [c.kind, c.label] as [string, string])]);
}

/** A kind nothing names: a workspace signal no longer listed reads as one, a built-in as words. */
export const signalFallbackName = (kind: string) =>
  kind.startsWith("custom_") ? "Your signal" : kind.replace(/_/g, " ").replace(/^./, c => c.toUpperCase());

/** "Objection raised", "Objection raised, Deal lost", "Objection raised +2"; none is any signal. */
export function signalsSummary(names: string[]): string {
  if (!names.length) return ANY_SIGNAL_LABEL;
  if (names.length <= 2) return names.join(", ");
  return `${names[0]} +${names.length - 1}`;
}

/** The summary for a trigger's kinds, named from the map. */
export const summarizeSignals = (kinds: string[], names: Map<string, string>) =>
  signalsSummary(kinds.map(k => names.get(k) ?? signalFallbackName(k)));
