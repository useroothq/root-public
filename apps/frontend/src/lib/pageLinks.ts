// Where a page opens (GET-1379): pages live only in Artifacts. The old Pages area (/pages, the
// three-column wiki over the `documents` table) is gone; its addresses redirect here so no link 404s.
// Pure, so node --test runs it (tests/pageLinks.test.ts).

/** Artifacts > Pages, the list. */
export const PAGES_LIST = "/artifacts?tab=pages";

/** A page an agent or a workflow wrote (a row in `documents`): its own address inside Artifacts. */
export const pageHref = (id: string, suffix = "") => `/artifacts/pages/${encodeURIComponent(id)}${suffix}`;

/** A page opened in Artifacts > Pages' side panel, as a skill opens in Skills (GET-1386). */
export const pagePanelHref = (id: string) => `${PAGES_LIST}&page=${encodeURIComponent(id)}`;

const REPORT_SERIES = new Set(["pipeline", "forecast", "win_loss", "market_read", "team", "role", "changes"]);
type Doc = { kind: string; series?: string | null; subject_entity_id?: string | null; title?: string | null; sections?: { blocks?: { type?: string }[] | null }[] | null };
/**
 * A report opens in the report view under Reports; every other page opens in Pages' side panel (GET-1386).
 * A report: kind report, a report series (Win/loss, Pipeline, Forecast…), a workflow digest (an account
 * summary with no account), or stat tiles. A page kept current (series page:<key>) is a page whatever its
 * kind. The same rule as core's isReportDocument. Pure.
 */
/** Writers that are a person or their agent: what they save stays a page (unless a report series or stat tiles). */
const AGENT_WRITERS = new Set(["plugin", "web_agent", "person"]);
export function isReportDoc(doc: Doc): boolean {
  const series = String(doc.series ?? "");
  if (series.startsWith("page:")) return false;
  if (REPORT_SERIES.has(series)) return true;
  const tiles = (doc.sections ?? []).some(sec => (sec.blocks ?? []).some(b => b?.type === "metrics"));
  if (AGENT_WRITERS.has(String((doc as { written_by?: string | null }).written_by ?? ""))) return tiles;
  if (doc.kind === "report") return true;
  if (doc.kind === "account_summary" && !doc.subject_entity_id) return true;
  return tiles;
}

/** Where a document opens: a report in the report view, a page in Pages' side panel. Pure. */
export const docHref = (doc: Doc & { id: string }) => (isReportDoc(doc) ? pageHref(doc.id) : pagePanelHref(doc.id));

/** A Wiki file (the context library) opened inside Artifacts > Pages. */
export const fileHref = (id: string) => `${PAGES_LIST}&file=${encodeURIComponent(id)}`;

/** An old /pages or /docs address, as its Artifacts address: the id, query and section anchor kept. */
export function legacyPageTarget(pathname: string, search = "", hash = ""): string {
  const m = /^\/(?:pages|docs)\/([^/?#]+)\/?$/.exec(pathname);
  if (!m) return PAGES_LIST;
  return pageHref(decodeURIComponent(m[1]), `${search}${hash}`);
}

/** The kinds Artifacts > Pages lists, in folder order, by their folder name. Call notes and scores
 *  stay on Meetings (one per call would bury the rest); they still open at their Artifacts address. */
export const AGENT_PAGE_FOLDERS: [kind: string, folder: string][] = [
  // kind report here is only a page kept current (the Objection playbook): reports live under Reports.
  ["report", "Pages"], ["brief", "Briefs"], ["plan", "Account plans"], ["meeting_brief", "Meeting briefs"],
  ["objection_prep", "Objection prep"], ["account_summary", "Account summaries"],
];

type Person = { id: string; name: string; avatar?: string | null };
type AgentDoc = { id: string; kind: string; series?: string | null; subject_entity_id?: string | null; title: string; headline?: string | null; created_at?: string | null; updated_at?: string | null; status?: string | null; subject?: { name?: string | null } | null;
  /** Whose agent or workflow wrote it (GET-1386). */
  author?: Person | null };
type Row = { key: string; title: string; href: string; type: string; updated?: string | null; created?: string | null; createdBy?: string | null; creator?: Person | null };

/**
 * Pages agents and workflows wrote, as Artifacts > Pages folders: one per kind, newest first. Reports are
 * not pages: they are under Reports (GET-1386). A row opens in the side panel. They are shared with the
 * workspace, so the Private scope shows none of them. Pure.
 */
export function agentPageFolders(docs: AgentDoc[] | null | undefined, scope: "all" | "private" | "workspace"): { name: string; rows: Row[] }[] {
  if (scope === "private") return [];
  const live = (docs ?? []).filter(d => (!d.status || d.status === "live") && !isReportDoc(d));
  const at = (d: AgentDoc) => Date.parse(d.updated_at ?? d.created_at ?? "") || 0;
  return AGENT_PAGE_FOLDERS.flatMap(([kind, name]) => {
    const rows = live.filter(d => d.kind === kind).sort((a, b) => at(b) - at(a)).map(d => ({
      key: `doc:${d.id}`, title: d.title || name, href: pagePanelHref(d.id),
      type: d.subject?.name ? `Workspace · ${d.subject.name}` : "Workspace",
      updated: d.updated_at ?? d.created_at ?? null, created: d.created_at ?? null,
      createdBy: d.author?.name ?? null, creator: d.author ?? null,
    }));
    return rows.length ? [{ name, rows }] : [];
  });
}

const KIND_NAMES: Record<string, string> = {
  brief: "Brief", plan: "Account plan", report: "Report", meeting_brief: "Meeting brief", objection_prep: "Objection prep",
  call: "Call", account_summary: "Account summary", call_summary: "Call summary", call_score: "Call score", brain_page: "Brain page",
};
const SERIES_NAMES: Record<string, string> = {
  pipeline: "Pipeline report", forecast: "Forecast", win_loss: "Win/loss report", market_read: "Market read",
  team: "Team report", role: "Role report", changes: "What changed",
};

/** The reports agents and workflows wrote, for Artifacts > Reports, newest first (GET-1386). Pure. */
export function reportDocs<T extends AgentDoc>(docs: T[] | null | undefined): T[] {
  const at = (d: AgentDoc) => Date.parse(d.updated_at ?? d.created_at ?? "") || 0;
  return (docs ?? []).filter(d => (!d.status || d.status === "live") && isReportDoc(d)).sort((a, b) => at(b) - at(a));
}

/**
 * What a page is, in a word or two (GET-1382): a report says which report ("Win/loss report"). A
 * workflow digest saved before GET-1382 is an account summary with no account: it is a report, and a
 * win/loss one by its title. Pure.
 */
export function pageKindLabel(doc: { kind: string; series?: string | null; subject_entity_id?: string | null; title?: string | null }): string {
  // A page kept current (the Objection playbook) is a page, whatever kind it was filed as (GET-1386).
  if (String(doc.series ?? "").startsWith("page:")) return "Page";
  const digest = doc.kind === "account_summary" && !doc.subject_entity_id;
  if (doc.kind !== "report" && !digest) return KIND_NAMES[doc.kind] ?? "Page";
  const series = doc.series ?? (/win\s*\/?\s*loss/i.test(doc.title ?? "") ? "win_loss" : null);
  return (series && SERIES_NAMES[series]) || "Report";
}
