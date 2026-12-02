// The Logs drawer (GET-1155), as in Twenty: a panel along the bottom of any page, switched on from
// the sidebar's "Logs" row. Five tabs:
//   Events    the conversation ledger Home shows (what was read, from where, what it cost)
//   Routing   one row per outside person: their relationship (set, or the latest read), calls, what needs you
//   Identity  records that look like the same person; merge (lossless, can be undone); and people
//             and companies we only heard about, created from what was said (GET-1172)
//   Review    the memory layer's open mentions (GET-1152), across every record
//   Signals   every event in the workspace as it happens (the feed the Events page had, GET-939)
// Drag the top edge to resize; expand fills the page; the chevron puts it away.
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, AlignLeft, Bot, AtSign, Eye, Building2, Calendar, ChevronDown, CircleDot, Coins, FileText, Fingerprint, Gauge, Hash, Maximize2, MessageSquare, Minimize2, Plug, Quote, Route, User, Users, Zap } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { conversationsQuery } from "@/lib/activityLedger";
import { cn } from "@/lib/utils";
import { descriptorLabel, type ReviewGroupView } from "@/components/memory/reviewGroupsData";
import { EventFeed } from "@/components/events/EventFeed";
import { useLogs, type LogsTab as Tab } from "./logsState";
import { Chip, Grid, Source, td, when } from "./table";
import { UnmatchedTab } from "./UnmatchedTab";
import { UnfiledList } from "./UnfiledList";
import { AgentTab } from "./AgentTab";
import { canSeeViews } from "@/lib/viewsLog";
import { ViewsTab } from "./ViewsTab";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const TABS: { id: Exclude<Tab, "review">; icon: typeof Activity }[] = [
  { id: "events", icon: Activity },
  { id: "signals", icon: Zap },
  { id: "identity", icon: Fingerprint },
  { id: "routing", icon: Route },
  { id: "agent", icon: Bot },
  // GET-1220: owners and admins only; hidden from everyone else below.
  { id: "views", icon: Eye },
];
const MIN_H = 160;
const HEIGHT_KEY = "root.logs.height";
const stored = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

/** Calls the API as the signed-in person, for this workspace. */
export function useApi() {
  const { session, userData } = useAuth();
  const ws = (userData as any)?.workspace?.id as string | undefined;
  const call = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const token = (await freshAccessToken()) ?? session?.access_token ?? "";
    const sep = path.includes("?") ? "&" : "?";
    const r = await fetch(`${apiUrl}${path}${sep}workspaceId=${encodeURIComponent(ws ?? "")}`, {
      ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
      body: init?.body ? JSON.stringify({ workspaceId: ws, ...JSON.parse(String(init.body)) }) : undefined,
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || String(r.status));
    return out as T;
  };
  return { ws, call };
}

export function LogsDrawer() {
  const { open, setOpen, tab: picked, setTab } = useLogs();
  const t = useT();
  const { userData } = useAuth();
  const admin = canSeeViews(userData as { is_founder?: boolean; workspace_role?: string } | null);
  const tabs = admin ? TABS : TABS.filter(tb => tb.id !== "views");
  const tab = picked === "views" && !admin ? "events" : picked;
  const [height, setHeight] = useState(() => Number(stored(HEIGHT_KEY)) || 320);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Drag the top edge: the drawer grows upward, within the page.
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY, startH = height;
    const max = (box.current?.parentElement?.clientHeight ?? window.innerHeight) - 120;
    const move = (ev: PointerEvent) => setHeight(Math.max(MIN_H, Math.min(max, startH + (startY - ev.clientY))));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); setHeight(h => { store(HEIGHT_KEY, String(h)); return h; }); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!open) return null;
  return (
    <div ref={box} className={cn("relative flex flex-shrink-0 flex-col border-t border-border bg-background", full && "absolute inset-0 z-20")}
      style={full ? undefined : { height }}>
      {!full && (
        <div onPointerDown={drag} role="separator" aria-orientation="horizontal" aria-label={t("logs.resizeLogs")}
          className="absolute inset-x-0 -top-1.5 z-10 flex h-3 cursor-row-resize items-start justify-center">
          <span className="mt-1 h-1 w-10 rounded-full bg-border" />
        </div>
      )}
      <div className="flex items-center gap-1 border-b border-border/70 px-3">
        <div role="tablist" aria-label={t("logs.title")} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map(tb => {
            const on = tb.id === tab;
            return (
              <button key={tb.id} type="button" role="tab" aria-selected={on} onClick={() => setTab(tb.id)}
                className={cn("relative inline-flex h-10 items-center gap-1.5 whitespace-nowrap px-2.5 text-[13px] transition-colors duration-fast",
                  on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                <tb.icon className="h-[14px] w-[14px]" strokeWidth={1.75} />{t(`logs.tabs.${tb.id}`)}
                {on && <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-foreground" />}
              </button>
            );
          })}
        </div>
        <button type="button" aria-label={full ? t("logs.restore") : t("logs.expand")} onClick={() => setFull(v => !v)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
          {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button type="button" aria-label={t("logs.closeLogs")} onClick={() => { setFull(false); setOpen(false); }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "events" ? <EventsTab /> : tab === "agent" ? <AgentTab /> : tab === "views" ? <ViewsTab /> : tab === "routing" ? <RoutingTab /> : tab === "identity" || tab === "review" ? <IdentityTab />
          : <SignalsTab />}
      </div>
    </div>
  );
}

// ── Events ────────────────────────────────────────────────────────────────────────────────────

type Conversation = { id: string; kind: string; label: string; source: string; when: string; credits: number | null; summary: string | null; status: string | null; messages?: number | null };
const STATUS = ["read", "nothing_new", "skipped", "waiting", "failed"] as const;
const isStatus = (s: string): s is (typeof STATUS)[number] => (STATUS as readonly string[]).includes(s);

function EventsTab() {
  const { ws, call } = useApi();
  const t = useT();
  const q = useQuery({
    queryKey: ["logs-events", ws], enabled: !!ws,
    queryFn: () => call<{ items: Conversation[] }>(`/api/activity-stats/conversations?${conversationsQuery(ws ?? "", 30, 100).replace(/^workspaceId=[^&]*&?/, "")}`),
  });
  return (
    <Grid cols={[{ label: t("logs.cols.date"), icon: Calendar, w: 120 }, { label: t("logs.cols.source"), icon: Plug, w: 150 }, { label: t("logs.cols.item"), icon: FileText, w: 200 }, { label: t("logs.cols.summary"), icon: AlignLeft }, { label: t("logs.cols.credits"), icon: Coins, w: 80 }, { label: t("logs.cols.status"), icon: CircleDot, w: 110 }]} loading={q.isLoading} empty={t("logs.events.empty")}>
      {(q.data?.items ?? []).map(c => (
        <tr key={c.id} className="hover:bg-hover">
          <td className={cn(td, "tabular-nums text-muted-foreground/80")}>{when(c.when)}</td>
          <td className={td}><Source source={c.source} /></td>
          <td className={td}>{c.label}{(c.messages ?? 0) > 1 && <span className="text-muted-foreground/70">{t("logs.events.emails", { count: c.messages })}</span>}</td>
          <td className={cn(td, "text-muted-foreground/80")}>{c.summary ?? ""}</td>
          {/* Nothing billed, or read on your own plan (GET-1314): a dash, not a 0. */}
          <td className={cn(td, "text-right tabular-nums", !c.credits && "text-muted-foreground/60")}>{c.credits ? c.credits : "—"}</td>
          <td className={cn(td, "text-right text-muted-foreground")}>{c.status ? (isStatus(c.status) ? t(`logs.events.status.${c.status}`) : c.status) : "—"}</td>
        </tr>
      ))}
    </Grid>
  );
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────────
// One row per outside person (GET-1157): their relationship (set by you, else the latest read), how
// many calls, and what needs you. Setting it sticks: every call follows and is read again. Expand a
// person for their calls; a call's own dropdown is a one-off exception.

type RoutingCall = {
  source_ref: string; source: string | null; title: string | null; at: string | null; group: string; unsure: boolean;
  not_read: boolean; thin: boolean; rereading: boolean;
  confidence: number | null; why: string | null; decided_by: string; speaks_for: { company: string; quote: string | null } | null;
  people: { contact_id: string | null; name: string | null; group: string }[];
};
type RoutingPerson = {
  contact_id: string; name: string | null; set: string | null; group: string | null; calls: number; at: string | null;
  unsure: number; not_read: number; needs_you: boolean; refs: string[];
  /** GET-1159: one of us under another address (me), or a name that looks like a member's (you?). */
  me?: boolean; you?: "name" | "fuzzy" | null;
  /** GET-1159: the agent's judgment of this person, across all their conversations, until confirmed. */
  proposed?: { group: string; confidence: number | null; reason: string | null; secondary: string | null; priority: number } | null;
};
type RoutingData = { people: RoutingPerson[]; rows: RoutingCall[]; groups: { key: string; label: string; team: boolean }[]; rules?: { domain: string; group: string; people: number }[] };

const selectCls = "h-6 max-w-full rounded-md border border-border/70 bg-card px-1 text-[12px] text-foreground";

function CallStatus({ c }: { c: RoutingCall }) {
  const t = useT();
  if (c.rereading) return <Chip>{t("logs.routing.rereading")}</Chip>;
  if (c.not_read) return <Chip tone="warn">{t("logs.routing.notRead")}</Chip>;
  if (c.thin) return <Chip>{t("logs.routing.notEnough")}</Chip>;
  if (c.unsure) return <Chip tone="warn">{t("logs.routing.unsure")}</Chip>;
  if (c.decided_by === "person") return <Chip tone="ok">{t("logs.routing.set")}</Chip>;
  return null;
}

function RoutingTab() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const t = useT();
  // Only the people the agent could not place (GET-1174): anyone else is set on their own page.
  const filter = "unsure" as const;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const q = useQuery({ queryKey: ["logs-routing", ws, filter], enabled: !!ws, queryFn: () => call<RoutingData>(`/api/logs/routing?filter=${filter}`) });
  const [error, setError] = useState("");
  const groups = q.data?.groups ?? [];
  const label = (k?: string | null) => groups.find(g => g.key === k)?.label ?? k ?? "";
  const calls = new Map((q.data?.rows ?? []).map(c => [c.source_ref, c]));
  const showReason = (q.data?.rows ?? []).some(c => !!c.why) || (q.data?.people ?? []).some(p => !!p.proposed?.reason);
  const unread = (q.data?.people ?? []).some(p => p.not_read > 0);
  const proposals = (q.data?.people ?? []).some(p => !!p.proposed);
  const run = async (key: string, path: string, method: string, body: object) => {
    setError(""); setBusy(key);
    try { await call(path, { method, body: JSON.stringify(body) }); }
    catch { setError(t("logs.couldNotSave")); }
    setBusy("");
    await cache.invalidateQueries({ queryKey: ["logs-routing", ws] });
  };
  const setPerson = (p: RoutingPerson, group: string) => run(p.contact_id, "/api/logs/routing/person", "PUT", { contact_id: p.contact_id, group: group || null });
  const setCall = (c: RoutingCall, contactId: string, group: string) =>
    run(c.source_ref, "/api/logs/routing", "PUT", { source_ref: c.source_ref, people: c.people.map(x => (x.contact_id === contactId ? group : x.group)) });
  const toggle = (id: string) => setOpen(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const cols = [
    { label: t("logs.cols.contact"), icon: Users, w: 260 }, { label: t("logs.cols.relationship"), icon: Route, w: 190 }, { label: t("logs.cols.calls"), icon: MessageSquare, w: 80 },
    { label: t("logs.cols.latest"), icon: Calendar, w: 120 }, { label: t("logs.cols.status"), icon: CircleDot, w: 170 },
    ...(showReason ? [{ label: t("logs.cols.reason"), icon: AlignLeft }] : []),
  ];
  return (
    <div>
      <div className="flex items-center gap-1 px-3 py-2">
        <span className="text-[12.5px] text-muted-foreground">{t("logs.routing.heading")}</span>
        <span className="ml-auto inline-flex gap-1">
          {proposals && (
            <button type="button" disabled={busy === "confirm"} onClick={() => run("confirm", "/api/logs/routing/confirm", "POST", {})}
              className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover">{t("logs.routing.looksRight")}</button>
          )}
          {unread && (
            <button type="button" disabled={busy === "retry"} onClick={() => run("retry", "/api/logs/routing/retry", "POST", {})}
              className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover">{t("logs.routing.retryUnread")}</button>
          )}
        </span>
        {error && <span role="alert" className="ml-2 text-[12px] text-destructive">{error}</span>}
      </div>
      {<>
      {(q.data?.rules ?? []).map(r => (
        <div key={r.domain} className="flex items-center gap-2 px-3 pb-2 text-[12.5px]">
          <span className="text-muted-foreground">{t("logs.routing.everyoneAt", { domain: r.domain })}</span>
          <Chip>{label(r.group)}</Chip>
          <button type="button" disabled={busy === `rule:${r.domain}`} onClick={() => run(`rule:${r.domain}`, "/api/logs/routing/rule", "POST", { domain: r.domain, apply: true })}
            className="h-6 rounded-md border border-border/70 px-1.5 text-[12px] hover:bg-hover">{t("logs.routing.apply")}</button>
          <button type="button" disabled={busy === `rule:${r.domain}`} onClick={() => run(`rule:${r.domain}`, "/api/logs/routing/rule", "POST", { domain: r.domain, apply: false })}
            className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover">{t("logs.routing.dismiss")}</button>
        </div>
      ))}
      <Grid cols={cols} loading={q.isLoading} empty={filter === "unsure" ? t("logs.routing.nothingNeedsYou") : t("logs.routing.noneRead")}>
        {(q.data?.people ?? []).map(p => {
          const expanded = open.has(p.contact_id);
          const mine = p.refs.map(r => calls.get(r)).filter((c): c is RoutingCall => !!c);
          return [
            <tr key={p.contact_id} className="hover:bg-hover">
              <td className={td}>
                <button type="button" onClick={() => toggle(p.contact_id)} aria-expanded={expanded}
                  className="inline-flex min-w-0 max-w-full items-center gap-1 text-left">
                  <ChevronDown className={cn("h-3.5 w-3.5 flex-shrink-0 text-muted-foreground transition-transform duration-fast", !expanded && "-rotate-90")} />
                  <span className="truncate">{p.name ?? t("logs.routing.unknown")}</span>
                </button>
              </td>
              <td className={td}>
                <select aria-label={t("logs.routing.relationshipFor", { name: p.name ?? t("logs.routing.thisPerson") })} value={p.me ? "me" : p.set ?? ""} disabled={busy === p.contact_id}
                  onChange={e => setPerson(p, e.target.value)} className={selectCls}>
                  <option value="">{p.you ? t("logs.routing.autoYou") : p.group ? t("logs.routing.autoGroup", { group: label(p.group) }) : t("logs.routing.auto")}</option>
                  <option value="me">{t("logs.routing.me")}</option>
                  {groups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
                </select>
              </td>
              <td className={cn(td, "text-right tabular-nums")}>{p.calls}</td>
              <td className={cn(td, "tabular-nums text-muted-foreground/80")}>{when(p.at)}</td>
              <td className={td}>
                <span className="inline-flex gap-1">
                  {p.me ? <Chip tone="ok">{t("logs.routing.me")}</Chip> : p.you ? <Chip tone="warn">{t("logs.routing.you")}</Chip> : p.set ? <Chip tone="ok">{t("logs.routing.set")}</Chip> : p.proposed ? <Chip tone={p.needs_you ? "warn" : "muted"}>{t("logs.routing.proposed")}{p.proposed.confidence != null ? ` ${Math.round(p.proposed.confidence * 100)}%` : ""}</Chip> : <>
                    {p.not_read > 0 && <Chip tone="warn">{t("logs.routing.notReadCount", { count: p.not_read })}</Chip>}
                    {p.unsure > 0 && <Chip tone="warn">{t("logs.routing.unsureCount", { count: p.unsure })}</Chip>}
                  </>}
                </span>
              </td>
              {showReason && <td className={cn(td, "text-muted-foreground/80")} title={p.proposed?.reason ?? undefined}>
                {p.proposed && !p.set ? <>{p.proposed.reason ?? ""}{p.proposed.secondary ? <span className="text-muted-foreground/60">{t("logs.routing.also", { group: label(p.proposed.secondary) })}</span> : null}</> : ""}
              </td>}
            </tr>,
            ...(expanded ? mine.map(c => {
              const me = c.people.find(x => x.contact_id === p.contact_id);
              return (
                <tr key={`${p.contact_id}:${c.source_ref}`} className="bg-muted/20 hover:bg-hover">
                  <td className={td} style={{ paddingLeft: 40 }} title={c.title ?? undefined}>
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                      <Source source={c.source} />
                      <span className="truncate text-muted-foreground">{c.title ?? t("logs.routing.conversation")}</span>
                      {c.speaks_for && <span className="truncate text-muted-foreground/70" title={c.speaks_for.quote ?? undefined}>{t("logs.routing.forCompany", { company: c.speaks_for.company })}</span>}
                    </span>
                  </td>
                  <td className={td}>
                    {me && (
                      <select aria-label={t("logs.routing.callOnlyFor", { name: p.name ?? t("logs.routing.thisPerson") })} value={me.group} disabled={busy === c.source_ref}
                        onChange={e => setCall(c, p.contact_id, e.target.value)} className={selectCls}>
                        {groups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
                      </select>
                    )}
                  </td>
                  <td className={td} />
                  <td className={cn(td, "tabular-nums text-muted-foreground/80")}>{when(c.at)}</td>
                  <td className={td}>
                    <span className="inline-flex items-center gap-1">
                      <CallStatus c={c} />
                      {c.not_read && !c.rereading && (
                        <button type="button" disabled={busy === `retry:${c.source_ref}`}
                          onClick={() => run(`retry:${c.source_ref}`, "/api/logs/routing/retry", "POST", { source_ref: c.source_ref })}
                          className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("logs.routing.retry")}</button>
                      )}
                    </span>
                  </td>
                  {showReason && <td className={cn(td, "text-muted-foreground/80")} title={c.why ?? undefined}>{c.why ?? ""}</td>}
                </tr>
              );
            }) : []),
          ];
        })}
      </Grid>
      </>}
    </div>
  );
}

// ── Identity ──────────────────────────────────────────────────────────────────────────────────

type IdentityRow = { entity_ids: string[]; names: (string | null)[]; who: string | null; why: string | null; confidence: string | null };
const DISMISS_KEY = "root.logs.identity.notsame";

const IDENTITY_VIEWS = [["records", "records"], ["mentions", "mentions"], ["calls", "unmatchedCalls"]] as const;
function IdentityTab() {
  const { ws, call } = useApi();
  const [view, setView] = useState<(typeof IDENTITY_VIEWS)[number][0]>("records");
  const t = useT();
  return (
    <div>
      <div className="flex items-center gap-1 px-3 pt-2">
        {IDENTITY_VIEWS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}
            className={cn("h-7 rounded-md px-2.5 text-[12.5px]", view === k ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-hover")}>{t(`logs.identity.${label}`)}</button>
        ))}
      </div>
      {view === "records" ? <IdentityRecords /> : view === "mentions" ? <ReviewTab /> : <UnmatchedTab ws={ws} call={call} />}
    </div>
  );
}

function IdentityRecords() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const q = useQuery({ queryKey: ["logs-identity", ws], enabled: !!ws, queryFn: () => call<{ rows: IdentityRow[] }>("/api/logs/identity") });
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set(JSON.parse(stored(DISMISS_KEY) ?? "[]")));
  const [merged, setMerged] = useState<Map<string, string[]>>(new Map());
  const t = useT();
  const [error, setError] = useState("");
  const id = (r: IdentityRow) => [...r.entity_ids].sort().join(",");
  const notSame = (r: IdentityRow) => { const next = new Set(dismissed).add(id(r)); setDismissed(next); store(DISMISS_KEY, JSON.stringify([...next])); };
  const merge = async (r: IdentityRow) => {
    setError("");
    const [keep, ...drop] = r.entity_ids;
    try { await call("/api/logs/identity/merge", { method: "POST", body: JSON.stringify({ keep, drop }) }); setMerged(new Map(merged).set(id(r), drop)); }
    catch { setError(t("logs.identity.couldNotMerge")); }
  };
  const undo = async (r: IdentityRow) => {
    setError("");
    try {
      for (const d of merged.get(id(r)) ?? []) await call("/api/logs/identity/unmerge", { method: "POST", body: JSON.stringify({ drop_id: d }) });
      const next = new Map(merged); next.delete(id(r)); setMerged(next);
      await cache.invalidateQueries({ queryKey: ["logs-identity", ws] });
    } catch { setError(t("logs.identity.couldNotUndo")); }
  };
  const rows = (q.data?.rows ?? []).filter(r => !dismissed.has(id(r)));
  return (
    <div>
      {error && <p role="alert" className="px-3 pt-2 text-[12px] text-destructive">{error}</p>}
      {/* Records that look like the same person; the table only when there is one to decide. */}
      {(q.isLoading || rows.length > 0) && <Grid cols={[{ label: t("logs.cols.samePerson"), icon: Users, w: 320 }, { label: t("logs.cols.reason"), icon: AlignLeft }, { label: t("logs.cols.confidence"), icon: Gauge, w: 110 }, { label: "", w: 180 }]} loading={q.isLoading} empty="">
        {rows.map(r => {
          const done = merged.has(id(r));
          return (
            <tr key={id(r)} className="hover:bg-hover">
              <td className={td}>
                {r.entity_ids.map((e, i) => (
                  <span key={e}>{i > 0 && <span className="text-muted-foreground/60"> · </span>}<Link to={`/contacts/${e}`} className="hover:underline">{r.names[i] ?? t("logs.identity.unnamed")}</Link></span>
                ))}
              </td>
              <td className={cn(td, "text-muted-foreground/80")} title={r.why ?? undefined}>{r.why ?? ""}</td>
              <td className={td}>{r.confidence && <Chip tone={r.confidence === "certain" ? "ok" : "warn"}>{r.confidence === "certain" ? t("logs.identity.certain") : t("logs.identity.probably")}</Chip>}</td>
              <td className={cn(td, "text-right")}>
                {done ? (
                  <button type="button" onClick={() => undo(r)} className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover">{t("logs.identity.undoMerge")}</button>
                ) : (
                  <span className="inline-flex gap-1">
                    <button type="button" onClick={() => notSame(r)} className="h-7 rounded-md px-2 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("logs.identity.notTheSame")}</button>
                    <button type="button" onClick={() => merge(r)} className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover">{t("logs.identity.merge")}</button>
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </Grid>}
      {/* People and companies we only heard about (GET-1172): create them from what was said. */}
      <UnfiledList />
    </div>
  );
}

// ── Review ────────────────────────────────────────────────────────────────────────────────────
// The memory layer's open mentions (GET-1152), as rows: who it could be, what was heard, where.
// Reads and answers the Memory API (GET /api/memory/review/groups, POST …/:id); nothing of its own.

function ReviewTab() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const q = useQuery({ queryKey: ["logs-review", ws], enabled: !!ws, retry: false,
    queryFn: () => call<{ groups: ReviewGroupView[] }>("/api/memory/review/groups") });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const t = useT();
  const answer = async (id: string, accept: boolean) => {
    setBusy(id); setError("");
    try { await call(`/api/memory/review/groups/${id}`, { method: "POST", body: JSON.stringify({ verdict: accept ? "accept" : "reject" }) }); }
    catch { setError(t("logs.couldNotSave")); }
    setBusy("");
    await cache.invalidateQueries({ queryKey: ["logs-review", ws] });
  };
  const COLS = [{ label: t("logs.cols.match"), icon: User, w: 260 }, { label: t("logs.cols.mentions"), icon: AtSign, w: 220 }, { label: t("logs.cols.quote"), icon: Quote }, { label: t("logs.cols.sources"), icon: Hash, w: 80 }, { label: "", w: 130 }];
  return (
    <div>
      {(error || q.isError) && <p role="alert" className="px-3 pt-2 text-[12px] text-destructive">{error || t("logs.review.couldNotLoad")}</p>}
      <Grid cols={COLS} loading={q.isLoading} empty={q.isError ? "" : t("logs.review.allCaughtUp")}>
        {(q.data?.groups ?? []).flatMap(g => {
          const Icon = g.kind === "company" ? Building2 : User;
          const count = g.mention_count ?? g.mentions.length;
          const quoted = g.mentions.find(x => x.quote && !x.from_title);
          const expanded = open === g.id;
          // One name's mentions are one question: "Pia → Pia Nordeng?"
          const said = g.type === "mention" ? g.names[0] : null;
          const row = (
            <tr key={g.id} className="hover:bg-hover">
              <td className={td}>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                  {said && g.candidate && <span className="truncate text-muted-foreground">{said} →</span>}
                  {g.candidate
                    ? <Link to={g.candidate.kind === "company" ? `/companies/${g.candidate.id}` : `/contacts/${g.candidate.id}`} className="truncate hover:underline">{g.candidate.name}?</Link>
                    : <span className="truncate">{g.kind === "company" ? t("logs.review.newCompany") : t("logs.review.newPerson")}</span>}
                </span>
              </td>
              <td className={td} title={g.names.join(" · ")}>
                {count > 1
                  ? <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : g.id)}
                      className="inline-flex items-center gap-1 hover:text-foreground">
                      <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform duration-fast", !expanded && "-rotate-90")} />
                      {g.type === "mention" ? t("logs.review.mentionCount", { count }) : g.names.join(" · ")}
                    </button>
                  : g.names.join(" · ")}
                {g.descriptors.slice(0, 3).map(d => <span key={d} className="ml-1"><Chip>{descriptorLabel(d)}</Chip></span>)}
              </td>
              <td className={cn(td, "text-muted-foreground/80")} title={quoted?.quote ?? undefined}>
                {quoted ? <>“{quoted.quote}”<span className="text-muted-foreground/60"> · {quoted.source.title || t("logs.review.source")}</span></> : ""}
              </td>
              <td className={cn(td, "text-right tabular-nums")}>{g.sources}</td>
              <td className={cn(td, "text-right")}>
                <span className="inline-flex gap-1">
                  <button type="button" disabled={busy === g.id} onClick={() => answer(g.id, false)}
                    className="h-7 rounded-md px-2 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{g.candidate ? t("logs.review.notThem") : t("logs.review.dismiss")}</button>
                  {g.candidate && <button type="button" disabled={busy === g.id} onClick={() => answer(g.id, true)}
                    className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover">{t("logs.review.yes")}</button>}
                </span>
              </td>
            </tr>
          );
          if (!expanded) return [row];
          // The quotes behind the question, one line each; a title is labelled, never quoted.
          return [row, ...g.mentions.map(x => (
            <tr key={`${g.id}:${x.id}`} className="bg-hover/40">
              <td className={td} />
              <td className={cn(td, "text-muted-foreground")}>{x.spoken_name}{x.said_at && <span className="text-muted-foreground/60"> · {when(x.said_at)}</span>}</td>
              <td className={cn(td, "text-muted-foreground/80")} title={x.quote ?? x.source.title ?? undefined}>
                {x.from_title || !x.quote ? <Chip>{t("logs.review.titleChip")}</Chip> : <>“{x.quote}”</>}
                <span className="text-muted-foreground/60"> · {x.source.title || t("logs.review.source")}</span>
              </td>
              <td className={td} />
              <td className={td} />
            </tr>
          ))];
        })}
      </Grid>
    </div>
  );
}

// ── Signals ───────────────────────────────────────────────────────────────────────────────────
// Every event in the workspace as it happens: the feed the Events page had (GET-939).

function SignalsTab() {
  return <EventFeed table />;
}
