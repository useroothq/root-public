// Right sidebar card on Home: sales motion, Changelog, People, Agents, Sources.
import React, { useState } from "react";
import { usePref } from "@/hooks/usePref";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Bot, CalendarClock, Check, ChevronDown, Database, GitCommitHorizontal, Loader2, Pencil, Play, Plus, Users, Workflow } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useApi } from "@/lib/useApi";
import { InviteMemberButton } from "@/components/InviteMemberButton";
import { UserAvatar } from "@/components/ui/character-avatar";
import { type BrainOverview } from "@/lib/brain";
import { HomeAgentSetup } from "@/components/home/HomeAgentSetup";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ClientLogo } from "@/components/connect/shared";
import { triggerWords, type TeamWorkflow } from "@/components/workflows/teamWorkflows";
import { useTeamWorkflowList } from "@/components/workflows/useTeamWorkflows";
import { TeamWorkflowEditor } from "@/components/workflows/TeamWorkflowEditor";
import { isExpired, type ApiKeyRow } from "@/lib/apiKeys";
import { loadAgentPolicy, summarizeAgentPolicy } from "@/lib/agentPolicy";
import { HomeLivePulseCard } from "@/components/shell/LivePulse";
import { CompactWorkflowModal } from "@/components/workflows/CompactWorkflowModal";
import type { RootWorkflow } from "@/lib/workflowsStore";

/** The motions a repo can run. Until templates land, the pick is kept in this browser. */
export const MOTIONS = [
  { id: "founder-led", label: "Founder-led sales", hint: "One seller, no RevOps yet" },
  { id: "series-a", label: "First RevOps hire, Series A", hint: "One set of definitions everyone agrees on" },
  { id: "plg", label: "PLG to sales-assist", hint: "Signups meet a sales team" },
] as const;

/** "3h ago", "2d ago": short and plain. */
function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

type Member = { user_id: string; role?: string | null; users?: { id: string; name: string | null; email: string; profile_picture_url: string | null } | null };
type Connection = { id: string; name?: string; scope?: string; provider: { display_name: string; logo_url?: string | null; category?: string | null }; last_synced_at: string | null };

const cardCls = "root-card";
const cardRow = "flex items-center justify-between gap-2 px-3.5 py-2.5";
const cardLink = `${cardRow} text-foreground no-underline transition-colors hover:bg-hover/60`;

function useHomeAboutData() {
  const { ws, call } = useApi();
  const opts = { enabled: !!ws, staleTime: 30_000 };
  const brain = useQuery({ ...opts, queryKey: ["brain", ws], queryFn: () => call<BrainOverview>("/api/brain") });
  const members = useQuery({ ...opts, queryKey: ["members", ws], queryFn: () => call<{ members: Member[] }>(`/api/workspaces/${ws}/members`).catch(() => ({ members: [] })) });
  const agent = useQuery({ ...opts, queryKey: ["home-agent", ws], queryFn: () => call<{ agent: { connected: boolean; client: string | null } }>(`/api/connect/home-status?workspace_id=${ws}`).catch(() => null) });
  const apiKeys = useQuery({
    ...opts,
    queryKey: ["home-api-keys", ws],
    queryFn: () => call<{ api_keys?: ApiKeyRow[]; apiKeys?: ApiKeyRow[] }>(`/api/workspace/api-keys?workspace_id=${encodeURIComponent(ws)}`).catch((): { api_keys?: ApiKeyRow[]; apiKeys?: ApiKeyRow[] } => ({ api_keys: [] })),
  });
  const sources = useQuery({ ...opts, queryKey: ["connections", ws], queryFn: () => call<{ connections: Connection[] }>(`/api/workflow-providers/connections?workspace_id=${encodeURIComponent(ws ?? "")}`).catch(() => ({ connections: [] })) });
  const activeKeys = (apiKeys.data?.api_keys ?? apiKeys.data?.apiKeys ?? []).filter((k) => !isExpired(k.expires_at));
  return {
    ws,
    brain: brain.data,
    people: (members.data?.members ?? []).filter((m) => m.users),
    agent: agent.data?.agent ?? null,
    activeKeys,
    conns: sources.data?.connections ?? [],
  };
}

function Item({ icon, title, sub, right, className = "" }: { icon: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; className?: string }) {
  return (
    <div className={`flex items-center gap-3 px-3.5 py-2 ${className}`}>
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-foreground">{title}</span>
        {sub && <span className="block truncate text-[11.5px] text-muted-foreground">{sub}</span>}
      </span>
      {right}
    </div>
  );
}

const agentLogoId = (client: string | null | undefined) => {
  const c = (client || "").toLowerCase();
  return c.includes("claude") ? "claude" : c.includes("chatgpt") || c.includes("openai") ? "chatgpt" : c.includes("grok") ? "grokbot" : c.includes("cursor") ? "cursor" : c.includes("codex") ? "codex" : "other";
};
const chip = "flex size-[18px] items-center justify-center rounded-full bg-card ring-2 ring-card";
const CATEGORY: Record<string, string> = { crm: "CRM", communication: "Email", calendar: "Calendar", meetings: "Calls", notetaker: "Calls" };
const SOURCE_LOGO_FALLBACK: Record<string, string> = {
  gmail: "/provider-logos/gmail.svg",
  outlook: "/provider-logos/outlook.svg",
  "google calendar": "/provider-logos/google-calendar.svg",
  "wispr flow": "/provider-logos/wispr.png",
  wispr: "/provider-logos/wispr.png",
  granola: "/provider-logos/granola.svg",
  fireflies: "/provider-logos/fireflies.svg",
  fathom: "/provider-logos/fathom.svg",
  fellow: "/provider-logos/fellow.png",
  slack: "/provider-logos/slack.svg",
  hubspot: "/provider-logos/hubspot.svg",
  salesforce: "/provider-logos/salesforce.svg",
  zoom: "/provider-logos/zoom.png",
};
function sourceLogoUrl(c: Connection): string | null {
  if (c.provider.logo_url) return c.provider.logo_url;
  const key = (c.provider.display_name || "").trim().toLowerCase();
  return SOURCE_LOGO_FALLBACK[key] ?? null;
}

function Fold({ id, title, icon: Icon, count, icons, children }: { id: string; title: string; icon: React.ElementType; count?: number; icons?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = usePref<boolean>(`home.card.${id}.open`, true, (v): v is boolean => typeof v === "boolean");
  return (
    <div className="border-t border-hairline">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[12px] text-muted-foreground transition-colors hover:text-foreground">
        <span className="inline-flex items-center gap-2.5">
          <span className="flex size-5 items-center justify-center"><Icon className="size-[14.5px]" strokeWidth={1.7} /></span>
          <span className="text-[13px] text-foreground">{title}</span>
          {count ? <span className="-ml-1 tabular-nums">{count}</span> : null}
        </span>
        <span className="flex items-center gap-2">
          {icons && <span className="flex items-center -space-x-1">{icons}</span>}
          <ChevronDown className={`size-3.5 transition-transform ${open ? "" : "-rotate-90"}`} />
        </span>
      </button>
      {open && <div className="pb-1 text-[13px]">{children}</div>}
    </div>
  );
}

/** Compact switch for an automation row in the right card. */
function MiniSwitch({ checked, disabled, onChange, label }: { checked: boolean; disabled?: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? "bg-[#066B39]" : "bg-muted-foreground/25"
      }`}
    >
      <span
        className={`pointer-events-none block size-[14px] rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[14px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

/** One workflow row: calendar icon + live dot, name + schedule, opens simple agent prompt modal. */
function WorkflowRow({
  w,
  onOpen,
  onToggle,
}: {
  w: TeamWorkflow;
  onOpen: () => void;
  onToggle: (next: boolean) => void;
}) {
  const canToggle = w.runtime === "team" && w.can_edit;
  const schedule = triggerWords(w.trigger);
  return (
    <div className="flex items-center gap-2.5 px-3.5 py-2 transition-colors hover:bg-hover/40">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span className="relative flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <CalendarClock className="size-4" />
          {w.enabled && (
            <span
              className="absolute -right-0.5 -top-0.5 size-[7px] rounded-full bg-[#22A055] ring-[1.5px] ring-card"
              aria-label="Active"
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-foreground">{w.name}</span>
          {schedule && <span className="block truncate text-[11.5px] text-muted-foreground">{schedule}</span>}
        </span>
      </button>
      <span className="ml-0.5 inline-flex shrink-0 items-center">
        <MiniSwitch
          checked={w.enabled}
          disabled={!canToggle}
          onChange={onToggle}
          label={`${w.enabled ? "Pause" : "Enable"} ${w.name}`}
        />
      </span>
    </div>
  );
}

/** The right sidebar card on Home: motion, changelog, people, agents, sources, automations. */
export function HomeAbout() {
  const r = useHomeAboutData();
  const { data: wfData, reload: reloadWf, call: wfCall } = useTeamWorkflowList();
  const workflows = wfData?.workflows ?? [];
  const [runningId, setRunningId] = useState<string | null>(null);
  const [ranId, setRanId] = useState<string | null>(null);
  const [editingWorkflowId, setEditingWorkflowId] = useState<string | null>(null);
  const [creatingWf, setCreatingWf] = useState(false);

  const createWorkflow = async () => {
    setCreatingWf(true);
    try {
      const res = await wfCall<{ id: string }>("/", {
        method: "POST",
        body: JSON.stringify({ name: "Untitled workflow", visibility: "company" }),
      });
      await reloadWf();
      if (res.ok && res.body?.id) setEditingWorkflowId(res.body.id);
    } finally {
      setCreatingWf(false);
    }
  };

  const toggleWorkflow = async (w: TeamWorkflow, live: boolean) => {
    await wfCall(`/${w.id}`, { method: "PATCH", body: JSON.stringify({ live }) });
    await reloadWf();
  };

  const runWorkflow = async (w: TeamWorkflow) => {
    setRunningId(w.id);
    try {
      const res = await wfCall(`/${w.id}/test`, { method: "POST", body: "{}" });
      if (res.ok) {
        setRanId(w.id);
        window.setTimeout(() => setRanId((cur) => (cur === w.id ? null : cur)), 2500);
      }
      await reloadWf();
    } finally {
      setRunningId((cur) => (cur === w.id ? null : cur));
    }
  };

  const { userData } = useAuth();
  const workspaceName = userData?.workspace?.name?.trim() || "Company";
  const providers = r.conns.filter((c, i, a) => a.findIndex((x) => x.provider.display_name === c.provider.display_name) === i);
  const proposed = r.brain?.proposed ?? 0;
  const [agentOpen, setAgentOpen] = useState(false);
  const [modalWf, setModalWf] = useState<RootWorkflow | null>(null);
  const totalWorkflowCount = workflows.length;

  return (
    <aside aria-label="Workspace" className="w-full shrink-0 space-y-2.5">
      <div className={cardCls}>
        <div className="divide-y divide-hairline text-[13px]">
          <div className="flex h-[40px] items-center justify-between px-3.5">
            <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-foreground">Workspace</span>
            <Link to="/settings" className="text-[11.5px] text-muted-foreground no-underline hover:text-foreground">
              Manage
            </Link>
          </div>
          <Link to="/changelog" className={cardLink}>
            <span className="inline-flex items-center gap-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                <GitCommitHorizontal className="size-[14.5px]" strokeWidth={1.7} />
              </span>
              <span>Changelog</span>
            </span>
            {proposed > 0 && <span className="text-[12.5px] font-medium text-[#066B39] dark:text-[#3DD68C]">{proposed} waiting</span>}
          </Link>
        </div>

        <Fold id="people" title="People" icon={Users} count={r.people.length} icons={r.people.slice(0, 4).map((m) => <span key={m.user_id} className={chip}><UserAvatar id={m.users!.id} email={m.users!.email} name={m.users!.name || m.users!.email} src={m.users!.profile_picture_url} size={16} /></span>)}>
          {r.people.map((m) => (
            <Item key={m.user_id}
              icon={<UserAvatar id={m.users!.id} email={m.users!.email} name={m.users!.name || m.users!.email} src={m.users!.profile_picture_url} size={20} />}
              title={m.users!.name || m.users!.email}
              sub={[m.role && m.role !== "member" ? m.role[0].toUpperCase() + m.role.slice(1) : "Member", m.users!.email].join(" · ")} />
          ))}
          <InviteMemberButton trigger={(open) => open && (
            <button type="button" onClick={open} className={`${cardLink} w-full py-2 text-left`}>
              <span className="inline-flex items-center gap-3 text-muted-foreground"><span className="flex size-5 items-center justify-center"><Plus className="size-3.5" /></span><span>Invite</span></span>
            </button>
          )} />
        </Fold>

        <Fold
          id="agents"
          title="Agents"
          icon={Bot}
          count={r.activeKeys.length || (r.agent?.connected ? 1 : 0)}
          icons={
            r.activeKeys.length > 0 ? (
              r.activeKeys.slice(0, 3).map((k) => (
                <span key={k.id} className={chip}>
                  <ClientLogo id={agentLogoId(k.name)} size={13} />
                </span>
              ))
            ) : r.agent?.connected ? (
              <span className={chip}><ClientLogo id={agentLogoId(r.agent.client)} size={13} /></span>
            ) : null
          }
        >
          {r.activeKeys.length > 0 ? (
            r.activeKeys.map((k) => (
              <Link key={k.id} to={`/settings?section=api-keys&key=${k.id}`} className="block no-underline transition-colors hover:bg-hover/60">
                <Item
                  icon={<ClientLogo id={agentLogoId(k.name)} size={16} />}
                  title={k.name}
                  sub={[
                    summarizeAgentPolicy(loadAgentPolicy(k.id, k.capability)),
                    k.last_used_at ? ago(k.last_used_at) : null,
                  ].filter(Boolean).join(" · ")}
                  right={<span className="size-1.5 shrink-0 rounded-full bg-[#22A055]" aria-label="Active" />}
                />
              </Link>
            ))
          ) : r.agent?.connected ? (
            <Link to="/settings?section=api-keys" className="block no-underline transition-colors hover:bg-hover/60">
              <Item
                icon={<ClientLogo id={agentLogoId(r.agent.client)} size={16} />}
                title={r.agent.client || "Your agent"}
                sub="Connected · manage key & scopes"
                right={<span className="size-1.5 shrink-0 rounded-full bg-[#22A055]" aria-label="Connected" />}
              />
            </Link>
          ) : null}
          <button type="button" onClick={() => setAgentOpen(true)} className={`${cardLink} w-full py-2 text-left`}>
            <span className="inline-flex items-center gap-3 text-muted-foreground"><span className="flex size-5 items-center justify-center"><Plus className="size-3.5" /></span><span>{r.activeKeys.length > 0 || r.agent?.connected ? "Connect another agent" : "Connect your agent"}</span></span>
          </button>
        </Fold>

        <Fold id="sources" title="Sources" icon={Database} count={providers.length} icons={providers.map((c) => { const logo = sourceLogoUrl(c); return <span key={c.id} className={chip}>{logo ? <img src={logo} alt="" className="size-[13px] object-contain" /> : <Database className="size-3 text-muted-foreground" />}</span>; })}>
          {providers.length === 0 ? (
            <Link to="/settings?section=integrations" className={`${cardLink} py-2`}><span className="text-muted-foreground">Connect your CRM, email and calls</span></Link>
          ) : providers.map((c) => {
            const logo = sourceLogoUrl(c);
            return (
              <Link key={c.id} to="/settings?section=integrations" className="block transition-colors hover:bg-hover/60">
                <Item
                  icon={logo ? <img src={logo} alt="" className="size-4 object-contain" /> : <Database className="size-3.5 text-muted-foreground" />}
                  title={c.provider.display_name}
                  sub={[CATEGORY[c.provider.category ?? ""] ?? null, c.last_synced_at ? `synced ${ago(c.last_synced_at)}` : "connected"].filter(Boolean).join(" · ")} />
              </Link>
            );
          })}
        </Fold>

        <Fold id="workflows" title="Workflows" icon={Workflow} count={totalWorkflowCount}>
          {totalWorkflowCount === 0 ? (
            <div className="px-3.5 py-2.5 text-[12px] text-muted-foreground">
              No agent workflows yet.
            </div>
          ) : (
            workflows.map((w) => (
              <WorkflowRow
                key={w.id}
                w={w}
                onOpen={() => setEditingWorkflowId(w.id)}
                onToggle={(next) => void toggleWorkflow(w, next)}
              />
            ))
          )}
          <button
            type="button"
            disabled={creatingWf}
            onClick={() => void createWorkflow()}
            className={`${cardLink} w-full py-2 text-left disabled:opacity-50`}
          >
            <span className="inline-flex items-center gap-3 text-muted-foreground">
              <span className="flex size-5 items-center justify-center"><Plus className="size-3.5" /></span>
              <span>{creatingWf ? "Creating…" : "New workflow"}</span>
            </span>
          </button>
          <Link to="/activities?tab=system" className={`${cardLink} py-2 text-[11.5px] text-muted-foreground`}>
            <span>View run log</span>
            <ArrowUpRight className="size-3" />
          </Link>
        </Fold>
      </div>
      <Dialog open={agentOpen} onOpenChange={setAgentOpen}>
        <DialogContent className="max-h-[85vh] max-w-[640px] overflow-y-auto p-0">
          <DialogTitle className="sr-only">Connect your agent</DialogTitle>
          <HomeAgentSetup connected={r.agent?.connected ? (r.agent.client ?? "") : null} />
        </DialogContent>
      </Dialog>
      <CompactWorkflowModal
        workflow={modalWf}
        open={!!modalWf}
        onOpenChange={(o) => !o && setModalWf(null)}
        onSave={(wf) => {
          void (async () => {
            try {
              const created = await wfCall<{ id?: string; workflow?: { id: string } }>("/", {
                method: "POST",
                body: JSON.stringify({ name: wf.name || "Untitled workflow", visibility: "company" }),
              });
              const id = created?.body?.id ?? created?.body?.workflow?.id;
              if (id) {
                await wfCall(`/${encodeURIComponent(id)}`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    name: wf.name,
                    instructions: wf.prompt,
                    live: wf.enabled,
                  }),
                });
              }
              await reloadWf();
            } catch {
              /* handled by toast/UI */
            }
          })();
        }}
        onRun={(wf) => {
          const match = workflows.find((w) => w.id === wf.id);
          if (match) void runWorkflow(match);
        }}
      />
      <Dialog open={!!editingWorkflowId} onOpenChange={(o) => { if (!o) { setEditingWorkflowId(null); reloadWf(); } }}>
        <DialogContent className="h-[85vh] max-w-[920px] overflow-hidden p-0">
          <DialogTitle className="sr-only">Edit workflow</DialogTitle>
          {editingWorkflowId && (
            <TeamWorkflowEditor
              id={editingWorkflowId}
              embedded
              onChanged={() => reloadWf()}
            />
          )}
        </DialogContent>
      </Dialog>
    </aside>
  );
}
