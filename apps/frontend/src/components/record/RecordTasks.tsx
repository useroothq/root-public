// A record's Tasks tab, in the Inbox's design (2026-11-05): the same three tabs (Commitments,
// Waiting on, Done) with counts, the same table (the item, the contact, when it is due, where it came
// from, Snooze and Done on the row), and the same side panel when a row is clicked. It lists only
// this record's tasks: the account's, the deal's, or the person's. Done, Snooze and the due day write
// the task itself, so the record, the Inbox and the Tasks page agree.
//
// The caller's sections still group the open rows (a deal's "On this deal" and "On the account",
// an account's Overdue / This week / Later); each becomes a quiet group row in the table.
import { useMemo, useState } from "react";
import { format } from "date-fns";
import { Calendar, CheckCircle2, Circle, FileText, Plug, Plus, User } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/components/ui/sonner";
import { EmptyState } from "@/components/ui/empty-state";
import { Chip, Grid, Source, td } from "@/components/logdrawer/table";
import { TaskPanel, taskSource } from "@/components/inbox/InboxPanels";
import { dueDate, isLate, snoozeDays, type TaskRecord } from "@/components/tasks/taskModel";
import { cn } from "@/lib/utils";
import { taskSectionLabel, type TaskListState, type TaskPerson } from "@/components/record/RecordParts";
import { useT, getAppLanguage } from "@/i18n";

/** A short due day: "Nov 8" in English, "08.11." in German (GET-1216). */
const short = (d: Date) => format(d, getAppLanguage() === "de" ? "dd.MM." : "MMM d");

type Tab = "commitments" | "waiting" | "done";
const btn = "h-7 rounded-md px-2 text-[12px]";

export function RecordTasks({ state, sections, empty, onToggle, personOf, onAdd }: {
  state: TaskListState;
  /** Open rows in the caller's groups, and the done rows in a section marked `done`. */
  sections: { label: string; rows: any[]; done?: boolean }[];
  empty: string;
  /** Close a task, or reopen one: the page's own optimistic write. */
  onToggle?: (t: any, next: "open" | "done" | "ignored") => void;
  personOf?: (id: string) => TaskPerson | null | undefined;
  onAdd?: () => void;
  /** Kept so the record pages can pass what TaskList took; the panel shows the quote and the record. */
  showQuote?: boolean; recordName?: string | null; recordDomain?: string | null;
}) {
  const { session, userData } = useAuth();
  const tr = useT();
  const token = session?.access_token ?? "";
  const wsId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const [tab, setTab] = useState<Tab>("commitments");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  // A due day set here shows at once; the next load reads it from the API.
  const [dueOverride, setDueOverride] = useState<Record<string, string | null>>({});
  const withDue = (t: any) => (t?.id && t.id in dueOverride ? { ...t, due_at: dueOverride[t.id], due_phrase: dueOverride[t.id] ? null : t.due_phrase } : t);

  const groups = useMemo(() => sections.filter((s) => !s.done).map((s) => ({ ...s, rows: s.rows.map(withDue) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sections, dueOverride]);
  const done = useMemo(() => sections.filter((s) => s.done).flatMap((s) => s.rows), [sections]);
  const pick = (waiting: boolean) => groups.map((g) => ({ ...g, rows: g.rows.filter((t) => !!t.awaiting_them === waiting) })).filter((g) => g.rows.length);
  const ours = pick(false);
  const theirs = pick(true);
  const count = (gs: { rows: any[] }[]) => gs.reduce((n, g) => n + g.rows.length, 0);

  const all = [...groups.flatMap((g) => g.rows), ...done];
  const openTask = all.find((t) => t.id === openId) ?? null;

  const setDue = async (t: any, day: string | null) => {
    if (!token || !wsId || !t?.id) return;
    const [entityId, property] = String(t.id).split(/:(.+)/);
    setBusy(t.id);
    setDueOverride((d) => ({ ...d, [t.id]: day }));
    try {
      const r = await fetch(`${import.meta.env.VITE_API_URL ?? ""}/api/tasks/${entityId}/${encodeURIComponent(property)}/due?workspaceId=${wsId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ workspaceId: wsId, due_at: day }),
      });
      if (!r.ok) throw new Error(String(r.status));
    } catch {
      setDueOverride((d) => { const x = { ...d }; delete x[t.id]; return x; });
      toast.error(tr("recordPage.tasks.couldNotSaveDue"));
    } finally { setBusy(""); }
  };
  const snooze = (t: any) => { setOpenId(null); return setDue(t, snoozeDays().nextMonday); };
  const finish = (t: any) => { setOpenId(null); onToggle?.(t, "done"); };
  const reopen = (t: any) => onToggle?.(t, "open");
  const ignore = (t: any) => { setOpenId(null); onToggle?.(t, "ignored"); };

  if (state === "loading") return <p className="py-12 text-center text-[13px] text-muted-foreground/70">{tr("recordPage.tasks.loading")}</p>;
  if (state === "error") return <EmptyState title={tr("recordPage.tasks.loadError")} body={tr("recordPage.tasks.reloadToRetry")} />;

  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const contactOf = (t: any, waiting: boolean) => {
    const named = waiting ? (t.owed_by ?? t.for_name) : t.for_name;
    return named ?? (t.for_entity_id ? personOf?.(t.for_entity_id)?.name : null) ?? "";
  };

  const row = (t: any, waiting: boolean, closed = false) => {
    const due = dueDate(t as TaskRecord);
    return (
      <tr key={t.id} onClick={() => setOpenId(t.id)} className={cn("cursor-pointer hover:bg-hover", openId === t.id && "bg-hover")}>
        <td className={td} title={t.quote ? `“${t.quote}”` : t.title}>
          <span className="flex min-w-0 items-center gap-2">
            {onToggle && closed && (
              <button type="button" onClick={(e) => { stop(e); reopen(t); }}
                aria-label={closed ? tr("recordPage.tasks.reopen") : tr("recordPage.tasks.markDone")} title={closed ? tr("recordPage.tasks.reopen") : tr("recordPage.tasks.markDone")}
                className={cn("flex-shrink-0 transition-colors", closed ? "text-emerald-600 hover:text-muted-foreground" : "text-muted-foreground/40 hover:text-emerald-600")}>
                {closed ? <CheckCircle2 className="h-4 w-4" /> : <Circle className="h-4 w-4" />}
              </button>
            )}
            <span className={cn("truncate", closed && "text-muted-foreground line-through")}>{t.title}</span>
          </span>
        </td>
        <td className={td}>{contactOf(t, waiting)}</td>
        <td className={cn(td, "tabular-nums")}>
          {closed ? <span className="text-muted-foreground/70">{t.completed_at ? short(new Date(t.completed_at)) : ""}</span>
            : due ? (isLate(t as TaskRecord) ? <Chip tone="warn">{short(due)}</Chip> : short(due)) : ""}
        </td>
        <td className={td}>
          {t.source_url ? <a href={t.source_url} target="_blank" rel="noreferrer" onClick={stop} className="hover:underline"><Source source={taskSource(t)} /></a> : <Source source={taskSource(t)} />}
        </td>
        <td className={cn(td, "text-right")} onClick={stop}>
          {closed ? (
            <span className="text-[12px] text-muted-foreground/70">{t.completed_by === "user" ? tr("recordPage.tasks.closedByHandCap") : t.completed_by ? tr("recordPage.tasks.closedAutomaticallyCap") : tr("recordPage.tasks.done")}</span>
          ) : (
            // Ignore and a tick (GET-1336), the Inbox's row actions. Snooze stays in the side panel.
            onToggle ? <span className="inline-flex items-center gap-2">
              <button type="button" disabled={busy === t.id} onClick={() => ignore(t)}
                className={cn(btn, "text-destructive/90 hover:bg-destructive/10 hover:text-destructive disabled:opacity-50")}>{tr("recordPage.tasks.ignore")}</button>
              <input type="checkbox" checked={false} disabled={busy === t.id} onChange={() => finish(t)}
                aria-label={waiting ? tr("recordPage.tasks.received") : tr("recordPage.tasks.done")} title={waiting ? tr("recordPage.tasks.received") : tr("recordPage.tasks.done")}
                className="h-4 w-4 cursor-pointer rounded border-border accent-foreground disabled:opacity-50" />
            </span> : null
          )}
        </td>
      </tr>
    );
  };
  // A group row when the caller grouped the open rows ("On this deal", "Overdue"…).
  const grouped = (gs: { label: string; rows: any[] }[], waiting: boolean) => gs.flatMap((g) => [
    ...(gs.length > 1 || g.label !== "Open" ? [(
      <tr key={`g:${g.label}`} className="bg-muted/30">
        <td colSpan={5} className={cn("h-8 border-b border-hairline px-3 text-[12px] font-medium", g.label === "Overdue" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {taskSectionLabel(g.label)} <span className="font-normal tabular-nums text-muted-foreground/60">{g.rows.length}</span>
        </td>
      </tr>
    )] : []),
    ...g.rows.map((t) => row(t, waiting)),
  ]);

  const cols = [
    { label: tr("recordPage.tasks.item"), icon: FileText }, { label: tab === "waiting" ? tr("recordPage.tasks.waitingOn") : tr("recordPage.tasks.contact"), icon: User, w: 170 },
    { label: tab === "done" ? tr("recordPage.tasks.closed") : tr("recordPage.tasks.due"), icon: Calendar, w: 96 }, { label: tr("recordPage.tasks.sourceCol"), icon: Plug, w: 130 }, { label: "", w: 150 },
  ];
  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: "commitments", label: tr("recordPage.tasks.commitments"), n: count(ours) },
    { id: "waiting", label: tr("recordPage.tasks.waitingOn"), n: count(theirs) },
    { id: "done", label: tr("recordPage.tasks.done"), n: done.length },
  ];

  return (
    <div className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-xl border border-border/70 bg-card">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-hairline px-2 py-1.5">
        {tabs.map((x) => (
          <button key={x.id} type="button" onClick={() => { setTab(x.id); setOpenId(null); }} aria-pressed={tab === x.id}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors",
              tab === x.id ? "bg-hover font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {x.label}<span className="tabular-nums text-muted-foreground/60">{x.n}</span>
          </button>
        ))}
        <span className="flex-1" />
        {onAdd && (
          <button type="button" onClick={onAdd}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            <Plus className="h-3.5 w-3.5" /> {tr("recordPage.tasks.addTask")}
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          <Grid cols={cols} minWidth={720} loading={false}
            empty={tab === "commitments" ? empty : tab === "waiting" ? tr("recordPage.tasks.nobodyOwes") : tr("recordPage.tasks.nothingDone")}>
            {tab === "commitments" ? grouped(ours, false) : tab === "waiting" ? grouped(theirs, true) : done.map((t) => row(t, !!t.awaiting_them, true))}
          </Grid>
        </div>
        {openTask && (
          <TaskPanel key={openTask.id} task={openTask as TaskRecord} waiting={!!openTask.awaiting_them} busy={busy === openTask.id}
            onClose={() => setOpenId(null)} onDone={() => finish(openTask)} onSnooze={() => snooze(openTask)} onDue={(day) => setDue(openTask, day)} />
        )}
      </div>
    </div>
  );
}
