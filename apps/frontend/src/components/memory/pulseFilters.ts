// The Pulse's filters and a topic's derived sections, pure (GET-1358): shared by the Memory page and a
// record's Profile, and pinned by tests/pulseFilters.test.ts.

export type Source = { id: string; content: string; quote: string | null; said_at: string | null; source_title: string | null };
export type Belief = { id: string; text: string; scope?: "record" | "workspace"; tags?: string[]; proof_count: number; first_said_at: string | null; last_said_at: string | null;
  history: { text: string; last_said_at: string | null; changed_at: string }[]; sources: Source[];
  /** Who said it, when the API knows (a company's point voiced by one of its people). */
  from?: { id: string; name: string | null; email?: string | null; kind?: "person" | "company" | null }[] };
export type Topic = { id: string; name: string; description: string | null; kind?: "shared" | "record"; group?: string | null; last_said_at: string | null; fact_count: number; beliefs: Belief[] };

/** Toggle one group in a "null is every group" filter. Pure. */
export function toggleGroup(cur: Set<string> | null, all: string[], g: string): Set<string> | null {
  const next = new Set(cur ?? all);
  if (next.has(g)) next.delete(g); else next.add(g);
  return next.size === all.length ? null : next;
}

/** A topic's group as the filter and the list name it: the record's own topics are Personal. Pure. */
export const groupOf = (t: Pick<Topic, "kind" | "group">, personal: string, other: string) => (t.kind === "record" ? personal : t.group ?? other);

/** The record's topics through the toolbar's filters, as Memory filters the workspace's. Pure. */
export function filterTopics(topics: Topic[], { groups, kinds, search, personal = "Personal", other = "Other" }: {
  groups: Set<string> | null; kinds: Set<string>; search: string; personal?: string; other?: string;
}): Topic[] {
  const s = search.trim().toLowerCase();
  return topics.filter((t) => (!groups || groups.has(groupOf(t, personal, other)))
    && (!kinds.size || t.beliefs.some((b) => (b.tags ?? []).some((k) => kinds.has(k))))
    && (!s || t.name.toLowerCase().includes(s) || (t.description ?? "").toLowerCase().includes(s) || t.beliefs.some((b) => b.text.toLowerCase().includes(s))));
}

/** What a topic's points say happened, newest first: each point and its earlier versions, dated. Pure. */
export function topicTimeline(t: Pick<Topic, "beliefs">, max = 8): { at: string; text: string }[] {
  const seen = new Set<string>();
  const out: { at: string; text: string }[] = [];
  for (const b of t.beliefs) {
    const items = [{ at: b.last_said_at, text: b.text }, ...b.history.map((h) => ({ at: h.last_said_at ?? h.changed_at, text: h.text }))];
    for (const x of items) {
      if (!x.at || seen.has(x.text)) continue;
      seen.add(x.text);
      out.push({ at: x.at, text: x.text });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

/** The people a topic's points came from, most first, when the points say who. Pure. */
export function topicKeyPeople(t: Pick<Topic, "beliefs">, max = 5) {
  const tally = new Map<string, { person: NonNullable<Belief["from"]>[number]; count: number }>();
  for (const b of t.beliefs) for (const f of b.from ?? []) {
    if (f.kind && f.kind !== "person") continue;
    const x = tally.get(f.id) ?? { person: f, count: 0 };
    x.count += 1;
    tally.set(f.id, x);
  }
  return [...tally.values()].sort((a, b) => b.count - a.count).slice(0, max);
}

