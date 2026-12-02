// The Logs drawer's Views tab (GET-1220): who opened which record, page or document. The pure
// parts: the query string, and how a row reads. The API (GET /api/usage/views) does the rest.
// Labels follow the app language (GET-1216); a custom object's name is workspace data and is not.
import { t } from "../i18n/i18n.ts";
import type { TKey } from "../i18n/keys.ts";

export type ViewActor = { kind: string; user_id: string | null; name: string | null; key_id: string | null; key_name: string | null };
export type ViewTarget = { kind: string; id: string | null; name: string | null; private: boolean };
export type ViewRow = { id: string; at: string; actor: ViewActor; surface: string; target: ViewTarget; list_count: number | null; route: string | null };
export type ViewsPage = { views: ViewRow[]; next_before: string | null; people?: { id: string; name: string | null }[]; keys?: { id: string; name: string | null }[] };
/** actor is "user:<id>" or "key:<id>"; target is a record id. */
export type ViewFilters = { actor?: string; target?: string; surface?: string };

const surface = (id: string, key: TKey) => ({ id, get label() { return t(key); } });
export const SURFACES: { id: string; label: string }[] = [
  surface("app", "logs.views.surface.app"), surface("api", "logs.views.surface.api"),
  surface("mcp", "logs.views.surface.mcp"), surface("agent", "logs.views.surface.agent"),
];
const KIND: Record<string, TKey> = {
  company: "logs.views.kind.company", person: "logs.views.kind.person", deal: "logs.views.kind.deal",
  document: "logs.views.kind.document", page: "logs.views.kind.page", meeting: "logs.views.kind.meeting",
};

/** The query for a page of views: set filters only, then the cursor. */
export function viewsQuery(f: ViewFilters = {}, before?: string | null, csv = false): string {
  const p = new URLSearchParams();
  if (f.actor) p.set("actor", f.actor);
  if (f.target) p.set("target", f.target);
  if (f.surface) p.set("surface", f.surface);
  if (before) p.set("before", before);
  if (csv) p.set("format", "csv");
  return p.toString();
}

export const kindLabel = (k: string): string =>
  (KIND[k] ? t(KIND[k]) : undefined) ?? (k.startsWith("record:") ? k.slice(7).replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : k);

export const surfaceLabel = (s: string): string => SURFACES.find(x => x.id === s)?.label ?? s;

/** Who opened it: the person, else the key, else the kind of caller. */
export function actorLabel(a: ViewActor): string {
  if (a.kind === "agent") return a.name ? t("logs.views.agentFor", { name: a.name }) : t("logs.views.agent");
  if (a.kind === "workspace_key") return a.key_name ?? t("logs.views.workspaceKey");
  if (a.kind === "oauth_app") return a.key_name ?? t("logs.views.connectedApp");
  if (a.kind === "api_key") return a.name ?? a.key_name ?? t("logs.views.apiKey");
  return a.name ?? t("logs.views.someone");
}

/** What was opened: a private record, a list, or the thing's name. */
export function targetLabel(v: ViewRow): string {
  if (v.target.private) return t("logs.views.privateRecord");
  const count = v.list_count ?? 0;
  if (!v.target.id) return v.target.kind === "person"
    ? t("logs.views.peopleList", { count })
    : t("logs.views.recordList", { count, kind: kindLabel(v.target.kind).toLowerCase() });
  return v.target.name ?? kindLabel(v.target.kind);
}

/** Whether the row's record can be filtered on: one named thing, not a list or a private record. */
export const canFilterTarget = (v: ViewRow): boolean => !!v.target.id && !v.target.private;

/** Whether this signed-in person may see the tab. The API refuses everyone else anyway. */
export function canSeeViews(user: { is_founder?: boolean; workspace_role?: string } | null | undefined): boolean {
  return !!user?.is_founder || ["founder", "owner", "admin"].includes(String(user?.workspace_role ?? "").toLowerCase());
}
