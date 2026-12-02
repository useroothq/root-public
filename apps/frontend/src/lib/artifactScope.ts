// Artifacts (GET-1249, GET-1324): Dashboards, Reports and Skills, the base layer people and their agents read and
// write (Pages left in GET-1416: brain documents live in the GTM Brain; an old page link still opens its page). Each tab splits into Private (only me) and Workspace (shared). Pure, so node --test runs it.

export type ArtifactTab = "dashboards" | "reports" | "pages" | "skills";
export type ArtifactScope = "all" | "private" | "workspace";

export const ARTIFACT_TABS: { value: ArtifactTab; label: string }[] = [
  { value: "dashboards", label: "Dashboards" },
  { value: "reports", label: "Reports" },
  { value: "skills", label: "Skills" },
];

export const SCOPES: { value: ArtifactScope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "private", label: "Private" },
  { value: "workspace", label: "Workspace" },
];

/**
 * The open tab: ?tab=, else Pages for the old Wiki addresses, else Dashboards. "documents" was Pages' name.
 * Pages is no tab any more (GET-1416): "pages" only says an old link is opening a page (Artifacts shows
 * it in its reader over Reports) or a file (opened in the GTM Brain).
 */
export function artifactTabOf(tab: string | null, pathname: string): ArtifactTab {
  if (tab === "documents") return "pages";
  if (tab === "dashboards" || tab === "reports" || tab === "pages" || tab === "skills") return tab;
  return pathname === "/wiki" || pathname === "/knowledge" ? "pages" : "dashboards";
}

export const scopeOf = (v: string | null): ArtifactScope => (v === "private" || v === "workspace" ? v : "all");

/** A page shared with only me ("boxes" is the stored name for Only me). */
export const isPrivatePage = (f: { visibility: string }) => f.visibility === "boxes";

/** A skill someone wrote for themselves. */
export const isPrivateSkill = (s: { own: boolean }) => s.own;

export const inScope = (scope: ArtifactScope, isPrivate: boolean) => scope === "all" || (scope === "private") === isPrivate;

/**
 * Artifacts > Skills groups (GET-1338), like Lightfield: the team's and your own. System skills are for
 * agents only (GET-1386): they never show in the app, so they have no group here.
 */
export type SkillGroup = "workspace" | "personal" | "system";
export const SKILL_GROUPS: { value: SkillGroup; label: string }[] = [
  { value: "workspace", label: "Workspace" },
  { value: "personal", label: "Personal" },
];
// The general System skills sit under Workspace with the team's own (Bennet, 2026-11-17): every workspace has them.
export const skillGroupOf = (s: { own: boolean; system?: boolean }): SkillGroup => (s.system ? "workspace" : s.own ? "personal" : "workspace");

/** A pin is a standing instruction to agents: in the app it is a Guideline. */
export const skillKindLabel = (kind: "skill" | "pin") => (kind === "pin" ? "Guideline" : "Skill");

/** A dashboard (a live grid you come back to) or a report (a saved answer), GET-1324. Older rows are dashboards. */
export type ArtifactKind = "dashboard" | "report";
export const kindOf = (d: { kind?: string | null }): ArtifactKind => (d.kind === "report" ? "report" : "dashboard");

/** "Just now", "4 min ago": when the numbers on screen were loaded. */
export function loadedLabel(at: number, now: number) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/** The Filter on an open artifact (GET-1327): a time period the artifact reads as ownable.filters. */
export type ArtifactPeriod = "all" | "7d" | "30d" | "90d";
export const PERIODS: { value: ArtifactPeriod; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
];
export const periodOf = (v: string | null): ArtifactPeriod => (v === "7d" || v === "30d" || v === "90d" ? v : "all");
/** What the artifact gets: the period, and the day it starts (null for all time). */
export function artifactFilters(period: ArtifactPeriod, now: number) {
  const days = period === "all" ? 0 : Number(period.slice(0, -1));
  return { period, since: days ? new Date(now - days * 86_400_000).toISOString().slice(0, 10) : null };
}
