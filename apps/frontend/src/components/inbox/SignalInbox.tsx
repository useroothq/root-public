// The Inbox (GET-1399): the people worth going back to, and why, on accounts already in the graph.
// One row per account, the signal as the headline, a short kind (Owes reply, Follow-up due, Signal, Stalled), never just "quiet". A click opens
// the person, why now, the last conversation and a drafted email. Done and Not relevant stick
// (GET /api/inbox/signals, lib/signalInbox.mjs), and the same rows reach agents over /v2/inbox and
// the MCP `inbox` tool.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Building2, Clock, DollarSign, Layers, Mail, MessageSquare, Radio, Target, User } from "lucide-react";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { Check, ChevronDown, ListFilter } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toolbarButtonCls } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EntityAvatar } from "@/components/EntityAvatar";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { Chip, Grid, td } from "@/components/logdrawer/table";
import { DraftEmail } from "./InboxPanels";
import { Field, PanelSection, RelationChip, SidePanel } from "./SidePanel";

type Kind = "reply" | "followup" | "signal" | "stalled";
export type InboxSignal = {
  id: string; kind: Kind; label: string; signal: string; days: number | null; since: string | null;
  person: { id: string; name: string | null; email: string | null; photo_url?: string | null } | null;
  account: { id: string | null; name: string | null; domain: string | null } | null;
  deal: { id: string; name: string | null; value: number | null; stage: string | null } | null;
  last: { title: string | null; at: string | null; talks?: number } | null;
  icp: { score: number; fit: boolean | null; reason: string | null } | null;
};
type Tab = "all" | Kind;

const btn = "h-7 rounded-md px-2 text-[12px]";
const money = (v: number | null) => (v ? v.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 }) : null);

/** What the drafted email is for: picks up from the last conversation, no pitch. Pure. */
function draftReason(r: InboxSignal): string {
  const last = r.last?.title ? ` ("${r.last.title}")` : "";
  if (r.kind === "reply") {
    return `Answer them. ${r.signal}. Thank them, pick up where they left off${last}, and offer a time or the next step. Short, no pitch.`;
  }
  if (r.kind === "stalled") {
    return `Restart a deal that has gone quiet for ${r.days ?? "a few"} days${r.deal?.stage ? ` at ${r.deal.stage}` : ""}. ` +
      `Pick up from the last conversation${last}, name the open question, and ask for one small next step.`;
  }
  if (r.kind === "followup") {
    return `Keep the promise. ${r.signal}. It is due now: follow up on exactly that, briefly, and propose the next step. No pitch.`;
  }
  return `Write because of this: ${r.signal}. Name it plainly, say why it matters to them, and ask one question. No pitch.`;
}

type KindOption = { value: Tab; label: string; count?: number; dot?: string };

/**
 * Which rows the Inbox shows (GET-1644): one dropdown in place of a row of five tabs. The button
 * names the kind on screen and its count; the menu lists every kind with its own count.
 */
function KindFilter({ value, onChange, options }: { value: Tab; onChange: (v: Tab) => void; options: KindOption[] }) {
  const on = options.find((o) => o.value === value) ?? options[0];
  const filtered = value !== "all";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Filter the inbox" className={cn(toolbarButtonCls, filtered && "border-link/40 bg-link/[0.06] text-link hover:text-link")}>
          {on.dot ? <span aria-hidden className={cn("size-2 rounded-full", on.dot)} /> : <ListFilter />}
          <span className="text-foreground">{on.label}</span>
          {on.count !== undefined && <span className="tabular-nums text-muted-foreground">{on.count}</span>}
          <ChevronDown className="text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52 p-1">
        {options.map((o) => (
          <DropdownMenuItem key={o.value} onSelect={() => onChange(o.value)} className="flex h-8 items-center gap-2 text-[13px]">
            <span aria-hidden className={cn("size-2 rounded-full", o.dot ?? "bg-foreground/70")} />
            <span className="flex-1">{o.label}</span>
            {o.count !== undefined && <span className="tabular-nums text-muted-foreground">{o.count}</span>}
            <Check className={cn("h-3.5 w-3.5", o.value === value ? "opacity-100" : "opacity-0")} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function SignalInbox() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [tab, setTab] = useState<Tab>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["inbox-signals", ws], enabled: !!ws, queryFn: () => call<{ items: InboxSignal[] }>("/api/inbox/signals") });
  const all = q.data?.items ?? [];
  const rows = tab === "all" ? all : all.filter((r) => r.kind === tab);
  const open = rows.find((r) => r.id === openId) ?? null;
  const count = (k: Kind) => (q.data ? all.filter((r) => r.kind === k).length : undefined);

  const act = async (r: InboxSignal, action: "done" | "dismiss") => {
    setBusy(r.id); setError("");
    try { await call(`/api/inbox/signals/${r.id}/${action}`, { method: "POST" }); }
    catch { setError("Couldn't save."); }
    setBusy("");
    if (openId === r.id) setOpenId(null);
    cache.setQueryData<{ items: InboxSignal[] }>(["inbox-signals", ws], (d) => d && { items: d.items.filter((x) => x.id !== r.id) });
  };
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <PageToolbar>
        <KindFilter value={tab} onChange={(t) => { setTab(t); setOpenId(null); }} options={[
          { value: "all", label: "All", count: q.data ? all.length : undefined },
          { value: "reply", label: "Reply", count: count("reply"), dot: "bg-amber-500" },
          { value: "followup", label: "Follow-up", count: count("followup"), dot: "bg-slate-400" },
          { value: "signal", label: "Signals", count: count("signal"), dot: "bg-emerald-500" },
          { value: "stalled", label: "Stalled", count: count("stalled"), dot: "bg-orange-500" },
        ]} />
        <div className="flex-1" />
        {error && <span role="alert" className="text-[12px] text-destructive">{error}</span>}
      </PageToolbar>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          <Grid cols={[
            { label: "Company", icon: Building2, w: 220 }, { label: "Person", icon: User, w: 200 }, { label: "Signal", icon: Radio },
            { label: "Fit", icon: Target, w: 80 }, { label: "Kind", icon: Layers, w: 130 }, { label: "Since", icon: Clock, w: 110 }, { label: "", w: 150 },
          ]} minWidth={1080} resizeKey="inbox-signals" loading={q.isLoading}
            empty={q.isError ? "Couldn't load." : "Nobody to go back to right now."}>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => setOpenId(r.id)} className={cn("cursor-pointer hover:bg-hover", openId === r.id && "bg-hover")}>
                <td className={td}>
                  {r.account?.name && (
                    <span className="flex min-w-0 items-center gap-2">
                      <EntityAvatar kind="company" name={r.account.name} domain={r.account.domain}
                        className="h-5 w-5 flex-shrink-0 rounded-[5px] border border-border/60 bg-white" textClassName="text-[9px]" />
                      <span className="truncate">{r.account.name}</span>
                    </span>
                  )}
                </td>
                <td className={td}>
                  {r.person?.name && (
                    <span className="flex min-w-0 items-center gap-2">
                      <EntityAvatar kind="person" name={r.person.name} email={r.person.email} photoUrl={r.person.photo_url}
                        className="h-5 w-5 flex-shrink-0 rounded-full" textClassName="text-[9px]" />
                      <span className="truncate">{r.person.name}</span>
                    </span>
                  )}
                </td>
                <td className={cn(td, "text-foreground")} title={r.signal}>{r.signal}</td>
                <td className={cn(td, "tabular-nums")} title={r.icp?.reason ?? undefined}>{r.icp ? r.icp.score : <span className="text-muted-foreground/60">–</span>}</td>
                <td className={td}><Chip tone={r.kind === "signal" ? "ok" : r.kind === "followup" ? "muted" : "warn"}>{r.label}</Chip></td>
                <td className={cn(td, "tabular-nums text-muted-foreground")}>{r.since ? format(new Date(r.since), "MMM d") : ""}</td>
                <td className={cn(td, "text-right")} onClick={stop}>
                  <span className="inline-flex items-center gap-2">
                    <button type="button" disabled={busy === r.id} onClick={() => act(r, "dismiss")}
                      className={cn(btn, "text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50")}>Not relevant</button>
                    <input type="checkbox" checked={false} disabled={busy === r.id} onChange={() => act(r, "done")}
                      aria-label="Done" title="Done" className="h-4 w-4 cursor-pointer rounded border-border accent-foreground disabled:opacity-50" />
                  </span>
                </td>
              </tr>
            ))}
          </Grid>
        </div>
        {open && <SignalPanel key={open.id} row={open} busy={busy === open.id} onClose={() => setOpenId(null)}
          onDone={() => act(open, "done")} onDismiss={() => act(open, "dismiss")} />}
      </div>
    </div>
  );
}

/** One signal in full: who to write to, why now, and the drafted email. */
function SignalPanel({ row: r, busy, onClose, onDone, onDismiss }: {
  row: InboxSignal; busy: boolean; onClose: () => void; onDone: () => void; onDismiss: () => void;
}) {
  const who = r.person?.name ?? r.account?.name ?? "this account";
  return (
    <SidePanel icon={Mail} title={`Go back to ${who}`} onClose={onClose}
      footer={<>
        <button type="button" disabled={busy} onClick={onDismiss} className={cn(btn, "text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50")}>Not relevant</button>
        <button type="button" disabled={busy} onClick={onDone} className={cn(btn, "border border-border/70 hover:bg-hover disabled:opacity-50")}>Done</button>
      </>}>
      <PanelSection title="Why now">
        <p className="text-[13.5px] text-foreground">{r.signal}</p>
        {r.last?.at && (
          <p className="mt-1.5 text-[12.5px] text-muted-foreground">
            {r.kind === "reply" ? "Last from them" : r.kind === "followup" ? "Due" : r.kind === "signal" ? "Seen" : "Last conversation"} {formatDistanceToNowStrict(new Date(r.last.at), { addSuffix: true })}
            {r.last.title ? `: ${r.last.title}` : ""}{r.last.talks ? ` · ${r.last.talks} touches` : ""}
          </p>
        )}
      </PanelSection>
      <PanelSection title="Who">
        {r.person && (
          <Field icon={User} label="Person"><Link to={`/people/${r.person.id}`}><RelationChip>{r.person.name ?? "Unnamed"}</RelationChip></Link></Field>
        )}
        {r.account?.id && (
          <Field icon={Building2} label="Company"><Link to={`/companies/${r.account.id}`}><RelationChip>{r.account.name ?? "Unnamed"}</RelationChip></Link></Field>
        )}
        <Field icon={Target} label="ICP fit">{r.icp ? `${r.icp.score}${r.icp.reason ? ` · ${r.icp.reason}` : ""}` : "Not scored yet"}</Field>
        {r.deal && <Field icon={DollarSign} label="Deal">{[r.deal.name, money(r.deal.value), r.deal.stage].filter(Boolean).join(" · ")}</Field>}
        {r.person?.email && <Field icon={MessageSquare} label="Email">{r.person.email}</Field>}
      </PanelSection>
      <PanelSection title="Email">
        {r.person?.id
          ? <DraftEmail key={r.id} entityId={r.person.id} auto why={draftReason(r)} />
          : <p className="text-[13px] text-muted-foreground">No one at this account to write to yet.</p>}
      </PanelSection>
    </SidePanel>
  );
}
