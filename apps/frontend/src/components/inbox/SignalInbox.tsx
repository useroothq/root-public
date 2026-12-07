// The Inbox (GET-1399): the signals and people worth going back to, on accounts already in the graph.
// One row per account, with the colored Signal pill and summary in the first column. Clicking a row
// opens a full-page Signal detail view (/inbox/:id) in the same centered reading column as Companies
// and People: Signal on top, Company & People below, and the Email / conversation below that.
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ArrowLeft, Building2, Check, ChevronDown, Clock, DollarSign, ListFilter, Mail, Radio, Target, User } from "lucide-react";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toolbarButtonCls } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EntityAvatar } from "@/components/EntityAvatar";
import { AccountLogo } from "@/components/pipeline/DealBits";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { Grid, td } from "@/components/logdrawer/table";
import { RecordShell, TabBody } from "@/components/record/RecordLayout";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { SignalBadge, SignalCell } from "@/components/signals/SignalPill";
import { inboxRowSignal, signalTag } from "@/lib/signalTags";
import { DraftEmail } from "./InboxPanels";

type Kind = "reply" | "followup" | "signal" | "stalled";
export type InboxSignal = {
  id: string; kind: Kind; label: string; signal: string; days: number | null; since: string | null;
  person: { id: string; name: string | null; email: string | null; photo_url?: string | null } | null;
  account: { id: string | null; name: string | null; domain: string | null } | null;
  deal: { id: string; name: string | null; value: number | null; stage: string | null } | null;
  last: { title: string | null; at: string | null; talks?: number } | null;
  icp: { score: number; fit: boolean | null; reason: string | null } | null;
  signal_kind?: string | null;
  signal_label?: string | null;
  signal_tone?: string | null;
  signal_text?: string | null;
  signal_quote?: string | null;
  signal_title?: string | null;
};
type Tab = "all" | Kind;
type ThreadMessage = { id: string; at: string; from: string | null; to: string | string[] | null; subject: string | null; body: string; html: string | null; outbound: boolean; sender_name?: string | null };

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
 * Which rows the Inbox shows (GET-1644): one dropdown in place of a row of five tabs.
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
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [tab, setTab] = useState<Tab>("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["inbox-signals", ws], enabled: !!ws, queryFn: () => call<{ items: InboxSignal[] }>("/api/inbox/signals") });
  const all = q.data?.items ?? [];
  const rows = tab === "all" ? all : all.filter((r) => r.kind === tab);
  const open = id ? all.find((r) => r.id === id) ?? null : null;
  const count = (k: Kind) => (q.data ? all.filter((r) => r.kind === k).length : undefined);

  const act = async (r: InboxSignal, action: "done" | "dismiss") => {
    setBusy(r.id); setError("");
    try { await call(`/api/inbox/signals/${r.id}/${action}`, { method: "POST" }); }
    catch { setError("Couldn't save."); }
    setBusy("");
    cache.setQueryData<{ items: InboxSignal[] }>(["inbox-signals", ws], (d) => d && { items: d.items.filter((x) => x.id !== r.id) });
    if (id === r.id) navigate("/inbox");
  };
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  if (id) {
    return (
      <SignalDetailPage
        row={open}
        loading={q.isLoading}
        busy={busy === id}
        onBack={() => navigate("/inbox")}
        onDone={() => open && act(open, "done")}
        onDismiss={() => open && act(open, "dismiss")}
      />
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <PageToolbar>
        <KindFilter value={tab} onChange={setTab} options={[
          { value: "all", label: "All", count: q.data ? all.length : undefined },
          { value: "reply", label: "Reply", count: count("reply"), dot: "bg-amber-500" },
          { value: "followup", label: "Follow-up", count: count("followup"), dot: "bg-blue-500" },
          { value: "signal", label: "Signals", count: count("signal"), dot: "bg-emerald-500" },
          { value: "stalled", label: "Stalled", count: count("stalled"), dot: "bg-orange-500" },
        ]} />
        <div className="flex-1" />
        {error && <span role="alert" className="text-[12px] text-destructive">{error}</span>}
      </PageToolbar>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          <Grid cols={[
            { label: "Signal", icon: Radio, w: 420 },
            { label: "Company", icon: Building2, w: 200 },
            { label: "Person", icon: User, w: 190 },
            { label: "Fit", icon: Target, w: 72 },
            { label: "Since", icon: Clock, w: 96 },
            { label: "", w: 150 },
          ]} minWidth={1128} resizeKey="inbox-signals-v2" loading={q.isLoading}
            empty={q.isError ? "Couldn't load." : "Nobody to go back to right now."}>
            {rows.map((r) => {
              const sig = inboxRowSignal(r);
              const who = r.person?.name ?? r.account?.name ?? null;
              const ctx = r.account?.name && r.person?.name ? r.account.name : r.last?.title ?? null;
              return (
                <tr key={r.id} onClick={() => navigate(`/inbox/${r.id}`)} className="cursor-pointer hover:bg-hover">
                  <td className={cn(td, "max-w-0")}>
                    <SignalCell signal={sig} who={who} context={ctx} />
                  </td>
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
                  <td className={cn(td, "tabular-nums")} title={r.icp?.reason ?? undefined}>{r.icp ? r.icp.score : <span className="text-muted-foreground/60">–</span>}</td>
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
              );
            })}
          </Grid>
        </div>
      </div>
    </div>
  );
}

/**
 * Full-page Signal detail view (/inbox/:id), matching the centered single-column reading layout
 * of Companies and People: Signal on top, Company & People below, Email / thread below that.
 */
function SignalDetailPage({
  row: r,
  loading,
  busy,
  onBack,
  onDone,
  onDismiss,
}: {
  row: InboxSignal | null;
  loading: boolean;
  busy: boolean;
  onBack: () => void;
  onDone: () => void;
  onDismiss: () => void;
}) {
  const { ws, call } = useApi();
  const sig = r ? inboxRowSignal(r) : null;
  const tag = sig ? signalTag(sig) : null;

  const crumbs = useMemo(() => {
    if (!tag) return [{ label: "Inbox", to: "/inbox" }];
    const suffix = r?.account?.name ? `${tag.label} · ${r.account.name}` : tag.label;
    return [{ label: "Inbox", to: "/inbox" }, { label: suffix }];
  }, [tag, r?.account?.name]);
  useTopBarCrumbs(crumbs);

  const threadQ = useQuery({
    queryKey: ["inbox-signal-thread", ws, r?.person?.id],
    enabled: !!ws && !!r?.person?.id,
    queryFn: () => call<{ messages: ThreadMessage[] }>(`/api/inbox/thread?entity=${r!.person!.id}&source=gmail`).catch(() => ({ messages: [] })),
  });
  const recentEmails = (threadQ.data?.messages ?? []).slice(-3).reverse();

  if (loading && !r) {
    return (
      <RecordShell narrow>
        <div className="flex items-center justify-center py-28 text-[13px] text-muted-foreground/60">Loading signal…</div>
      </RecordShell>
    );
  }

  if (!r || !sig || !tag) {
    return (
      <RecordShell narrow>
        <div className="flex flex-col items-center justify-center gap-3 py-28 text-center">
          <p className="text-[14px] font-medium text-foreground">Signal not found</p>
          <p className="text-[12.5px] text-muted-foreground">It may have been marked done or dismissed.</p>
          <button type="button" onClick={onBack} className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-[12.5px] font-medium text-foreground hover:bg-hover">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Inbox
          </button>
        </div>
      </RecordShell>
    );
  }

  const headline = tag.text || r.signal;
  const quote = sig.quote?.trim() || null;
  const showQuote = !!quote && quote.toLowerCase() !== headline.toLowerCase();

  return (
    <RecordShell narrow>
      {/* 1. Signal on top */}
      <header className="px-6 pb-5 pt-7">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <SignalBadge signal={sig} className="px-2 py-0.5 text-[11.5px]" />
            {r.since && (
              <span className="text-[12px] tabular-nums text-muted-foreground">
                {format(new Date(r.since), "d MMM yyyy")}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" disabled={busy} onClick={onDismiss}
              className="h-8 rounded-lg px-3 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50">
              Not relevant
            </button>
            <button type="button" disabled={busy} onClick={onDone}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[12.5px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50">
              <Check className="h-3.5 w-3.5" /> Done
            </button>
          </div>
        </div>

        <h1 className="mt-3 text-[20px] font-semibold leading-snug tracking-[-0.015em] text-foreground">
          {headline}
        </h1>

        {showQuote && (
          <blockquote className="mt-3 border-l-2 border-border pl-3.5 text-[13.5px] leading-relaxed text-foreground/85">
            “{quote}”
          </blockquote>
        )}

        {r.last?.at && (
          <p className="mt-3 text-[12.5px] text-muted-foreground">
            {r.kind === "reply" ? "Last from them" : r.kind === "followup" ? "Due" : r.kind === "signal" ? "Seen" : "Last conversation"}{" "}
            {formatDistanceToNowStrict(new Date(r.last.at), { addSuffix: true })}
            {r.last.title ? ` · ${r.last.title}` : ""}
            {r.last.talks ? ` · ${r.last.talks} touches` : ""}
          </p>
        )}
      </header>

      <div className="border-t border-hairline" />

      <TabBody>
        <div className="space-y-8 px-3">
          {/* 2. Company & People below */}
          <section className="space-y-3">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground/70">Company & People</h2>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {r.account?.name && (
                r.account.id ? (
                  <Link to={`/companies/${r.account.id}`}
                    className="flex min-w-0 items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3 no-underline transition-colors hover:bg-hover">
                    <AccountLogo name={r.account.name} domain={r.account.domain} size={34} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-semibold text-foreground">{r.account.name}</p>
                      <p className="truncate text-[12px] text-muted-foreground">
                        {[r.account.domain, r.icp ? `Fit ${r.icp.score}` : null].filter(Boolean).join(" · ") || "Company"}
                      </p>
                    </div>
                  </Link>
                ) : (
                  <div className="flex min-w-0 items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3">
                    <AccountLogo name={r.account.name} domain={r.account.domain} size={34} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-semibold text-foreground">{r.account.name}</p>
                      {r.account.domain && <p className="truncate text-[12px] text-muted-foreground">{r.account.domain}</p>}
                    </div>
                  </div>
                )
              )}

              {r.person?.name && (
                <Link to={`/people/${r.person.id}`}
                  className="flex min-w-0 items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3 no-underline transition-colors hover:bg-hover">
                  <EntityAvatar kind="person" name={r.person.name} email={r.person.email} photoUrl={r.person.photo_url}
                    className="h-[34px] w-[34px] flex-shrink-0 rounded-full" textClassName="text-[12px] font-semibold" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-foreground">{r.person.name}</p>
                    <p className="truncate text-[12px] text-muted-foreground">{r.person.email || "Person"}</p>
                  </div>
                </Link>
              )}

              {r.deal && (
                <Link to={`/deals/${r.deal.id}`}
                  className="flex min-w-0 items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3 no-underline transition-colors hover:bg-hover sm:col-span-2">
                  <span className="flex h-[34px] w-[34px] flex-shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <DollarSign className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-foreground">{r.deal.name || "Deal"}</p>
                    <p className="truncate text-[12px] text-muted-foreground">
                      {[money(r.deal.value), r.deal.stage].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </Link>
              )}
            </div>
          </section>

          {/* 3. Recent email / conversation context (when present) */}
          {recentEmails.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground/70">Recent email</h2>
              <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline bg-card">
                {recentEmails.map((m) => (
                  <div key={m.id} className="px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {m.subject || (m.outbound ? m.sender_name || "Our team" : r.person?.name || "Email")}
                      </span>
                      <span className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
                        {formatDistanceToNowStrict(new Date(m.at), { addSuffix: true })}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-4 whitespace-pre-line text-[13px] leading-relaxed text-foreground/80">
                      {m.body}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4. Drafted email / next step */}
          <section className="space-y-3">
            <h2 className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground/70">
              <Mail className="h-3.5 w-3.5" /> Email
            </h2>
            <div className="rounded-xl border border-hairline bg-card p-4">
              {r.person?.id
                ? <DraftEmail key={r.id} entityId={r.person.id} auto why={draftReason(r)} />
                : <p className="text-[13px] text-muted-foreground">No one at this account to write to yet.</p>}
            </div>
          </section>
        </div>
      </TabBody>
    </RecordShell>
  );
}
