// The GTM Brain (GET-1400; markdown files since GET-1410): the shapes /api/brain answers with, and the
// small pure helpers the page and its panel use. Pure, so node --test runs it (tests/brain.test.ts).

export type Quote = { text: string; label: string | null; account?: string | null };
export type Evidence = {
  quotes?: Quote[]; accounts?: { id: string | null; name: string }[]; sources?: { title: string | null; url: string | null }[];
  counts?: Partial<Record<"calls" | "emails" | "accounts" | "deals" | "mentions" | "won" | "lost", number>>; note?: string;
};
export type DiffLine = { op: "=" | "+" | "-"; text: string } | { op: "…"; count: number };
/** `pending`: a new file that is only a suggested update so far (no id, no text), GET-1425. */
export type BrainFileRow = { id: string | null; path: string; name: string; title: string; status: string; updated_at: string | null; proposed?: number; pending?: boolean;
  /** A signal's type (hiring, tech_stack), from its front matter (GET-1504). */
  type?: string };
export type BrainFolder = { key: string; label: string; count: number; proposed: number; files: BrainFileRow[] };
export type BrainLink = { path: string; label: string | null; exists?: boolean };
export type BrainVersion = { id: string; title: string; body: string; author_kind: string; author_name: string | null; changelog: string | null; created_at: string };
export type BrainProposalApprovalEntry = {
  user_id: string;
  kind?: string;
  approved_at?: string;
  revision?: string;
  reason?: string | null;
  superseded?: boolean;
};
export type BrainProposalGovernance = {
  rule: string;
  mode: string;
  author_user_id: string | null;
  author_kind: string | null;
  required_approvals: number;
  requires_other_than_author?: boolean;
  owner_exception_eligible?: boolean;
  reviewer_requirement?: string;
  revision: string;
  approvals?: BrainProposalApprovalEntry[];
};
export type BrainVersionApproval = {
  rule: string | null;
  mode: string | null;
  revision: string | null;
  reviewer_id: string | null;
  reviewer_name: string | null;
  author_id: string | null;
  author_name: string | null;
  author_kind: string | null;
  reviewers: { user_id: string | null; name: string; approved_at: string | null }[];
  owner_exception: boolean;
  actor_kind?: string | null;
  auto_accepted?: boolean;
  unreviewed?: boolean;
};
export type BrainProposal = {
  id: string; path: string; brain_id?: string | null; section: string; item_id: string | null; kind: "new" | "update"; title: string; body: string | null; base_body: string | null;
  diff: DiffLine[]; diff_stat: { added: number; removed: number }; evidence: Evidence; reason: string | null; origin: string;
  created_by?: string | null; created_by_kind?: string | null;
  created_at: string; updated_at: string; evidence_line: string | null;
  revision?: string | null;
  governance?: BrainProposalGovernance | null;
  approval?: Record<string, unknown> | null;
  /** A suggested merge from Tidy up (GET-1429): these files become one, the others archived. */
  merge?: BrainMerge | null;
  /** A suggestion to archive files (GET-1744): they leave the brain, kept with their versions, restorable. */
  archive?: BrainArchive | null;
};
export type BrainArchive = { paths: string[]; titles?: string[] };
export type BrainMerge = { folder: string; target: string; into: string; sources: string[]; title: string; how: string | null };
export type BrainKind = "product" | "service" | "brand" | "custom";
export type BrainSummary = {
  id: string;
  slug: string;
  name: string;
  kind: BrainKind;
  is_default: boolean;
  github_repo?: string | null;
  scope_summary?: string;
  proposed: number;
};
export type BrainFile = BrainFileRow & {
  folder: string | null; kind: string; body: string; content: string; fields: Record<string, unknown>; evidence: Evidence; evidence_line: string | null;
  updated: string | null; personal: boolean; linked_source: "company_page" | "icp" | "competitor_page" | null;
  shared?: boolean; shared_source_file_id?: string | null;
  links: BrainLink[]; backlinks: { id: string; path: string; title: string; label: string | null }[]; version: number; versions?: BrainVersion[];
  proposals?: BrainProposal[];
};
export type BrainChange = { id: string; file_id: string; path: string; title: string; note: string | null; author_kind: string; author: string; created_at: string };
export type BrainRights = { read: boolean; propose: boolean; decide: boolean; write: boolean };
export type BrainOverview = {
  brain?: BrainSummary | null;
  /** The top files (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, MARKET.md), GET-1416. */
  files: BrainFileRow[];
  /** icp, personas, competitors, objections. */
  folders: BrainFolder[];
  /** The links between files, by path (the graph). */
  links: { from: string; to: string }[];
  root: string; personal: string | null; proposals: BrainProposal[]; proposed: number; recent: BrainChange[]; rights: BrainRights;
};

/** Append `?brain=<slug>` (or `&brain=<slug>`) to a Brain API or app URL when a brain slug is active. Pure. */
export function withBrainParam(url: string, brainSlug: string | null | undefined): string {
  const s = String(brainSlug ?? "").trim();
  if (!s) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}brain=${encodeURIComponent(s)}`;
}

/** Normalize a human-entered brain name into a lowercase kebab-case slug. Pure. */
export function slugifyBrainName(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** What the page shows, from the URL: the Changelog, Skills table, a file, a folder, a search, or the overview. Pure. */
export type BrainView = { kind: "file"; path: string } | { kind: "folder"; key: string } | { kind: "search"; q: string } | { kind: "changelog" } | { kind: "skills" } | { kind: "overview" };
/** The Changelog page's address (GET-1423). */
export const BRAIN_CHANGELOG = "/brain/changelog";
/** The workspace Skills table address inside Brain (GET-1968, GET-1969). */
export const BRAIN_SKILLS = "/brain/skills";
const decodeSeg = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/**
 * The page from the address. Clean addresses, like Swan's (GET-1425): /brain/VALUE-PROP.md and
 * /brain/personas/gtm-engineer.md open a file, /brain/personas a folder, /brain/changelog the Changelog,
 * /brain/skills the Skills table; ?q= a search. The old ?file= and ?folder= still read. Pure.
 */
export function viewOf(params: URLSearchParams, folders: { key: string }[] = [], pathname = "/brain"): BrainView {
  const rest = pathname.replace(/^\/brain\/?/, "").replace(/\/+$/, "");
  if (rest === "changelog") return { kind: "changelog" };
  if (rest === "skills") return { kind: "skills" };
  if (rest && !rest.split("/").includes("..")) {
    const dec = rest.split("/").map(decodeSeg).join("/");
    if (/\.md$/i.test(dec) && !dec.split("/").includes("..")) return { kind: "file", path: `brain/${dec}` };
    if (!dec.includes("/") && (!folders.length || folders.some((f) => f.key === dec))) return { kind: "folder", key: dec };
  }
  const file = params.get("file");
  if (file && file.startsWith("brain/")) return { kind: "file", path: file };
  const q = (params.get("q") ?? "").trim();
  if (q.length > 1) return { kind: "search", q };
  const folder = params.get("folder");
  if (folder && folders.some((f) => f.key === folder)) return { kind: "folder", key: folder };
  return { kind: "overview" };
}

/** Where a file opens: /brain/VALUE-PROP.md, /brain/personas/gtm-engineer.md (GET-1425). Pure. */
export const brainFileHref = (path: string) => `/brain/${path.replace(/^brain\//, "").split("/").map(encodeURIComponent).join("/")}`;
/** Where a folder opens: /brain/personas. Pure. */
export const brainFolderHref = (key: string) => `/brain/${encodeURIComponent(key)}`;

/**
 * The brain file a link in `from` points at (GET-1525), resolved the way the server reads links
 * (packages/core brain/markdown.mjs resolveLink + normPath): "../objections/price.md" from
 * brain/personas/a.md is brain/objections/price.md; "competitors/attio" is brain/competitors/attio.md.
 * Null for a web link, an anchor, or one that climbs out of the brain. Pure.
 */
export function brainLinkTarget(from: string, href: string | null | undefined): string | null {
  const t = String(href ?? "").trim().replace(/^<|>$/g, "");
  if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("#") || t.startsWith("//")) return null;
  const bare = t.replace(/[?#].*$/, "");
  if (!bare) return null;
  const dir = String(from).split("/").slice(0, -1).join("/");
  let s = bare.startsWith("/") ? bare.slice(1) : bare.startsWith("brain/") ? bare : `${dir}/${bare}`;
  if (!s.startsWith("brain/")) s = `brain/${s.replace(/^\/+/, "")}`;
  const out: string[] = [];
  for (const part of s.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (out.length <= 1) return null; out.pop(); continue; }
    out.push(part);
  }
  if (out[0] !== "brain" || out.length < 2) return null;
  if (!/\.md$/i.test(out[out.length - 1])) out[out.length - 1] += ".md";
  return out.join("/");
}
/** An old address (/brain?file=, ?folder=, ?section=) as the clean one it moves to, or null. Pure. */
export function cleanBrainHref(params: URLSearchParams, pathname: string): string | null {
  if (pathname.replace(/\/+$/, "") !== "/brain") return null;
  const file = params.get("file");
  if (file && file.startsWith("brain/") && !file.split("/").includes("..")) {
    const v = params.get("version");
    return v ? brainVersionHref(file, v) : brainFileHref(file);
  }
  const folder = params.get("folder");
  if (folder && /^[a-z0-9-]+$/.test(folder)) return brainFolderHref(folder);
  if (params.has("section") || params.has("file") || params.has("folder")) return "/brain";
  return null;
}

/**
 * How a file is named everywhere in the brain (GET-1416, as Swan does): its file name, split so the
 * ".md" can be muted: { stem: "VALUE-PROP", ext: ".md" }. Pure.
 */
export const fileName = (f: { name?: string; path: string }) => {
  const name = f.name ?? f.path.split("/").pop() ?? "";
  const m = /^(.*?)(\.md)$/i.exec(name);
  return m ? { stem: m[1], ext: m[2] } : { stem: name, ext: "" };
};
/** The file name as one string ("VALUE-PROP.md"). Pure. */
export const fileLabel = (f: { name?: string; path: string; title?: string }) => { const n = fileName(f); return `${n.stem}${n.ext}`; };
/** The folder a path is in ("icp"), or null for a top file. Pure. */
export const folderOfPath = (path: string) => { const parts = path.split("/"); return parts.length === 3 ? parts[1] : null; };

/** The folders the panel shows a viewer (the personal ones never: they are not in the list). Pure. */
export const shownFolders = (folders: BrainFolder[]) =>
  folders.filter((f) => f.key !== "people" && f.key !== "product-feedback");

/** Fold state per viewer: the folder keys that are folded. Never throws. */
export const FOLD_KEY = "root.brain.folded";
export function readFolded(store: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): string[] {
  try { const v = JSON.parse(store?.getItem(FOLD_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}
export function writeFolded(keys: string[], store: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
  try { store?.setItem(FOLD_KEY, JSON.stringify([...new Set(keys)])); } catch { /* not kept */ }
}
export const toggleFold = (folded: string[], key: string) => (folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key]);

/** The tree filtered by the panel's search box: folders keep only files whose name or title has it. Pure. */
export function filterTree(folders: BrainFolder[], q: string): BrainFolder[] {
  const t = q.trim().toLowerCase();
  if (!t) return folders;
  return folders.map((f) => ({ ...f, files: f.files.filter((x) => `${x.name} ${x.title}`.toLowerCase().includes(t)) }))
    .filter((f) => f.files.length || f.label.toLowerCase().includes(t));
}
/** The top files filtered the same way. Pure. */
export const filterFiles = (files: BrainFileRow[], q: string) => { const t = q.trim().toLowerCase(); return t ? files.filter((x) => `${x.name} ${x.title}`.toLowerCase().includes(t)) : files; };

/** The panel's top files: only those there are (or with a suggestion waiting). Pure. */
export const shownFiles = (files: BrainFileRow[] | null | undefined) => (files ?? []).filter((f) => f.id || (f.proposed ?? 0) > 0);

/** The breadcrumb of a file: GTM Brain > <Folder> > NAME.md. Pure. */
export function fileCrumbs(path: string, folders: { key: string; label: string }[]): { label: string; folder?: string }[] {
  const folder = folderOfPath(path);
  const f = folder ? folders.find((x) => x.key === folder) : null;
  return [{ label: "Brain" }, ...(folder ? [{ label: f?.label ?? folder, folder }] : []), { label: path.split("/").pop() ?? path }];
}

// ── The Changelog page (GET-1423): every change to the brain, grouped by day ────────────────

/** One change on the Changelog page: a version of a file, with what it changed (/api/brain/changelog). */
export type BrainLogEntry = BrainChange & {
  added: number; removed: number; created: boolean;
  /** The suggestion it was accepted from: where it came from and its evidence counts. */
  proposal: { origin: string; counts: NonNullable<Evidence["counts"]> } | null;
  /** Approval provenance from mutual review (GET-1963), when accepted through the approval loop. */
  approval?: BrainVersionApproval | null;
  /** This version archived the file, and the file is still archived: Restore (GET-1744). */
  archived?: boolean; file_archived?: boolean;
};
export type ChangeSource = "person" | "learning" | "agent" | "suggestion" | "workflow" | "setup" | "git" | "root";

/** Suggestion origins that come from evidence: the learning loops (GET-1602). Buyer calls and emails
 *  (`memory`, `memory_loop`), won and lost deals (`feedback`) and campaign results (`campaigns`). */
export const LEARNING_ORIGINS = new Set(["memory", "memory_loop", "feedback", "campaigns"]);

/** Who or what made a change: a person, the learning loops, an agent, another accepted suggestion, a workflow, the setup, git, or Root. Pure. */
export function changeSource(c: Pick<BrainLogEntry, "author_kind" | "note" | "proposal">): ChangeSource {
  const note = c.note ?? "";
  if (c.author_kind === "repo") return "git";
  if (c.proposal) {
    const o = c.proposal.origin;
    return o === "setup" ? "setup" : o === "workflow" ? "workflow" : LEARNING_ORIGINS.has(o) ? "learning" : o === "agent" ? "agent" : "suggestion";
  }
  if (/^accepted/i.test(note)) return "suggestion";
  if (/research|setup/i.test(note)) return "setup";
  if (/workflow/i.test(note)) return "workflow";
  return c.author_kind === "root" ? "root" : "person";
}

/** The label of who made it: the person's name, or "Suggestion", "Workflow", "Setup", "Git", "Root". Pure. */
export function changeWho(c: Pick<BrainLogEntry, "author_kind" | "note" | "proposal" | "author">): string {
  const s = changeSource(c);
  return s === "person" ? c.author || "Someone" : { learning: "Learning loops", agent: "Agent", suggestion: "Suggestion", workflow: "Play", setup: "Setup", git: "Git", root: "Root" }[s];
}

/** Whether a Changelog row is the learning loops at work: an accepted suggestion born from evidence, or an
 *  account's facts updating in the Context Graph. Pure. */
export function isLearningLoop(c: { kind?: string } & Partial<Pick<BrainLogEntry, "author_kind" | "note" | "proposal">>): boolean {
  if (c.kind === "account") return true;
  return changeSource({ author_kind: c.author_kind ?? "", note: c.note ?? null, proposal: c.proposal ?? null }) === "learning";
}

const COUNT_WORDS: [keyof NonNullable<Evidence["counts"]>, string][] = [["calls", "call"], ["emails", "email"], ["mentions", "mention"], ["deals", "deal"], ["accounts", "account"]];
const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

/** What a change did, in a few words: "+2 lines from 3 calls", "Accepted by Dana", "Edited", "Created by setup". Pure. */
export function changeWhat(c: Pick<BrainLogEntry, "author_kind" | "note" | "proposal" | "author" | "added" | "created">): string {
  const s = changeSource(c);
  const note = c.note ?? "";
  if (/^removed\b/i.test(note)) return "Removed";
  if (/^archived\b/i.test(note)) return "Archived";
  if (/^restored$/i.test(note)) return "Restored";
  if (/^moved from /i.test(note)) return "Moved";
  if (s === "suggestion" || s === "learning" || s === "agent" || (c.proposal && !c.created)) {
    const hit = COUNT_WORDS.find(([k]) => (c.proposal?.counts?.[k] ?? 0) > 0);
    if (hit && c.added > 0) { const n = c.proposal!.counts[hit[0]]!; return `+${lines(c.added)} from ${n} ${hit[1]}${n === 1 ? "" : "s"}`; }
    return `Accepted by ${c.author || "someone"}`;
  }
  if (c.created) return s === "setup" ? "Created by setup" : s === "workflow" ? "Created by a play" : s === "git" ? "Created in git" : s === "root" ? "Created by Root" : "Created";
  return s === "git" ? "Edited in git" : "Edited";
}

/** "+2 −1" ("+2", "−1"), or "" when no line changed or the change made the file. Pure. */
export const changeStat = (c: Pick<BrainLogEntry, "added" | "removed"> & { created?: boolean }) =>
  c.created ? "" : [c.added ? `+${c.added}` : "", c.removed ? `−${c.removed}` : ""].filter(Boolean).join(" ");

/** Where a changed file lives: its folder's label, or "GTM Brain" for a top file. Pure. */
export function changeWhere(path: string, folders: { key: string; label: string }[] = []): string {
  const k = folderOfPath(path);
  return k ? folders.find((f) => f.key === k)?.label ?? k : "Brain";
}

/** Rows grouped by day, newest first, in the order given: [{ day: "Today", rows }]. Pure. */
export function byDay<T extends { created_at: string }>(rows: T[], now: number = Date.now()): { day: string; rows: T[] }[] {
  const out: { day: string; rows: T[] }[] = [];
  for (const r of rows) { const d = dayGroup(r.created_at, now); const g = out.at(-1); if (g?.day === d) g.rows.push(r); else out.push({ day: d, rows: [r] }); }
  return out;
}

/** Where a change opens: its file, at that version (the Versions panel open on its diff). Pure. */
export const brainVersionHref = (path: string, version: string) => `${brainFileHref(path)}?version=${encodeURIComponent(version)}`;

/** "Today", "Yesterday", or the day ("Nov 12"). Pure. */
export function dayGroup(at: string, now: number = Date.now()): string {
  const d = new Date(at), n = new Date(now);
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const diff = Math.round((day(n) - day(d)) / 864e5);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
}

/** "New" or "Update", and where it came from in one word. Pure. */
export function proposalTag(p: Pick<BrainProposal, "kind" | "origin"> & { merge?: BrainMerge | null; archive?: BrainArchive | null }): { kind: string; origin: string } {
  const origin = LEARNING_ORIGINS.has(p.origin) ? "Learning loops" : p.origin === "setup" ? "Research" : p.origin === "person" ? "Suggested" : p.origin === "workflow" ? "Play" : p.origin === "tidy" ? "Tidy up" : "Agent";
  return { kind: p.archive ? "Archive" : p.merge ? "Merge" : p.kind === "new" ? "New" : "Update", origin };
}

/** What an archive suggestion takes out, in a line: "Archive 2 files" / "Archive fleet-manager.md". Pure. */
export function archiveLine(a: BrainArchive): string {
  const n = a.paths.length;
  return n === 1 ? `Archive ${a.paths[0].split("/").pop()}` : `Archive ${n} files`;
}

/** Files that are never archived: the root, the company file, governance and the ICP (core files/archiveFile). Pure. */
export const canArchivePath = (path: string) => !["brain/BRAIN.md", "brain/COMPANY.md", "brain/GOVERNANCE.md", "brain/icp/core.md"].includes(path) && !path.startsWith("brain/people/");

const MODE_BADGE: Record<string, string> = {
  other_reviewer: "Other reviewer",
  both_reviewers: "Both reviewers",
  owner_within_scope: "Skill owner",
  single_reviewer: "Single reviewer",
};

/** Summarize governance & approval state on a proposal card (GET-1963, GET-1965). Pure. */
export function proposalGovernanceSummary(p: Pick<BrainProposal, "revision" | "governance" | "created_by">) {
  const g = p.governance ?? null;
  const revision = p.revision ?? g?.revision ?? null;
  const shortRevision = revision ? revision.replace(/^sha256:/, "").slice(0, 8) : null;
  if (!g || g.mode === "none") {
    return { modeLabel: null, required: 1, activeCount: 0, activeReviewerIds: [] as string[], requiresOther: false, shortRevision };
  }
  const active = (g.approvals ?? []).filter((a) => !a.superseded && (!revision || a.revision === revision) && a.user_id);
  const activeReviewerIds = [...new Set(active.map((a) => a.user_id))];
  const required = Math.max(1, g.required_approvals ?? 1);
  return {
    modeLabel: MODE_BADGE[g.mode] ?? g.mode,
    required,
    activeCount: activeReviewerIds.length,
    activeReviewerIds,
    requiresOther: !!g.requires_other_than_author,
    shortRevision,
  };
}

export type BrainSkill = {
  id: string | null;
  path: string;
  slug: string;
  title: string;
  owner: string | null;
  owner_name: string;
  unowned: boolean;
  joint_governance: boolean;
  scope: string;
  version: string;
  visibility: "workspace" | "personal";
  shared: boolean;
  status: string;
  inputs: string[];
  outputs: string[];
  acceptance_criteria: string[];
  examples: string[];
  created_by: string | null;
  updated_at: string | null;
};

export type BrainMember = { user_id: string; role: string; name: string };

export type BrandCheckFinding = {
  category: string;
  severity: "error" | "warning";
  rule: string;
  message: string;
  snippet: string | null;
};

export type BrandCheckResult = {
  verdict: "pass" | "fail";
  can_publish: false;
  can_modify_brand: false;
  checks: Record<string, "pass" | "warn" | "fail">;
  findings: BrandCheckFinding[];
  sources_checked: string[];
};

/** Human-readable label for a Brain approval error code. Pure. */
export function brainDecisionErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (msg.includes("second_reviewer_required")) return "Another reviewer must approve this change.";
  if (msg.includes("already_approved_by_you")) return "You already approved this revision — waiting for the second reviewer.";
  if (msg.includes("revision_mismatch")) return "This proposal changed while you viewed it — refresh to review the latest revision.";
  if (msg.includes("reviewer_required")) return "A signed-in workspace reviewer is required to approve this change.";
  return msg || "Couldn't save";
}

/** A merge in a line: "why-not-just-claude.md + copilot-already-searches-files.md → we-can-do-this.md". Pure. */
export function mergeLine(m: BrainMerge): string {
  const name = (x: string) => x.split("/").pop() ?? x;
  return `${[m.target, ...m.sources].map(name).join(" + ")} → ${name(m.into)}`;
}

/** The suggested updates, newest first; one folder's, one file's, or all. Pure. */
export function proposalsFor(all: BrainProposal[], { folder = null, path = null }: { folder?: string | null; path?: string | null } = {}): BrainProposal[] {
  return all.filter((p) => (!folder || folderOfPath(p.path) === folder) && (!path || p.path === path))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

/** "+4 −1". Pure. */
export const diffStatText = (s: { added: number; removed: number } | null | undefined) => (s ? `+${s.added} −${s.removed}` : "");

/** Where a linked file's text is also used, in a few words, or null. Pure. */
export function linkedTo(f: Pick<BrainFile, "linked_source">): string | null {
  if (f.linked_source === "icp") return "Used for ICP scoring";
  if (f.linked_source === "company_page") return "Your company page";
  if (f.linked_source === "competitor_page") return "In Settings > Competitors";
  return null;
}

/** The short label of who made a change: "Root", a name, or "Someone". Pure. */
export const changeBy = (c: Pick<BrainChange, "author">) => c.author || "Someone";

/** What one version changed against the one before it: removed lines, then added ones. Pure. */
export function versionDiff(before: string, after: string): DiffLine[] {
  const x = String(before ?? "").split("\n"), y = String(after ?? "").split("\n");
  const had = new Set(x), has = new Set(y);
  return [...x.filter((l) => !has.has(l)).map((text) => ({ op: "-" as const, text })), ...y.filter((l) => !had.has(l)).map((text) => ({ op: "+" as const, text }))];
}

/** The evidence in short chips: "4 calls", "3 accounts", "2 sources". Pure. */
export function evidenceChips(e: Evidence | null | undefined): string[] {
  const c = e?.counts ?? {};
  const n = (k: keyof NonNullable<Evidence["counts"]>, one: string) => (c[k] ? `${c[k]} ${one}${c[k] === 1 ? "" : "s"}` : null);
  return [n("mentions", "mention"), n("calls", "call"), n("emails", "email"), n("accounts", "account"), n("deals", "deal"),
    e?.sources?.length ? `${e.sources.length} source${e.sources.length === 1 ? "" : "s"}` : null].filter(Boolean) as string[];
}

/**
 * A new file as a document, for its suggested update (GET-1425): its title, the first lines of its
 * text, its sections, and how many lines it adds, never the front matter. Pure.
 */
export function newFileOutline(text: string | null | undefined, fallbackTitle = ""): { title: string; lead: string | null; sections: string[]; lines: number } {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const body = t.replace(/^\uFEFF?---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, "");
  const lines = body.split("\n");
  const h1 = lines.find((l) => /^# /.test(l));
  const sections = lines.filter((l) => /^## /.test(l)).map((l) => l.replace(/^##\s+/, "").trim()).filter((h) => h && !/^(related|evidence)$/i.test(h));
  const firstSection = lines.findIndex((l) => /^## /.test(l));
  const lead = lines.slice(0, firstSection < 0 ? undefined : firstSection).filter((l) => l.trim() && !/^#/.test(l) && !/^_.*_$/.test(l.trim()))
    .map((l) => l.replace(/^[-*]\s+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim()).join(" ").trim();
  return { title: h1 ? h1.replace(/^#\s+/, "").trim() : fallbackTitle, lead: lead ? (lead.length > 220 ? `${lead.slice(0, 219)}…` : lead) : null, sections, lines: t.split("\n").filter((l, i, all) => i < all.length - 1 || l).length };
}

// ── The research setup (PR 2) ───────────────────────────────────────────────

export type SetupStatus = "pending" | "running" | "waiting" | "done" | "skipped" | "needs_agent" | "failed";
export type SetupStep = { id: string; label: string; status: SetupStatus; note: string | null; proposals: number; reason?: "website"; at?: string; files?: string[] };
export type SetupRun = { id: string; mode: "agent" | "server"; status: "queued" | "running" | "waiting" | "done" | "canceled"; created_at: string; finished_at: string | null };
export type BrainSetupState = { run: SetupRun | null; steps: SetupStep[]; website: string | null; company: string | null; ai_source: string; web_search: boolean; rights?: BrainRights;
  /** What was handed over at "Create your Brain" (GET-1518): the connected repo and the run's links. */
  sources?: { repo: string | null; links: string[] } };

/** What a person pastes into their agent. */
export const AGENT_SETUP_PROMPT = 'Set up our GTM Brain in Root: call brain { action: "setup" } and work through the steps.';

/** The steps that need a web search when the server has none. */
const WEB_STEPS = new Set(["competitors", "stack", "keywords"]);

/** Is the server still working on this run? Pure. */
export const setupLive = (run: SetupRun | null) => !!run && run.mode === "server" && ["queued", "running", "waiting"].includes(run.status);

/** How many steps are done. Pure. */
export const setupDone = (steps: SetupStep[]) => steps.filter((s) => s.status === "done").length;

/** The short tag on a step: how many files it wrote (GET-1425: setup writes, it does not suggest), or that it needs the agent. Pure. */
export function stepTag(step: SetupStep, webSearch: boolean): string | null {
  if (step.proposals > 0) return `${step.proposals} written`;
  if (step.status === "needs_agent") return "Agent";
  if (step.status === "pending" && !webSearch && WEB_STEPS.has(step.id)) return "Agent";
  return null;
}

/** "3 suggested updates". Pure. */
export const brainUpdatesLine = (n: number) => `${n} suggested update${n === 1 ? "" : "s"}`;

// Brain files live only in the GTM Brain (GET-1409, GET-1410): a competitor page (a context file in the
// Competitors folder) and every other brain file (the "GTM Brain" folder) are not listed in the Wiki
// or Artifacts > Pages, and an old link to one opens it here.

/** The folders brain files are kept in (core's COMPETITOR_FOLDER and BRAIN_FOLDER). */
export const COMPETITOR_PAGE_FOLDER = "Competitors";
export const BRAIN_PAGE_FOLDER = "GTM Brain";
/** Is this context file a brain file (a competitor page, or any other)? Pure. */
export const isCompetitorPage = (f: { folder?: string | null } | null | undefined) => !!f && (f.folder === COMPETITOR_PAGE_FOLDER || f.folder === BRAIN_PAGE_FOLDER);

/** Where an old link to a brain file goes: the GTM Brain, which opens it by id. Pure. */
export const brainCompetitorHref = (fileId: string) => `/brain?id=${encodeURIComponent(fileId)}`;

/** An opened context file that is a brain file: where it opens instead (the GTM Brain), else null. Pure. */
export function competitorPageTarget(f: { id: string; folder?: string | null } | null | undefined): string | null {
  return f && isCompetitorPage(f) ? brainCompetitorHref(f.id) : null;
}

// ── A drafted page (GET-1174): Root wrote it, the person confirms it (GET-1424) ──────────────
// The company page is written from the website and starts with a mark and a "Draft by …" line until
// someone confirms it. The editor never shows them: a banner says where it came from, Confirm drops them.

export const DRAFT_MARK = "<!-- root:draft -->";

/** A file body split into its draft head (the mark and its note) and the text to edit, with the site it was written from. Pure. */
export function splitDraft(body: string): { head: string; text: string; source: string | null } {
  const b = String(body ?? "");
  if (!b.trimStart().startsWith(DRAFT_MARK)) return { head: "", text: b, source: null };
  const m = /^\s*<!-- root:draft -->[ \t]*\r?\n(?:\s*>\s*(Draft[^\n]*)\r?\n)?\s*/.exec(b);
  const head = m ? m[0] : DRAFT_MARK;
  const source = /written from ([^\s]+?)\.(?:\s|$)/.exec(m?.[1] ?? "")?.[1] ?? null;
  return { head, text: b.slice(head.length), source };
}

/** A file's text without its front matter (the --- block at the top). Pure. */
export function withoutFrontMatter(text: string | null | undefined): string {
  const t = String(text ?? "");
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(t);
  return (m ? t.slice(m[0].length) : t).trim();
}

/** A file's text for reading in hover previews: no front matter, no draft mark, and no leading H1. Pure. */
export function readableBody(text: string | null | undefined): string {
  return withoutFrontMatter(text)
    .replace(/^<!--\s*root:draft\s*-->\s*\n?/, "")
    .replace(/^>\s*Draft by Root[^\n]*\n+/, "")
    .replace(/^#\s+[^\n]*\n+/, "")
    .trim();
}
