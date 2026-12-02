// The right side of a workspace record's page (GET-1168), like Twenty's record tabs: Timeline,
// Notes and Tasks. The timeline puts every field change (who set it, or the AI with the words from
// the call), every note and the calls of the accounts and people it links to in one line, newest
// first. Notes are the team's, written here. Tasks are the same tab accounts, deals and people have.
import { useEffect, useMemo, useState } from "react";
import { Archive, MessageSquareText, Phone, Sparkles, User } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { useRecordCalls, useRecordHistory, useRecordNotes, type HistoryEntry, type RecordCall, type RecordNote } from "@/hooks/useRecords";
import { RecordTasks } from "@/components/record/RecordTasks";
import { taskSections, useTaskToggle, type TaskListState } from "@/components/record/RecordParts";
import { NewTaskDialog } from "@/components/tasks/NewTaskDialog";
import { displayValue, type FieldDef } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

// Built per call, not once at load: the locale follows the reader's language (GET-1216).
const when = { format: (d: Date) => new Intl.DateTimeFormat(appLocale("en-US"), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d) };
const dayOnly = { format: (d: Date) => new Intl.DateTimeFormat(appLocale("en-US"), { month: "short", day: "numeric", year: "numeric" }).format(d) };
const apiUrl = import.meta.env.VITE_API_URL ?? "";
type Tab = "timeline" | "notes" | "tasks";

type Item =
  | { kind: "change"; at: string; entry: HistoryEntry }
  | { kind: "note"; at: string; note: RecordNote }
  | { kind: "call"; at: string; call: RecordCall };

export function RecordActivity({ recordId, recordName, labelOf, fieldOf }: {
  recordId: string; recordName: string;
  labelOf: (key: string) => string; fieldOf: (key: string) => Pick<FieldDef, "type">;
}) {
  const [tab, setTab] = useState<Tab>("timeline");
  const history = useRecordHistory(recordId);
  const notes = useRecordNotes(recordId);
  const calls = useRecordCalls(recordId);
  const { selfHosted } = usePlan();
  const tasks = useRecordTaskList(recordId, !selfHosted);
  const t = useT();

  const items = useMemo<Item[]>(() => [
    ...(history.data ?? []).map((entry): Item => ({ kind: "change", at: entry.at, entry })),
    ...(notes.notes.data ?? []).map((note): Item => ({ kind: "note", at: note.at, note })),
    ...(calls.data ?? []).filter((c) => c.date).map((call): Item => ({ kind: "call", at: call.date as string, call })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))), [history.data, notes.notes.data, calls.data]);

  const tabs: { id: Tab; label: string; n?: number }[] = [
    { id: "timeline", label: t("recordPage.activity.timeline") },
    { id: "notes", label: t("recordPage.activity.notes"), n: notes.notes.data?.length },
    ...(!selfHosted ? [{ id: "tasks" as const, label: t("recordPage.tasks.tasks"), n: tasks.state === "ready" ? tasks.open.length : undefined }] : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-hairline px-4 py-1.5 lg:px-6">
        {tabs.map((x) => (
          <button key={x.id} type="button" onClick={() => setTab(x.id)} aria-pressed={tab === x.id}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors",
              tab === x.id ? "bg-hover font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {x.label}{x.n ? <span className="tabular-nums text-muted-foreground/60">{x.n}</span> : null}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 lg:px-6">
        {tab === "timeline" && (
          <>
            {(history.isLoading || notes.notes.isLoading) && <p className="text-[12.5px] text-muted-foreground">{t("common.loading")}</p>}
            {history.isSuccess && items.length === 0 && <p className="text-[12.5px] text-muted-foreground">{t("recordPage.activity.nothingYet")}</p>}
            <ol className="relative flex flex-col gap-4 border-l border-hairline pl-5">
              {items.map((it) => it.kind === "change"
                ? <ChangeItem key={`h:${it.entry.id}`} entry={it.entry} label={labelOf(it.entry.key)} field={fieldOf(it.entry.key)} />
                : it.kind === "note" ? <NoteItem key={`n:${it.note.id}`} note={it.note} />
                : <CallItem key={`c:${it.call.ref}`} call={it.call} />)}
            </ol>
          </>
        )}
        {tab === "notes" && <NotesTab notes={notes} />}
        {tab === "tasks" && (
          <>
            <RecordTasks state={tasks.state} sections={taskSections(tasks.open, tasks.done)} empty={t("recordPage.activity.noTasks")}
              onToggle={tasks.toggle} onAdd={tasks.canAdd ? () => tasks.setCreating(true) : undefined} />
            {tasks.canAdd && (
              <NewTaskDialog open={tasks.creating} onOpenChange={tasks.setCreating} token={tasks.token} workspaceId={tasks.wsId}
                meId={tasks.me?.id ?? null} meName={tasks.me?.name ?? null}
                accounts={[{ id: recordId, name: recordName || t("recordPage.activity.thisRecord") }]}
                onCreated={(task, created) => { if (created) tasks.setTasks((s) => ({ ...s, open: [task, ...s.open.filter((x) => x.id !== task.id)] })); }} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function useRecordTaskList(recordId: string, on: boolean) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const wsId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const me = (userData as { user?: { id?: string; name?: string } } | null)?.user ?? null;
  const [tasks, setTasks] = useState<{ open: any[]; done: any[] }>({ open: [], done: [] });
  const [state, setState] = useState<TaskListState>("loading");
  const [creating, setCreating] = useState(false);
  const toggle = useTaskToggle(setTasks);
  useEffect(() => {
    if (!token || !wsId || !recordId || !on) return;
    let cancelled = false;
    setState("loading");
    fetch(`${apiUrl}/api/tasks/record/${recordId}?workspaceId=${wsId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (cancelled) return; setTasks({ open: d.commitments ?? [], done: d.completed ?? [] }); setState("ready"); })
      .catch(() => { if (!cancelled) setState("error"); });
    return () => { cancelled = true; };
  }, [token, wsId, recordId, on]);
  return { ...tasks, setTasks, state, toggle, creating, setCreating, token, wsId, me, canAdd: !!token && !!wsId };
}

function Dot({ tone, children }: { tone: "ai" | "plain"; children: React.ReactNode }) {
  return (
    <span className={cn("absolute -left-[27px] top-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border bg-card",
      tone === "ai" ? "border-violet-400" : "border-border")} aria-hidden>{children}</span>
  );
}

function ChangeItem({ entry: h, label, field }: { entry: HistoryEntry; label: string; field: Pick<FieldDef, "type"> }) {
  const shown = displayValue(field, h.value);
  const ai = h.by.kind === "ai";
  const t = useT();
  return (
    <li className="relative">
      <Dot tone={ai ? "ai" : "plain"}>{ai ? <Sparkles className="h-2 w-2 text-violet-500" /> : <User className="h-2 w-2 text-muted-foreground" />}</Dot>
      <p className="text-[13px] text-foreground">
        <span className="text-muted-foreground">{label}</span>{" "}
        {shown ? <>{t("recordPage.activity.setTo")} <span className="font-medium">{shown}</span></> : t("recordPage.activity.cleared")}
      </p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">
        {h.by.kind === "person" ? (h.by.name ?? t("recordPage.activity.someoneOnTeam"))
          : h.by.kind === "ai" ? t("recordPage.activity.aiFrom", { source: h.by.call ? `“${h.by.call}”` : t("recordPage.tasks.aCall") })
          // GET-1215: which workflow set it, and whether through its webhook.
          : h.by.kind === "workflow" ? `${h.by.name ? t("recordPage.activity.workflowNamed", { name: h.by.name }) : t("recordPage.activity.workflow")}${h.by.via === "webhook" ? t("recordPage.activity.fromItsWebhook") : ""}`
          : h.by.name}
        {" · "}{when.format(new Date(h.at))}
      </p>
      {h.by.kind === "ai" && h.by.quote && (
        <blockquote className="mt-1.5 rounded-lg border border-hairline bg-hover/40 px-2.5 py-1.5 text-[12.5px] italic text-foreground/80">“{h.by.quote}”</blockquote>
      )}
    </li>
  );
}

function NoteItem({ note }: { note: RecordNote }) {
  const t = useT();
  return (
    <li className="relative">
      <Dot tone="plain"><MessageSquareText className="h-2 w-2 text-muted-foreground" /></Dot>
      <p className="text-[12px] text-muted-foreground">{t("recordPage.activity.wroteNote", { name: note.mine ? t("recordPage.activity.you") : note.by_name ?? t("recordPage.activity.someoneOnTeam") })} · {when.format(new Date(note.at))}</p>
      <p className="mt-1 whitespace-pre-wrap rounded-lg border border-hairline px-2.5 py-1.5 text-[13px] text-foreground">{note.text}</p>
    </li>
  );
}

function CallItem({ call }: { call: RecordCall }) {
  const t = useT();
  return (
    <li className="relative">
      <Dot tone="plain"><Phone className="h-2 w-2 text-muted-foreground" /></Dot>
      <p className="text-[13px] text-foreground">{call.title || t("recordPage.activity.aCall")}</p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">{t("recordPage.activity.call")} · {call.date ? dayOnly.format(new Date(call.date)) : ""}</p>
    </li>
  );
}

function NotesTab({ notes }: { notes: ReturnType<typeof useRecordNotes> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const t = useT();
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try { await notes.add(text.trim()); setText(""); } catch (e) { toast.error(e instanceof Error ? e.message : t("recordPage.activity.couldNotSaveNote")); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-border/70 bg-card focus-within:border-foreground/30">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={t("recordPage.activity.writeNote")}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void add(); } }}
          className="block w-full resize-y rounded-xl bg-transparent px-3 py-2.5 text-[13px] outline-none placeholder:text-muted-foreground/60" />
        <div className="flex items-center justify-end gap-2 border-t border-hairline px-2 py-1.5">
          <span className="text-[11.5px] text-muted-foreground/60">⌘ Enter</span>
          <button type="button" disabled={busy || !text.trim()} onClick={add}
            className="h-7 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background disabled:opacity-50">{t("recordPage.activity.addNote")}</button>
        </div>
      </div>
      {notes.notes.isSuccess && notes.notes.data.length === 0 && <p className="text-[12.5px] text-muted-foreground">{t("recordPage.activity.noNotes")}</p>}
      <ul className="flex flex-col gap-3">
        {(notes.notes.data ?? []).map((n) => (
          <li key={n.id} className="group rounded-xl border border-hairline px-3 py-2.5">
            <div className="mb-1 flex items-center gap-2 text-[12px] text-muted-foreground">
              <span>{n.mine ? t("recordPage.activity.you") : n.by_name ?? t("recordPage.activity.someoneOnTeam")}</span>
              <span>·</span><span>{when.format(new Date(n.at))}</span>
              <span className="flex-1" />
              <button type="button" aria-label={t("recordPage.activity.archiveNote")} title={t("recordPage.object.archive")}
                onClick={async () => { try { await notes.archive(n.id); toast.success(t("recordPage.activity.noteArchived")); } catch (e) { toast.error(e instanceof Error ? e.message : t("recordPage.activity.couldNotArchive")); } }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100">
                <Archive className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="whitespace-pre-wrap text-[13px] text-foreground">{n.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
