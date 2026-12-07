// The Inbox (GET-1399): the signals and people worth going back to, on accounts already in the graph.
// One row per account, with the colored Signal pill and summary in the first column. Clicking a row
// opens a full-page Signal detail view (/inbox/:id) in the same centered reading column as Companies
// and People: Signal on top, Company & People below, and the Email / conversation below that.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ArrowLeft, Building2, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, ExternalLink, ListFilter, Radio, Sparkles, Target, User } from "lucide-react";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toolbarButtonCls } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { ApprovalCard, type PendingAction } from "@/components/ApprovalCard";
import { EntityAvatar } from "@/components/EntityAvatar";
import { AccountLogo } from "@/components/pipeline/DealBits";
import { RecentActivity, buildAccountFeed } from "@/components/account/AccountActivity";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { Grid, td } from "@/components/logdrawer/table";
import { RecordShell, TabBody } from "@/components/record/RecordLayout";
import { RecordHeader } from "@/components/record/RecordHeader";
import { useTopBarCrumbs, useTopBarSlot } from "@/components/shell/topBar";
import { createPortal } from "react-dom";
import { SignalBadge, SignalCell } from "@/components/signals/SignalPill";
import { inboxRowSignal, signalTag } from "@/lib/signalTags";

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
const apiUrl = import.meta.env.VITE_API_URL ?? "";

const btn = "h-7 rounded-md px-2 text-[12px]";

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
  const openIdx = id ? rows.findIndex((r) => r.id === id) : -1;
  const open = openIdx >= 0 ? rows[openIdx] : (id ? all.find((r) => r.id === id) ?? null : null);
  const count = (k: Kind) => (q.data ? all.filter((r) => r.kind === k).length : undefined);

  const act = async (r: InboxSignal, action: "done" | "dismiss" | "snooze", body?: { days?: number }) => {
    setBusy(r.id); setError("");
    const currentList = rows;
    const pos = currentList.findIndex((x) => x.id === r.id);
    const nextItem = pos >= 0 ? (currentList[pos + 1] ?? currentList[pos - 1] ?? null) : null;
    try {
      await call(`/api/inbox/signals/${r.id}/${action}`, {
        method: "POST",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { setError("Couldn't save."); }
    setBusy("");
    cache.setQueryData<{ items: InboxSignal[] }>(["inbox-signals", ws], (d) => d && { items: d.items.filter((x) => x.id !== r.id) });
    if (id === r.id) {
      if (nextItem) navigate(`/inbox/${nextItem.id}`, { replace: true });
      else navigate("/inbox");
    }
  };
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  if (id) {
    const navList = openIdx >= 0 ? rows : all;
    const navIdx = navList.findIndex((r) => r.id === id);
    const prevRow = navIdx > 0 ? navList[navIdx - 1] : null;
    const nextRow = navIdx >= 0 && navIdx < navList.length - 1 ? navList[navIdx + 1] : null;
    return (
      <SignalDetailPage
        row={open}
        loading={q.isLoading}
        busy={busy === id}
        position={navIdx >= 0 ? { index: navIdx + 1, total: navList.length } : null}
        onPrev={prevRow ? () => navigate(`/inbox/${prevRow.id}`) : null}
        onNext={nextRow ? () => navigate(`/inbox/${nextRow.id}`) : null}
        onBack={() => navigate("/inbox")}
        onDone={() => open && act(open, "done")}
        onDismiss={() => open && act(open, "dismiss")}
        onSnooze={(days) => open && act(open, "snooze", { days })}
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

/** Inline record chip matching BriefBody.tsx so Company, Person, and Deal feel native to the Brief. */
function InlineEntityChip({ to, children }: { to?: string | null; children: React.ReactNode }) {
  const cls = "mx-px inline-flex max-w-full items-center gap-1.5 rounded-md border border-hairline bg-card px-1.5 py-px align-middle text-[12.5px] font-medium leading-[18px] text-foreground no-underline transition-colors hover:bg-hover";
  return to ? <Link to={to} className={cls}>{children}</Link> : <span className={cls}>{children}</span>;
}

/**
 * Email composer for a Signal detail page: tries to draft via AI (ApprovalCard with direct Send),
 * and always provides a clean editable email form (To / Subject / Body) with direct Open in Gmail
 * so you can write and send immediately even if AI drafting is unavailable.
 */
function SignalEmailComposer({ row: r, defaultSubject }: { row: InboxSignal; defaultSubject: string }) {
  const { session } = useAuth();
  const { call } = useApi();
  const entityId = r.person?.id ?? null;
  const [state, setState] = useState<"idle" | "drafting" | "ready" | "sent" | "discarded">("idle");
  const [action, setAction] = useState<PendingAction | null>(null);
  const [to, setTo] = useState(r.person?.email ?? "");
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);

  const runDraft = async () => {
    if (!entityId) return;
    setState("drafting");
    setDraftError(null);
    try {
      const out = await call<{ action?: PendingAction; error?: string }>("/api/studio/draft", {
        method: "POST",
        body: JSON.stringify({ entityId, title: draftReason(r) }),
      });
      if (out.action) {
        setAction(out.action);
        if (out.action.recipient_email) setTo(out.action.recipient_email);
        if (out.action.subject) setSubject(out.action.subject);
        if (out.action.body) setBody(out.action.body);
        setState("ready");
      } else {
        setDraftError(out.error === "no_email" ? "No email address on file for this person." : "AI draft unavailable right now. You can write below and open in Gmail.");
        setState("idle");
      }
    } catch {
      setDraftError("AI draft unavailable right now. You can write below and open in Gmail.");
      setState("idle");
    }
  };

  useEffect(() => {
    if (entityId && r.person?.email) void runDraft();
  }, [r.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to.trim())}&su=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(body.trim())}`;

  if (state === "sent") return <p className="text-[13px] text-muted-foreground">Email sent.</p>;
  if (state === "discarded") return <p className="text-[13px] text-muted-foreground">Draft discarded.</p>;

  if (state === "ready" && action) {
    return (
      <div className="space-y-2.5">
        <ApprovalCard
          action={action}
          token={session?.access_token ?? ""}
          apiUrl={apiUrl}
          className="mt-0"
          onDecided={(o) => setState(o === "sent" ? "sent" : "discarded")}
        />
        <div className="flex justify-end">
          <a href={gmailUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground no-underline transition-colors hover:text-foreground">
            Open in Gmail <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-hairline bg-card">
      <div className="divide-y divide-hairline text-[13px]">
        <div className="flex items-center gap-3 px-3.5 py-2">
          <span className="w-14 shrink-0 text-[12px] text-muted-foreground/70">To</span>
          <input
            type="email"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@company.com"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/45"
          />
        </div>
        <div className="flex items-center gap-3 px-3.5 py-2">
          <span className="w-14 shrink-0 text-[12px] text-muted-foreground/70">Subject</span>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/45"
          />
        </div>
        <div className="px-3.5 py-2.5">
          <textarea
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={state === "drafting" ? "Drafting email…" : `Write to ${r.person?.name ?? "them"}…`}
            className="w-full resize-y bg-transparent text-[13px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/45"
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-muted/20 px-3.5 py-2">
        <div className="min-w-0 text-[12px] text-muted-foreground">
          {state === "drafting" ? "Drafting…" : draftError ?? null}
        </div>
        <div className="flex items-center gap-2">
          {entityId && (
            <button
              type="button"
              disabled={state === "drafting"}
              onClick={runDraft}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" /> Draft with AI
            </button>
          )}
          <a
            href={gmailUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md bg-foreground px-3 text-[12px] font-medium text-background no-underline transition-opacity hover:opacity-90",
              !to.trim() && "pointer-events-none opacity-40",
            )}
          >
            Open in Gmail <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
}

/**
 * Full-page Signal detail view (/inbox/:id), matching the exact minimalistic centered reading
 * column of Companies and People: RecordHeader on top, a short signal brief with inline chips,
 * minimal Company & People strip, Recent activity (same component as Companies), and Email below.
 */
function SignalDetailPage({
  row: r,
  loading,
  busy,
  position,
  onPrev,
  onNext,
  onBack,
  onDone,
  onDismiss,
  onSnooze,
}: {
  row: InboxSignal | null;
  loading: boolean;
  busy: boolean;
  position: { index: number; total: number } | null;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  onBack: () => void;
  onDone: () => void;
  onDismiss: () => void;
  onSnooze: (days: number) => void;
}) {
  const navigate = useNavigate();
  const { ws, call } = useApi();
  const topBarSlot = useTopBarSlot();
  const sig = r ? inboxRowSignal(r) : null;
  const tag = sig ? signalTag(sig) : null;

  const crumbs = useMemo(() => {
    if (!tag) return [{ label: "Inbox", href: "/inbox" }];
    const suffix = r?.account?.name ? `${tag.label} · ${r.account.name}` : tag.label;
    return [{ label: "Inbox", href: "/inbox" }, { label: suffix }];
  }, [tag, r?.account?.name]);
  useTopBarCrumbs(crumbs);

  // Keyboard triage: J/↓ next, K/↑ previous, E done, X not relevant, S snooze 1 day, Esc back to Inbox.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if ((k === "j" || e.key === "ArrowDown") && onNext) { e.preventDefault(); onNext(); }
      else if ((k === "k" || e.key === "ArrowUp") && onPrev) { e.preventDefault(); onPrev(); }
      else if (k === "e" && !busy && r) { e.preventDefault(); onDone(); }
      else if (k === "x" && !busy && r) { e.preventDefault(); onDismiss(); }
      else if (k === "s" && !busy && r) { e.preventDefault(); onSnooze(1); }
      else if (e.key === "Escape") { e.preventDefault(); onBack(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNext, onPrev, onDone, onDismiss, onSnooze, onBack, busy, r]);

  const accountDetailQ = useQuery({
    queryKey: ["inbox-signal-activity", ws, r?.account?.id],
    enabled: !!ws && !!r?.account?.id,
    queryFn: () =>
      call<{ activity?: any[]; calls?: any[]; documents?: any[]; signals?: any[] }>(
        `/api/companies/${r!.account!.id}/detail`,
      ).catch(() => ({ activity: [], calls: [], documents: [], signals: [] })),
  });
  const feed = useMemo(
    () =>
      buildAccountFeed({
        acts: accountDetailQ.data?.activity ?? [],
        calls: accountDetailQ.data?.calls,
        documents: accountDetailQ.data?.documents,
        signals: accountDetailQ.data?.signals,
      }),
    [accountDetailQ.data],
  );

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
  const headerName = r.account?.name || r.person?.name || tag.label;
  const headerAvatar = r.account?.name
    ? <AccountLogo name={r.account.name} domain={r.account.domain} size={40} />
    : <EntityAvatar kind="person" name={r.person?.name || tag.label} email={r.person?.email} photoUrl={r.person?.photo_url}
        className="h-10 w-10 flex-shrink-0 rounded-full" textClassName="text-[14px] font-semibold" />;
  const sinceRel = r.last?.at ? formatDistanceToNowStrict(new Date(r.last.at), { addSuffix: true }) : r.since ? formatDistanceToNowStrict(new Date(r.since), { addSuffix: true }) : null;
  const subBits = [
    r.last?.at ? `${r.kind === "reply" ? "Last from them" : r.kind === "followup" ? "Due" : r.kind === "signal" ? "Seen" : "Last conversation"} ${sinceRel}` : null,
    r.last?.title || null,
    r.last?.talks ? `${r.last.talks} touches` : null,
    r.since ? format(new Date(r.since), "d MMM yyyy") : null,
  ].filter(Boolean);

  const companyChip = r.account?.name ? (
    <InlineEntityChip to={r.account.id ? `/companies/${r.account.id}` : null}>
      <AccountLogo name={r.account.name} domain={r.account.domain} size={14} />
      <span className="truncate">{r.account.name}</span>
    </InlineEntityChip>
  ) : null;

  const personChip = r.person?.name ? (
    <InlineEntityChip to={`/people/${r.person.id}`}>
      <EntityAvatar kind="person" name={r.person.name} email={r.person.email} photoUrl={r.person.photo_url}
        className="h-3.5 w-3.5 flex-shrink-0 rounded-full" textClassName="text-[7px] font-semibold" />
      <span className="truncate">{r.person.name}</span>
    </InlineEntityChip>
  ) : null;

  const dealChip = r.deal ? (
    <InlineEntityChip to={`/deals/${r.deal.id}`}>
      <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/70" />
      <span className="truncate">{r.deal.name || "Deal"}</span>
      {r.deal.stage && <span className="truncate font-normal text-muted-foreground">{r.deal.stage}</span>}
    </InlineEntityChip>
  ) : null;

  const nextStepLine = r.kind === "followup"
    ? "Draft and send a short follow-up email to close the loop on this promise."
    : r.kind === "reply"
      ? "Draft and send a quick reply to pick up where the conversation left off."
      : r.kind === "stalled"
        ? "Send a brief check-in to surface the open question and agree on one small next step."
        : "Reach out while this signal is still fresh and address it directly.";

  const defaultSubject = r.last?.title
    ? (r.kind === "reply" && !/^re:/i.test(r.last.title) ? `Re: ${r.last.title}` : r.last.title)
    : `Quick follow-up${r.account?.name ? ` · ${r.account.name}` : ""}`;

  return (
    <RecordShell narrow>
      {topBarSlot && position && position.total > 1 && createPortal(
        <div className="ml-2 flex items-center gap-1 text-[12px] tabular-nums text-muted-foreground">
          <button type="button" disabled={!onPrev} onClick={onPrev ?? undefined} title="Previous (K)" aria-label="Previous signal"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-hover hover:text-foreground disabled:opacity-30">
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span>{position.index} of {position.total}</span>
          <button type="button" disabled={!onNext} onClick={onNext ?? undefined} title="Next (J)" aria-label="Next signal"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-hover hover:text-foreground disabled:opacity-30">
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>,
        topBarSlot,
      )}
      <RecordHeader
        avatar={headerAvatar}
        name={headerName}
        tag={<SignalBadge signal={sig} />}
        sub={subBits.length > 0 ? <span>{subBits.join(" · ")}</span> : undefined}
        right={<>
          <button type="button" disabled={busy} onClick={onDismiss} title="Not relevant (X)"
            className="h-8 rounded-md px-2.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50">
            Not relevant
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={busy} title="Snooze (S)"
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50">
                <Clock className="h-3.5 w-3.5" /> Snooze
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40 p-1">
              <DropdownMenuItem onSelect={() => onSnooze(1)} className="text-[12.5px]">Tomorrow</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onSnooze(3)} className="text-[12.5px]">In 3 days</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onSnooze(7)} className="text-[12.5px]">Next week</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" disabled={busy} onClick={onDone} title="Done (E)"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border)/0.8)] transition-colors hover:bg-hover disabled:opacity-50">
            <Check className="h-3.5 w-3.5" /> Done
          </button>
        </>}
      />
      <div className="mx-4 border-b border-hairline sm:mx-7" />

      <TabBody>
        <div className="min-w-0 space-y-8 px-3 text-[13.5px] leading-[1.65] text-foreground/90">
          {/* 1. Short signal brief */}
          <section className="min-w-0">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-foreground/75">{tag.label}</h2>
              {sinceRel && <span className="text-[11.5px] text-muted-foreground/60">{sinceRel}</span>}
            </div>
            <p>
              {r.kind === "followup" ? (
                <>
                  {personChip ?? "This contact"}{companyChip ? <> at {companyChip}</> : null} is owed a follow-up: {headline}. {nextStepLine}
                </>
              ) : r.kind === "reply" ? (
                <>
                  {personChip ?? "This contact"}{companyChip ? <> at {companyChip}</> : null} is waiting on a reply ({headline}). {nextStepLine}
                </>
              ) : r.kind === "stalled" ? (
                <>
                  {dealChip ?? "This deal"}{companyChip ? <> with {companyChip}</> : null} has gone quiet ({headline}){personChip ? <> since last talking to {personChip}</> : null}. {nextStepLine}
                </>
              ) : (
                <>
                  {companyChip ?? "This account"}{personChip ? <> ({personChip})</> : null} triggered a {tag.label.toLowerCase()} signal: {headline}. {nextStepLine}
                </>
              )}
            </p>
            {showQuote && (
              <p className="mt-3 border-l-2 border-hairline pl-3 text-[13px] italic text-muted-foreground">
                “{quote}”
              </p>
            )}
          </section>

          {/* 2. Minimal Company & people chips (no domain/email clutter) */}
          {(companyChip || personChip || dealChip) && (
            <section className="min-w-0">
              <h2 className="mb-2 text-[13px] font-semibold text-foreground/75">Company & people</h2>
              <div className="flex flex-wrap items-center gap-2">
                {companyChip}
                {personChip}
                {dealChip}
              </div>
            </section>
          )}

          {/* 3. Recent activity (same component as Companies page) */}
          {r.account?.id && feed.length > 0 && (
            <section className="min-w-0">
              <RecentActivity items={feed} limit={5} onAll={() => navigate(`/companies/${r.account!.id}`)} />
            </section>
          )}

          {/* 4. Email composer (direct Send via Root + Open in Gmail) */}
          <section className="min-w-0">
            <h2 className="mb-2 text-[13px] font-semibold text-foreground/75">Email</h2>
            <SignalEmailComposer key={r.id} row={r} defaultSubject={defaultSubject} />
          </section>
        </div>
      </TabBody>
    </RecordShell>
  );
}
