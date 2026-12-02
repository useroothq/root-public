// Settings > Team > one person (GET-1120): an admin's view of their agents, what those agents did and
// worked on, and the documents they can read. Usage only, no content. Reads /api/usage/team/:userId.
// Drawn like the app's list pages: a view tab per subject over a flat table, as Documents and Events.
import { UserAvatar } from "@/components/ui/character-avatar";
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Link } from "react-router-dom";
import { ViewTabs } from "@/components/ui/view-tabs";
import { cn } from "@/lib/utils";
import { freshAccessToken } from "@/lib/freshToken";
import { when } from "@/lib/format";
import { aboutHref, aboutLabel, type About } from "@/lib/apiActivity";
import { t as tr, useT, type TFn, type TKey } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
/** A route as a person reads it. One we haven't named shows its last word. */
const TOOL_LABEL: Record<string, TKey> = {
  context: "settings.teamMember.tool.context", accounts: "settings.teamMember.tool.context", attention: "settings.teamMember.tool.attention", record: "settings.teamMember.tool.record", observations: "settings.teamMember.tool.record",
  deals: "settings.teamMember.tool.deals", query: "settings.teamMember.tool.query", tasks: "settings.teamMember.tool.tasks", insights: "settings.teamMember.tool.insights", intelligence: "settings.teamMember.tool.intelligence",
  "company-documents": "settings.teamMember.tool.wiki", wiki: "settings.teamMember.tool.wiki", notes: "settings.teamMember.tool.notes", score: "settings.teamMember.tool.score", rules: "settings.teamMember.tool.rules", enrich: "settings.teamMember.tool.enrich", "rev-plays": "settings.teamMember.tool.revPlays",
};
const toolLabel = (t: TFn, route: string) => { const part = route.replace(/^[A-Z]+\s+/, "").replace(/^\/v2\//, "").split("/")[0]; return TOOL_LABEL[part] ? t(TOOL_LABEL[part]) : part.replace(/-/g, " "); };

type Detail = {
  last_active_at: string | null; calls_7d: number; calls_30d: number;
  agents: { name: string; last_at: string }[];
  tools: { route: string; calls: number }[];
  accounts: (NonNullable<About> & { at: string })[];
  calls: { id: string; at: string; route: string; target: string | null; about: About; status: number; client: string | null }[];
  documents: { id: string; title: string; folder: string; shared: string; updated_at: string }[];
  keys: { id: string; name: string; created_at: string; revoked: boolean; expires_at: string | null }[];
};

type Tab = "assigned" | "activity" | "agents" | "accounts" | "documents" | "access";
type Assignment = { id: string; kind: "skill" | "pin"; title: string; body: string; audience: string; target_user_id: string | null; own?: boolean };
const KIND_LABEL: Record<Assignment["kind"], TKey> = { skill: "settings.teamMember.kindSkill", pin: "settings.teamMember.kindPin" };

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiUrl}${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${(await freshAccessToken()) ?? ""}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail ?? body.error ?? tr("settings.teamMember.genericError"));
  return body as T;
}
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_180px_130px]";

/** The Wiki table: a quiet header, then hairline rows. */
function Table({ head, rows, empty }: { head: [string, string, string]; rows: { key: string; name: ReactNode; type: ReactNode; when: ReactNode }[]; empty: string }) {
  return <>
    <div className={cn(COLUMNS, "border-b border-border/70 py-2 text-[11.5px] font-medium text-muted-foreground/70")}>
      <span>{head[0]}</span><span className="hidden sm:block">{head[1]}</span><span className="text-right sm:text-left">{head[2]}</span>
    </div>
    {rows.length ? rows.map((r) => (
      <div key={r.key} className={cn(COLUMNS, "min-h-10 border-b border-border/50 text-[13px] transition-colors duration-fast hover:bg-hover")}>
        <span className="min-w-0 truncate text-foreground">{r.name}</span>
        <span className="hidden truncate text-[12.5px] text-muted-foreground sm:block">{r.type}</span>
        <span className="text-right text-[12.5px] tabular-nums text-muted-foreground sm:text-left">{r.when}</span>
      </div>
    )) : <p className="py-10 text-center text-[13px] text-muted-foreground">{empty}</p>}
  </>;
}

export function TeamMember({ workspaceId, userId, name, email, avatar, role }: {
  workspaceId: string; userId: string; name: string; email: string; avatar?: string | null; role: string;
}) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("assigned");
  const cache = useQueryClient();
  const [reading, setReading] = useState<Assignment | null>(null);
  const assignedKey = ["team-member-assigned", workspaceId, userId];
  const assigned = useQuery({ queryKey: assignedKey, enabled: !!workspaceId, queryFn: () => api<{ assignments: Assignment[] }>(`/v2/assignments?workspaceId=${workspaceId}&user=${userId}`) });
  const list = assigned.data?.assignments ?? [];
  async function remove(a: Assignment) {
    if (!window.confirm(t("settings.teamMember.confirmRemove", { title: a.title }))) return;
    await api(`/v2/assignments/${a.id}/remove?workspaceId=${workspaceId}`, { method: "POST", body: "{}" }).catch((e) => toast.error((e as Error).message));
    await cache.invalidateQueries({ queryKey: assignedKey });
  }
  const q = useQuery({
    queryKey: ["team-member", workspaceId, userId], enabled: !!workspaceId,
    queryFn: async (): Promise<Detail> => {
      const res = await fetch(`${apiUrl}/api/usage/team/${userId}?workspaceId=${workspaceId}`, { headers: { Authorization: `Bearer ${(await freshAccessToken()) ?? ""}` } });
      if (!res.ok) throw new Error(res.status === 404 ? t("settings.teamMember.gone") : t("settings.teamMember.loadFailed"));
      return res.json();
    },
  });
  const d = q.data;
  const facts = d ? [t("settings.teamMember.lastActive", { when: d.last_active_at ? when(d.last_active_at) : t("settings.teamMember.never") }), t("settings.teamMember.calls7d", { count: d.calls_7d }), t("settings.teamMember.calls30d", { count: d.calls_30d })] : [];
  return <div className="px-6 pb-10 pt-5">
    <div className="flex flex-wrap items-center gap-3">
      <UserAvatar id={userId} email={email} name={name} src={avatar} size={32} />
      <div className="min-w-0 flex-1"><div className="truncate text-[15px] font-medium text-foreground">{name || email}</div><div className="truncate text-[12px] text-muted-foreground">{[role, email].filter(Boolean).join(" · ")}</div></div>
      <div className="text-[12.5px] tabular-nums text-muted-foreground">{facts.join(" · ")}</div>
    </div>
    {q.error && <p role="alert" className="mt-6 text-[13px] text-risk">{(q.error as Error).message}</p>}
    {q.isLoading && <p className="mt-6 text-[13px] text-muted-foreground">{t("common.loading")}</p>}
    {d && <>
      <ViewTabs<Tab> aria-label={t("settings.teamMember.aboutPerson")} className="mb-3 mt-5" value={tab} onChange={setTab} options={[
        { value: "assigned", label: t("settings.teamMember.tabSkills"), count: list.length },
        { value: "activity", label: t("settings.teamMember.tabActivity"), count: d.calls.length },
        { value: "agents", label: t("settings.teamMember.tabAgents"), count: d.agents.length },
        { value: "accounts", label: t("settings.teamMember.tabWorkedOn"), count: d.accounts.length },
        { value: "documents", label: t("settings.teamMember.tabWiki"), count: d.documents.length },
        { value: "access", label: t("settings.teamMember.tabAccess"), count: d.keys.length },
      ]} />
      {tab === "assigned" && <>
        <Table head={[t("settings.teamMember.name"), t("settings.teamMember.type"), t("settings.teamMember.for")]} empty={t("settings.teamMember.nothingAssigned")} rows={list.map((a) => ({
          key: a.id, name: a.kind === "skill" ? <Link to={`/artifacts?tab=skills&skill=${a.id}`} className="hover:underline">{a.title}</Link> : <button type="button" onClick={() => setReading(a)} className="truncate text-left hover:underline">{a.title}</button>, type: a.own ? t("settings.teamMember.ownSkill") : t(KIND_LABEL[a.kind]), when: a.own ? t("settings.teamMember.madeByThem") : a.target_user_id ? t("settings.teamMember.thisPerson") : a.audience,
        }))} />
      </>}
      {tab === "activity" && <Table head={[t("settings.teamMember.action"), t("settings.teamMember.agent"), t("settings.teamMember.when")]} empty={t("settings.teamMember.nothingYet")} rows={d.calls.map((c) => ({
        key: c.id, name: [toolLabel(t, c.route), c.about?.name].filter(Boolean).join(" · "), type: c.client ?? "", when: when(c.at),
      }))} />}
      {tab === "agents" && <>
        <Table head={[t("settings.teamMember.agent"), "", t("settings.teamMember.lastRun")]} empty={t("settings.teamMember.notConnected")} rows={d.agents.map((a) => ({ key: a.name, name: a.name, type: "", when: when(a.last_at) }))} />
        {d.tools.length > 0 && <div className="mt-6"><Table head={[t("settings.teamMember.usesMost"), "", t("settings.teamMember.calls")]} empty="" rows={d.tools.map((x) => ({ key: x.route, name: toolLabel(t, x.route), type: "", when: x.calls }))} /></div>}
      </>}
      {tab === "accounts" && <Table head={[t("settings.teamMember.name"), t("settings.teamMember.type"), t("settings.teamMember.lastWorkedOn")]} empty={t("settings.teamMember.nothingYet")} rows={d.accounts.map((a) => {
        const to = aboutHref(a);
        return { key: a.id, name: to ? <Link to={to} className="hover:underline">{aboutLabel(a, null)}</Link> : aboutLabel(a, null), type: a.type === "company" ? t("settings.teamMember.account") : a.type === "person" ? t("settings.teamMember.person") : t("settings.teamMember.deal"), when: when(a.at) };
      })} />}
      {tab === "documents" && <Table head={[t("settings.teamMember.name"), t("settings.teamMember.folder"), t("settings.teamMember.sharedWith")]} empty={t("settings.teamMember.noWiki")} rows={d.documents.map((f) => ({
        key: f.id, name: <Link to={`/wiki?file=${f.id}`} className="hover:underline">{f.title}</Link>, type: f.folder, when: f.shared,
      }))} />}
      {tab === "access" && <Table head={[t("settings.teamMember.key"), t("settings.teamMember.status"), t("settings.teamMember.added")]} empty={t("settings.teamMember.noKeys")} rows={d.keys.map((k) => ({ key: k.id, name: k.name, type: k.revoked ? t("settings.teamMember.revoked") : t("settings.teamMember.active"), when: when(k.created_at) }))} />}
    </>}
    <Dialog open={!!reading} onOpenChange={(o) => { if (!o) setReading(null); }}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto sm:max-w-[560px]">
        <DialogHeader><DialogTitle className="text-[16px] font-medium">{reading?.title}</DialogTitle></DialogHeader>
        <p className="mt-1 text-[12px] text-muted-foreground">{reading?.own ? t("settings.teamMember.madeByThem") : reading?.audience}</p>
        <p className="mt-4 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">{reading?.body}</p>
        {reading && !reading.own && <div className="mt-5 flex justify-end"><Button variant="ghost" size="sm" className="text-muted-foreground hover:text-risk" onClick={() => { void remove(reading); setReading(null); }}>{t("settings.teamMember.remove")}</Button></div>}
      </DialogContent>
    </Dialog>
  </div>;
}

/** The Team page's log (GET-1122): what went out, with a way back for anything assigned. */
export function TeamChanges({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const cache = useQueryClient();
  const key = ["team-changes", workspaceId];
  const q = useQuery({ queryKey: key, enabled: !!workspaceId, queryFn: () => api<{ changes: { id: string; action: string; subject: string; audience: string | null; assignment_id: string | null; rolled_back_at: string | null; created_at: string }[] }>(`/v2/changes?workspaceId=${workspaceId}`) });
  const undo = async (id: string) => { await api(`/v2/changes/${id}/rollback?workspaceId=${workspaceId}`, { method: "POST", body: "{}" }).catch((e) => toast.error((e as Error).message)); await cache.invalidateQueries({ queryKey: key }); };
  const words = (a: string) => a.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  const rows = (q.data?.changes ?? []).slice(0, 15).map((c) => ({
    key: c.id, name: `${words(c.action)}: ${c.subject}`, type: c.audience ?? "",
    when: c.rolled_back_at ? t("settings.teamMember.rolledBack") : c.assignment_id && !c.action.startsWith("rolled") ? <button type="button" className="hover:text-foreground hover:underline" onClick={() => void undo(c.id)}>{when(c.created_at)} · {t("settings.teamMember.undo")}</button> : when(c.created_at),
  }));
  return rows.length ? <div className="mt-6"><Table head={[t("settings.teamMember.changes"), t("settings.teamMember.reached"), t("settings.teamMember.when")]} empty="" rows={rows} /></div> : null;
}
