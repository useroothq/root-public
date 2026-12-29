// The GTM Brain's graph (GET-1416): the Brain overview and Home draw the same thing. Two views:
//
//   Files    the brain's files and folders round the company in the middle: a top file is a dot, a
//            folder a hollow node with its files as small dots; the lines are the real links between
//            files (context_file_links) and folder membership.
//   Records  the customer records (companies) worked on most recently, with their logos.
//
// Recency rings: Today, This week, This month, This quarter. The closer to the middle, the more
// recently a file changed or a record was worked on. Pure, so node --test runs it (tests/brainGraph.test.ts).

export type GraphFile = { path: string; name: string; title?: string; updated_at: string | null; proposed?: number; id?: string | null; sections?: string[];
  /** A signal's type (hiring, tech_stack), for its group on the map (GET-1504). */
  type?: string };
export type GraphFolder = { key: string; label: string; files: GraphFile[]; proposed?: number };
export type GraphOverview = { files?: GraphFile[] | null; folders?: GraphFolder[] | null; links?: { from: string; to: string }[] | null; root?: string | null } | null | undefined;
export type GraphRecord = { id: string; name: string; domain?: string | null; last_activity_at?: string | null };

export type BrainNode = {
  id: string;
  /** company: the middle; hub: a top file or a folder (a section of the brain); leaf: a folder's file or a top file's section; record: an account. */
  kind: "company" | "hub" | "leaf" | "record"; label: string;
  /** Which section it belongs to (the hub's key), for its colour. */
  group?: string;
  path?: string; folder?: string; recordId?: string; domain?: string | null;
  at: string | null; band: number; radius: number | null; proposed: number;
  /** A hub with nothing in it yet: drawn faded, so the brain's shape shows even when it is new. */
  empty?: boolean;
  /** A folder hub: how many files it holds (the hover card, GET-1466). */
  count?: number;
  /** A hub drawn off another hub rather than the company (Signals off MARKET.md, Hiring off Signals; GET-1504). */
  parent?: string;
};
export type BrainEdge = { source: string; target: string; kind: "link" | "member" };

/** The rings, innermost first: what changed within that many days sits inside it. */
export const RINGS = [
  { label: "Today", days: 1 },
  { label: "This week", days: 7 },
  { label: "This month", days: 31 },
  { label: "This quarter", days: 92 },
] as const;
/** Pixels (graph units) between two rings. */
export const RING_GAP = 80;
export const ringRadii = () => RINGS.map((r, i) => ({ r: RING_GAP * (i + 1), label: r.label }));

/** Which ring a moment falls in: 0 Today … 3 This quarter, 4 older or never. Pure. */
export function recencyBand(at: string | null | undefined, now: number = Date.now()): number {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return RINGS.length;
  const days = Math.max(0, (now - t) / 864e5);
  const i = RINGS.findIndex((r) => days <= r.days);
  return i < 0 ? RINGS.length : i;
}
/** Where a node in that ring settles: inside its ring, a little in from the line. Pure. */
export const bandRadius = (band: number) => RING_GAP * (band + 0.55);

const latest = (xs: (string | null | undefined)[]) => xs.filter(Boolean).sort().at(-1) ?? null;

/** The groups the Signals hub splits into on the map, by a signal's type (GET-1504). */
export const SIGNAL_GROUPS = [{ type: "hiring", label: "Hiring" }, { type: "tech_stack", label: "Tech stack" }] as const;

/** The brain's sections, in the order they sit round the company: the top files, then the folders (core's TOP_FILES, FOLDERS). */
export const SECTIONS = [
  { key: "company", label: "Company", path: "brain/COMPANY.md" },
  { key: "value-prop", label: "Value prop", path: "brain/VALUE-PROP.md" },
  { key: "how-we-sell", label: "How we sell", path: "brain/HOW-WE-SELL.md" },
  { key: "voice", label: "Voice", path: "brain/VOICE.md" },
  { key: "market", label: "Market", path: "brain/MARKET.md" },
  { key: "metrics", label: "Metrics", path: "brain/METRICS.md" },
  { key: "targets", label: "Targets", path: "brain/TARGETS.md" },
  { key: "capacity", label: "Capacity", path: "brain/CAPACITY.md" },
  { key: "icp", label: "ICP", folder: true },
  { key: "personas", label: "Personas", folder: true },
  // What we sell (GET-1592): one file per offering, its capabilities the answer to the pillars.
  { key: "products", label: "Products", folder: true },
  // Drawn off the file they were split from (GET-1472), not round the company: only the map; the folders
  // stay brain/pillars/ and brain/signals/ on disk (GET-1504).
  { key: "pillars", label: "Message pillars", folder: true, under: "brain/VALUE-PROP.md" },
  { key: "competitors", label: "Competitors", folder: true },
  { key: "objections", label: "Objections", folder: true },
  { key: "signals", label: "Signals", folder: true, under: "brain/MARKET.md" },
  { key: "domains", label: "Domains", folder: true },
] as const;

/**
 * The Files view as nodes and edges (Pancake's graph, Swan's rings): the company in the middle, a hub
 * per section of the brain (each top file, each folder), always all of them (an empty one faded), on
 * the ring of its latest change; a folder's files and a top file's `## ` sections as dots round their
 * hub; the real links between files. Pure.
 */
export function filesGraph(overview: GraphOverview, company: string, now: number = Date.now(), opts: { hideEmpty?: boolean } = {}): { nodes: BrainNode[]; edges: BrainEdge[] } {
  const nodes: BrainNode[] = [{ id: "company", kind: "company", label: company || "Company", at: null, band: -1, radius: null, proposed: 0 }];
  const edges: BrainEdge[] = [];
  const byPath = new Map<string, string>();
  const tops = new Map((overview?.files ?? []).map((f) => [f.path, f]));
  const folders = new Map((overview?.folders ?? []).map((f) => [f.key, f]));
  // hideEmpty (the research screen, GET-1504): a section shows once it holds a file or a suggestion,
  // so the map fills in as the research writes instead of starting with every section drawn.
  const drawn = new Set<string>();
  // A hub hangs off the company on its recency ring, or off another hub (`parent`, when that one is
  // drawn): then it sits by it, off the rings.
  const hub = (n: Omit<BrainNode, "kind" | "band" | "radius">, parent?: string) => {
    if (opts.hideEmpty && n.empty) return false;
    const band = n.empty ? RINGS.length : recencyBand(n.at, now);
    const under = parent && drawn.has(parent) ? parent : null;
    nodes.push({ ...n, kind: "hub", band, radius: under ? null : bandRadius(band), ...(under ? { parent: under } : {}) });
    edges.push({ source: under ?? "company", target: n.id, kind: "member" });
    drawn.add(n.id);
    return true;
  };
  // Signals split by type (GET-1504): a Hiring and a Tech stack group under the Signals hub, each drawn
  // once it holds a signal; one with no or another type stays on Signals. Only the map: one folder on disk.
  const groupOf = (hubId: string, key: string, f: GraphFile): string => {
    const g = key === "signals" ? SIGNAL_GROUPS.find((x) => x.type === f.type) : null;
    if (!g || !drawn.has(hubId)) return hubId;
    const id = `${hubId}:${g.type}`;
    if (!drawn.has(id)) {
      const mine = (folders.get(key)?.files ?? []).filter((x) => x.type === g.type);
      hub({ id, label: g.label, group: key, folder: key, at: latest(mine.map((x) => x.updated_at)), proposed: mine.reduce((n, x) => n + (x.proposed ?? 0), 0), count: mine.length }, hubId);
    }
    return id;
  };
  const leaf = (hubId: string, n: Omit<BrainNode, "kind" | "band" | "radius">) => {
    nodes.push({ ...n, kind: "leaf", band: recencyBand(n.at, now), radius: null });
    edges.push({ source: hubId, target: n.id, kind: "member" });
  };
  // BRAIN.md, the map and the team's rules, right by the company (Swan shows SWAN.md there; GET-1466).
  if (overview?.root) {
    const id = `file:${overview.root}`;
    nodes.push({ id, kind: "hub", label: overview.root.split("/").pop()!, group: "brain", path: overview.root, at: null, band: 0, radius: RING_GAP * 0.35, proposed: 0 });
    edges.push({ source: "company", target: id, kind: "member" });
    byPath.set(overview.root, id);
  }
  for (const s of SECTIONS) {
    if ("folder" in s) {
      const d = folders.get(s.key);
      const files = d?.files ?? [];
      const id = `folder:${s.key}`;
      hub({ id, label: d?.label ?? s.label, group: s.key, folder: s.key, at: latest(files.map((f) => f.updated_at)), proposed: d?.proposed ?? 0, empty: !files.length, count: files.length },
        "under" in s ? `file:${s.under}` : undefined);
      for (const f of files) {
        const fid = `file:${f.path}`;
        leaf(groupOf(id, s.key, f), { id: fid, label: f.name, group: s.key, path: f.path, folder: s.key, at: f.updated_at, proposed: f.proposed ?? 0 });
        byPath.set(f.path, fid);
      }
      continue;
    }
    const f = tops.get(s.path);
    const id = `file:${s.path}`;
    const there = !!f?.id;
    if (!hub({ id, label: f?.name ?? s.path.split("/").pop()!, group: s.key, path: s.path, at: f?.updated_at ?? null, proposed: f?.proposed ?? 0, empty: !there && !f?.proposed })) continue;
    byPath.set(s.path, id);
    (f?.sections ?? []).forEach((h, i) => leaf(id, { id: `part:${s.path}:${i}`, label: h, group: s.key, path: s.path, at: f?.updated_at ?? null, proposed: 0 }));
  }
  // A folder the team's agent started (GET-1472): a hub of its own, its files round it.
  for (const d of overview?.folders ?? []) {
    if (SECTIONS.some((x) => x.key === d.key) || !d.files.length) continue;
    const id = `folder:${d.key}`;
    hub({ id, label: d.label, group: "other", folder: d.key, at: latest(d.files.map((f) => f.updated_at)), proposed: d.proposed ?? 0, count: d.files.length });
    for (const f of d.files) {
      const fid = `file:${f.path}`;
      leaf(id, { id: fid, label: f.name, group: "other", path: f.path, folder: d.key, at: f.updated_at, proposed: f.proposed ?? 0 });
      byPath.set(f.path, fid);
    }
  }
  // Any other top file (one an agent added): a hub of its own.
  for (const f of overview?.files ?? []) {
    if (byPath.has(f.path) || !f.id) continue;
    const id = `file:${f.path}`;
    hub({ id, label: f.name, group: "other", path: f.path, at: f.updated_at, proposed: f.proposed ?? 0 });
    byPath.set(f.path, id);
  }
  const seen = new Set<string>();
  for (const l of overview?.links ?? []) {
    const a = byPath.get(l.from), b = byPath.get(l.to);
    if (!a || !b || a === b) continue;
    const k = [a, b].sort().join("|");
    if (seen.has(k)) continue;
    seen.add(k);
    edges.push({ source: a, target: b, kind: "link" });
  }
  return { nodes, edges };
}

/** How many records the Records view draws: the most recently worked on. */
export const MAX_RECORDS = 24;

/** The Records view: the companies worked on most recently, round the company. Pure. */
export function recordsGraph(records: GraphRecord[] | null | undefined, company: string, now: number = Date.now()): { nodes: BrainNode[]; edges: BrainEdge[] } {
  const nodes: BrainNode[] = [{ id: "company", kind: "company", label: company || "Company", at: null, band: -1, radius: null, proposed: 0 }];
  const recent = [...(records ?? [])].filter((r) => r.last_activity_at)
    .sort((a, b) => String(b.last_activity_at).localeCompare(String(a.last_activity_at))).slice(0, MAX_RECORDS);
  for (const r of recent) {
    const band = recencyBand(r.last_activity_at, now);
    nodes.push({ id: `record:${r.id}`, kind: "record", label: r.name, recordId: r.id, domain: r.domain ?? null, at: r.last_activity_at ?? null, band, radius: bandRadius(band), proposed: 0 });
  }
  return { nodes, edges: [] };
}

/** The footer line under the graph, for the view shown. Pure. */
export function graphFooter(view: "files" | "records"): string {
  return view === "files" ? "Files closer to the center changed more recently · Drag to explore" : "Records closer to the center were worked on more recently · Drag to explore";
}

/** The rings a graph needs: up to the outermost band it uses (at least Today). Pure. */
export function ringsFor(_nodes: BrainNode[] = []) {
  return ringRadii();
}
