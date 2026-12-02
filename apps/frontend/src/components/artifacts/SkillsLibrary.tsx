// Artifacts > Skills (GET-1250): the skills and guidelines agents carry, in one list. A row opens in the
// side panel on the right, as a task does in the Inbox; the list stays. An operator sees every one and
// edits it in the panel: the change is logged (changes) and every agent it reaches gets the new text on
// its next run (my_desk). A member sees what reaches them and edits only their own.
// Three groups, like Lightfield (GET-1338): Workspace, Personal, and System. System shows only the general
// tools (create a skill, a dashboard, a visual report, score accounts, build the ICP); the API leaves the
// GTM job skills out, they are for agents only. A System skill is read-only; Copy makes one of the same name.
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Calendar, ChevronRight, Copy, FileText, History, Sparkles, Tag, Type, UserRound, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Prose } from "@/components/AgentMarkdown";
import { Field, PanelSection, SidePanel } from "@/components/inbox/SidePanel";
import { PeopleStack, PermissionsButton, PersonPhoto } from "@/components/knowledge/DocPermissions";
import type { DocPerson } from "@/lib/docReaders";
import { cn } from "@/lib/utils";
import { fieldCls } from "@/components/settings/SettingsKit";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { when } from "@/lib/format";
import { TEAMS } from "@/lib/knowledge";
import { inScope, scopeOf, skillGroupOf, SKILL_GROUPS, skillKindLabel } from "@/lib/artifactScope";
import { appLocale } from "@/i18n/languages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
type Kind = "skill" | "pin";
export type SkillRow = {
  id: string; kind: Kind; title: string; body: string; audience: string; own: boolean; updated_at: string;
  target_user_id?: string | null; target_role?: string | null; created_by?: string | null; opens_30d?: number; used_by?: string[];
  /** The people it reaches, as faces (GET-1250). */
  shared?: DocPerson[];
  /** Ships with Root (GET-1338): read-only, for everyone, with its reference files. */
  system?: boolean; description?: string; references?: string[];
  /** Created by and Created, as on Pages (GET-1340). */
  created_at?: string | null; creator?: DocPerson | null;
};
/** Who a new one reaches: everyone, a role, or (a skill only) the writer alone. */
type Reach = "everyone" | "me" | string;
/** One version of a skill (GET-1250): what it said, who changed it, and whether it can be undone. */
type Version = { id: string; action: "created" | "updated" | "removed" | "restored"; at: string; by: string | null; title: string | null; body: string | null; undone: boolean; can_undo: boolean };
const ACTION_LABEL: Record<Version["action"], string> = { created: "Created", updated: "Edited", removed: "Removed", restored: "Restored" };
type Draft = { id: string | null; kind: Kind; title: string; body: string; reach: Reach; own: boolean };

/** A member's own skill reads Only me to them; to an operator it names whose it is. */
const forWhom = (s: SkillRow, operator: boolean) => (s.own ? (operator ? `Only ${s.audience}` : "Only me") : s.audience);

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiUrl}${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${(await freshAccessToken()) ?? ""}`, ...init.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail ?? body.error ?? `Request failed (${res.status}).`);
  return body as T;
}

export function SkillsLibrary() {
  const { userData } = useAuth();
  const ws = userData?.workspace?.id ?? "";
  const role = String(userData?.workspace_role ?? "").toLowerCase();
  const operator = !!userData?.is_founder || ["founder", "owner", "admin"].includes(role);
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const openId = params.get("skill");
  // All / Private / Workspace, as on Pages: Private is Personal; Workspace is the team's and System.
  const scope = scopeOf(params.get("scope"));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const key = ["artifact-skills", ws, operator] as const;
  const q = useQuery({
    queryKey: key, enabled: !!ws,
    queryFn: async (): Promise<SkillRow[]> => operator
      ? (await call<{ skills: SkillRow[] }>(`/v2/assignments/skills?pins=1&workspaceId=${ws}`)).skills
      : (await call<{ items: SkillRow[] }>(`/v2/desk/library?workspaceId=${ws}`)).items,
  });
  const all = q.data ?? [];
  const open = openId ? all.find((s) => s.id === openId) ?? null : null;
  const setOpen = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("skill", id); else n.delete("skill"); return n; });
  useTopBarCrumbs([{ label: "Artifacts" }]);
  // Opening another row drops an unsaved edit of the last one.
  useEffect(() => { setDraft((d) => (d && !d.id ? d : null)); }, [openId]);

  const canEdit = (s: SkillRow) => !s.system && (operator ? true : s.own);
  const groups = SKILL_GROUPS.map((g) => ({ key: g.value, label: g.label, rows: all.filter((s) => skillGroupOf(s) === g.value && inScope(scope, g.value === "personal")) })).filter((g) => g.rows.length);

  // A System skill can't change: Copy makes one of the same name, which takes over. An operator's copy is
  // the workspace's, for everyone; a member's is their own.
  async function copy(s: SkillRow) {
    setBusy(true);
    try {
      const full = await call<{ body: string }>(`/v2/desk/skills/${encodeURIComponent(s.id)}?full=1&workspaceId=${ws}`);
      const saved = operator
        ? await call<SkillRow>(`/v2/assignments?workspaceId=${ws}`, { method: "POST", body: JSON.stringify({ kind: "skill", title: s.title, body: full.body, target_role: null }) })
        : await call<SkillRow>(`/v2/desk/skills?workspaceId=${ws}`, { method: "POST", body: JSON.stringify({ title: s.title, body: full.body }) });
      await cache.invalidateQueries({ queryKey: key });
      toast.success(operator ? `Copied to Workspace. Every agent uses your copy from its next run.` : `Copied to Personal. Your agent uses your copy from its next run.`);
      if (saved?.id) setOpen(saved.id);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  async function save(d: Draft) {
    setBusy(true);
    try {
      const fields = { title: d.title, body: d.body };
      // A member writes only their own skill, on their own desk. An operator edits any one through
      // assignments (logged, can be rolled back); a new Only-me skill still goes on their own desk.
      const ownDesk = operator ? !d.id && d.reach === "me" : true;
      const saved = ownDesk
        ? await call<SkillRow>(`/v2/desk/skills?workspaceId=${ws}`, { method: "POST", body: JSON.stringify({ id: d.id ?? undefined, ...fields }) })
        : await call<SkillRow>(`/v2/assignments?workspaceId=${ws}`, { method: "POST", body: JSON.stringify(d.id ? { id: d.id, ...fields } : { kind: d.kind, ...fields, target_role: d.reach === "everyone" ? null : d.reach }) });
      await cache.invalidateQueries({ queryKey: key });
      toast.success(ownDesk ? "Saved. Your agent gets it on its next run." : "Saved. Every agent it reaches gets it on its next run.");
      setDraft(null);
      if (saved?.id) setOpen(saved.id);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  async function remove(s: SkillRow) {
    setBusy(true);
    try {
      await call(`/v2/assignments/${s.id}/remove?workspaceId=${ws}`, { method: "POST", body: "{}" });
      await cache.invalidateQueries({ queryKey: key });
      toast.success(`Removed "${s.title}". Undo it in Changes.`);
      setOpen(null);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  const startEdit = (s: SkillRow) => setDraft({ id: s.id, kind: s.kind, title: s.title, body: s.body, reach: s.own ? "me" : s.target_role ?? "everyone", own: s.own });
  const close = () => { setDraft(null); setOpen(null); };

  const columns: Column<SkillRow>[] = [
    { key: "title", header: "Name", icon: Type, width: "30%", cell: (s) => <span className="block truncate font-medium text-foreground">{s.title}</span> },
    { key: "kind", header: "Type", icon: Tag, width: "10%", cell: (s) => <span className="text-ink-2">{skillKindLabel(s.kind)}</span> },
    { key: "shared", header: "Permissions", icon: Users, width: "20%", cell: (s) => <PermissionsButton people={s.shared ?? []} label={forWhom(s, operator)} /> },
    { key: "creator", header: "Created by", icon: UserRound, width: "16%", cell: (s) => <span className="flex min-w-0 items-center gap-2 text-muted-foreground">{s.creator && <PersonPhoto person={s.creator} size={20} />}<span className="truncate">{s.creator?.name ?? s.created_by ?? ""}</span></span> },
    { key: "created", header: "Created", icon: Calendar, width: "12%", cell: (s) => <span className="tabular-nums text-muted-foreground">{s.created_at ? new Date(s.created_at).toLocaleDateString(appLocale(), { month: "short", day: "numeric", year: "numeric" }) : ""}</span> },
    { key: "updated", header: "Updated", icon: Calendar, width: "12%", cell: (s) => <span className="tabular-nums text-muted-foreground">{when(s.updated_at)}</span> },
  ];
  const editing = draft && (!draft.id || draft.id === open?.id) ? draft : null;
  const panelOpen = !!editing || !!open;

  return <div className="flex h-full min-h-0 flex-col">
    {/* No count, search or New here (GET-1334): skills are written by the agent, like Pages. */}
    <div className="relative flex min-h-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">
        {q.isError ? <div role="alert" className="p-8 text-sm text-muted-foreground">{(q.error as Error).message}<button className="ml-3 underline" onClick={() => q.refetch()}>Try again</button></div>
          : <DataTable columns={columns} groups={groups} rowKey={(s) => s.id} onRowClick={(s) => setOpen(s.id)} loading={q.isLoading} grid minWidth={620} aria-label="Skills" empty={
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-16 text-center">
              <span className="mb-4 flex size-12 items-center justify-center rounded-xl border border-hairline bg-muted/30"><Sparkles className="size-5 text-muted-foreground" /></span>
              <h2 className="text-sm font-medium text-foreground">No skills yet</h2>
            </div>} />}
      </div>
      {panelOpen && (editing
        ? <EditPanel key={editing.id ?? "new"} draft={editing} setDraft={setDraft} operator={operator} busy={busy} onSave={() => void save(editing)} onCancel={() => (editing.id ? setDraft(null) : close())} />
        : open && <SidePanel key={open.id} icon={open.kind === "pin" ? BookOpen : Sparkles} title={open.title} onClose={close}
          footer={open.system ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void copy(open)}><Copy className="mr-1.5 h-3.5 w-3.5" />{operator ? "Copy to workspace" : "Copy to my skills"}</Button>
          : canEdit(open) ? <>
            {operator && !open.own && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(open)}>Remove</Button>}
            <Button size="sm" disabled={busy} onClick={() => startEdit(open)}>Edit</Button>
          </> : undefined}>
          <PanelSection title="Details">
            <Field icon={Tag} label="Type">{skillKindLabel(open.kind)}</Field>
            <Field icon={Users} label="Shared"><span className="flex min-w-0 items-center gap-2">{!!open.shared?.length && <PeopleStack people={open.shared} />}<span className="truncate">{forWhom(open, operator)}</span></span></Field>
            {open.created_by && <Field icon={UserRound} label="Created by">{open.created_by}</Field>}
            <Field icon={Calendar} label="Updated">{when(open.updated_at)}</Field>
            {operator && open.kind === "skill" && !open.system && <Field icon={Sparkles} label="Opens, 30 days">{open.opens_30d ?? 0}</Field>}
          </PanelSection>
          {open.system && !!open.description && <PanelSection title="When it's used"><p className="text-[13px] leading-relaxed text-ink-2">{open.description}</p></PanelSection>}
          {open.system && !!open.references?.length && <PanelSection title="Reference files">
            <ul className="flex flex-col">{open.references.map((r) => <li key={r} className="flex min-h-[32px] items-center gap-2 text-[13px] text-foreground"><FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" strokeWidth={1.75} />{r}</li>)}</ul>
          </PanelSection>}
          <PanelSection title={open.kind === "pin" ? "Guideline" : "Instructions"}><Prose text={open.body} /></PanelSection>
          {!open.system && (operator || open.own) && <SkillHistory ws={ws} skill={open} operator={operator} onUndone={() => cache.invalidateQueries({ queryKey: key })} />}
        </SidePanel>)}
    </div>
  </div>;
}

function EditPanel({ draft, setDraft, operator, busy, onSave, onCancel }: { draft: Draft; setDraft: (d: Draft) => void; operator: boolean; busy: boolean; onSave: () => void; onCancel: () => void }) {
  const reachOptions: { value: Reach; label: string }[] = [
    ...(operator ? [{ value: "everyone", label: "Everyone" }, ...TEAMS.map((t) => ({ value: t.value, label: t.label }))] : []),
    ...(draft.kind === "skill" ? [{ value: "me", label: "Only me" }] : []),
  ];
  const label = skillKindLabel(draft.kind);
  return <SidePanel icon={draft.kind === "pin" ? BookOpen : Sparkles} title={draft.id ? `Edit ${label.toLowerCase()}` : `New ${label.toLowerCase()}`} onClose={onCancel}
    footer={<>
      <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button size="sm" disabled={busy || !draft.title.trim() || !draft.body.trim()} onClick={onSave}>Save</Button>
    </>}>
    <div className="flex flex-col gap-4 px-4 py-4 text-[13px]">
      <label className="flex flex-col gap-1.5"><span className="text-muted-foreground">Title</span>
        <input className={fieldCls} value={draft.title} maxLength={200} onChange={(e) => setDraft({ ...draft, title: e.target.value })} autoFocus /></label>
      {!draft.id && reachOptions.length > 1 && <label className="flex flex-col gap-1.5"><span className="text-muted-foreground">For</span>
        <select className={fieldCls} value={draft.reach} onChange={(e) => setDraft({ ...draft, reach: e.target.value })}>
          {reachOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></label>}
      <label className="flex flex-col gap-1.5"><span className="text-muted-foreground">{draft.kind === "pin" ? "Guideline" : "Instructions"}</span>
        <textarea className={`${fieldCls} min-h-[420px] font-mono text-[12.5px] leading-relaxed`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
    </div>
  </SidePanel>;
}

/** Every version of the open skill, newest first. Click one to read what it said; an operator can undo the newest. */
function SkillHistory({ ws, skill, operator, onUndone }: { ws: string; skill: SkillRow; operator: boolean; onUndone: () => void }) {
  const cache = useQueryClient();
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = ["artifact-skill-history", ws, skill.id, skill.updated_at] as const;
  const q = useQuery({
    queryKey: key, enabled: !!ws,
    queryFn: async () => (await call<{ history: Version[] }>(operator ? `/v2/assignments/${skill.id}/history?workspaceId=${ws}` : `/v2/desk/skills/${skill.id}/history?workspaceId=${ws}`)).history,
  });
  async function undo(v: Version) {
    setBusy(true);
    try {
      await call(`/v2/changes/${v.id}/rollback?workspaceId=${ws}`, { method: "POST", body: "{}" });
      toast.success("Undone. Agents get the earlier text on their next run.");
      await Promise.all([cache.invalidateQueries({ queryKey: ["artifact-skill-history", ws, skill.id] }), onUndone()]);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  const versions = q.data ?? [];
  return <PanelSection title="History">
    {q.isLoading ? <p className="text-[12.5px] text-muted-foreground">Loading…</p>
      : q.isError ? <p role="alert" className="text-[12.5px] text-risk">{(q.error as Error).message}</p>
      : !versions.length ? <p className="text-[12.5px] text-muted-foreground">No history yet.</p>
      : <ol className="flex flex-col">{versions.map((v) => {
        const open = shown === v.id;
        return <li key={v.id} className="border-b border-hairline last:border-b-0">
          <div className="flex min-h-[36px] items-center gap-2 text-[13px]">
            <button type="button" aria-expanded={open} onClick={() => setShown(open ? null : v.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-fast", open && "rotate-90")} />
              <History className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" strokeWidth={1.75} />
              <span className={cn("shrink-0", v.undone ? "text-muted-foreground line-through" : "text-foreground")}>{ACTION_LABEL[v.action] ?? v.action}</span>
              <span className="min-w-0 truncate text-muted-foreground">{[v.by, when(v.at)].filter(Boolean).join(" · ")}</span>
            </button>
            {operator && v.can_undo && v.action !== "created" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undo(v)}>Undo</Button>}
          </div>
          {open && v.body && <div className="mb-3 ml-[22px] rounded-lg bg-muted/40 px-3 py-2"><Prose text={v.body} /></div>}
        </li>;
      })}</ol>}
  </PanelSection>;
}
