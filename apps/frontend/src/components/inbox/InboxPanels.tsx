// What opens on the right when an Inbox row is clicked (GET-1156): the item in full, in the record
// panel's look. A commitment or a waiting item shows its fields, what was said and where. Drafts go
// through the one approval door (ApprovalCard): nothing is sent until a person reads it and presses Send.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowUpRight, Building2, Calendar, CheckSquare, CircleDot, Hourglass, Plug, User, Users, Video } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { ApprovalCard, type PendingAction } from "@/components/ApprovalCard";
import { cn } from "@/lib/utils";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { Source, toolOfRef } from "@/components/logdrawer/table";
import { dueDate, isLate, type TaskRecord } from "@/components/tasks/taskModel";
import { Field, PanelSection, RelationChip, SidePanel } from "./SidePanel";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** The tool an item came from (Wispr Flow, Gmail, Fireflies…): its source ref names it; the stored
 *  type ("internal_meeting") is the fallback. Pure. */
export const taskSource = (t: TaskRecord) => toolOfRef(t.source_ref) ?? toolOfRef(t.source_id) ?? t.source_system ?? t.source_type ?? null;
/** The account to show: none for an internal item, whose "account" is our own team record. Pure. */
const taskAccount = (t: TaskRecord) => (t.internal ? null : t.company ?? t.account ?? null);
const btn = "h-8 rounded-md px-3 text-[13px]";

/** A drafted email to one person, for a reason; drafted on open (`auto`) or on a click. */
export function DraftEmail({ entityId, why, auto }: { entityId: string; why: string; auto: boolean }) {
  const { session } = useAuth();
  const { call } = useApi();
  const [state, setState] = useState<"idle" | "drafting" | "done" | "no_email" | "failed" | "sent" | "discarded">("idle");
  const [action, setAction] = useState<PendingAction | null>(null);
  const draft = async () => {
    setState("drafting");
    try {
      const out = await call<{ action?: PendingAction; error?: string }>("/api/studio/draft", { method: "POST", body: JSON.stringify({ entityId, title: why }) });
      if (out.error === "no_email") return setState("no_email");
      setAction(out.action ?? null); setState(out.action ? "done" : "failed");
    } catch { setState("failed"); }
  };
  useEffect(() => { if (auto) void draft(); }, [entityId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state === "idle") return <button type="button" onClick={draft} className={cn(btn, "border border-border/70 hover:bg-hover")}>Draft email</button>;
  if (state === "drafting") return <p className="text-[13px] text-muted-foreground">Drafting…</p>;
  if (state === "no_email") return <p className="text-[13px] text-muted-foreground">No email address on file for this person.</p>;
  if (state === "failed") return <p className="text-[13px] text-muted-foreground">Couldn't draft. <button type="button" onClick={draft} className="underline">Try again</button></p>;
  if (state === "sent") return <p className="text-[13px] text-muted-foreground">Sent.</p>;
  if (state === "discarded") return <p className="text-[13px] text-muted-foreground">Discarded.</p>;
  return action ? (
    <ApprovalCard action={action} token={session?.access_token ?? ""} apiUrl={apiUrl} className="mt-0"
      onDecided={(o) => setState(o === "sent" ? "sent" : "discarded")} />
  ) : null;
}

type ThreadMessage = { id: string; at: string; from: string | null; to: string | string[] | null; subject: string | null; body: string; html: string | null; outbound: boolean; sender_name?: string | null };

/** An email's text with its paragraphs: from the HTML when there is some (read as text, never
 *  rendered), else the stored text. Quoted history ("On … wrote:") is cut. */
function emailText(m: ThreadMessage): string {
  let text = m.body ?? "";
  if (m.html) {
    const doc = new DOMParser().parseFromString(
      m.html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n"), "text/html");
    text = doc.body.textContent ?? text;
  }
  const cut = text.search(/\n\s*On .{4,120}wrote:\s*\n|\n-{2,} ?Original Message|\nAm .{4,120}schrieb .{0,80}:/i);
  return (cut > 0 ? text.slice(0, cut) : text).replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
const EMAIL_TOOLS = new Set(["gmail", "instantly", "smartlead", "emailbison", "lemlist", "outlook"]);
const MEETING_TOOLS = new Set(["wispr", "fireflies", "granola", "fathom", "recall", "fellow", "meeting"]);
const refOf = (t: TaskRecord) => [t.source_ref, t.source_id].find((r) => typeof r === "string" && r.startsWith("source://")) ?? null;
const who = (addr: string | null) => (addr ?? "").replace(/<[^>]*>/, "").replace(/"/g, "").trim() || addr || "Unknown";
const list = (v: string | string[] | null) => (Array.isArray(v) ? v.join(", ") : v ?? "");

/** Where the item was said: the email thread, each email opening in place, or the meeting, which
 *  opens in its own tool. */
function Conversation({ task: t }: { task: TaskRecord }) {
  const { ws, call } = useApi();
  const ref = refOf(t);
  const tool = toolOfRef(ref) ?? taskSource(t);
  // Gmail has threads; Instantly and the other sequencers store each send and reply on the contact.
  const gmail = toolOfRef(ref) === "gmail";
  const email = gmail || (!!tool && EMAIL_TOOLS.has(tool) && !!t.entity_id);
  const path = gmail ? `ref=${encodeURIComponent(ref ?? "")}` : `entity=${t.entity_id}&source=${encodeURIComponent(tool ?? "")}`;
  const thread = useQuery({ queryKey: ["inbox-thread", ws, path], enabled: !!ws && email,
    queryFn: () => call<{ messages: ThreadMessage[] }>(`/api/inbox/thread?${path}`) });
  // Our side's sends carry the name the API resolved (the mailbox's owner, or the workspace's).
  const sender = (m: ThreadMessage) => (m.from ? who(m.from) : m.outbound ? m.sender_name ?? "Our team" : t.for_name ?? "Them");
  const msgs = thread.data?.messages ?? [];
  // The newest email starts open; the others open on a click.
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => { if (msgs.length) setOpen(new Set([msgs[msgs.length - 1].id])); }, [thread.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (email) {
    return (
      <PanelSection title="Conversation">
        {thread.isLoading ? <p className="text-[13px] text-muted-foreground">Loading…</p>
          : !msgs.length ? <p className="text-[13px] text-muted-foreground">No emails you can read here.</p>
          : <div className="-mx-4">
              {msgs.map((m) => {
                const on = open.has(m.id);
                const text = emailText(m);
                const toggle = () => setOpen((o) => { const n = new Set(o); if (on) n.delete(m.id); else n.add(m.id); return n; });
                return (
                  <div key={m.id} className="border-b border-hairline last:border-b-0">
                    <button type="button" aria-expanded={on} onClick={toggle}
                      className="block w-full px-4 pb-1 pt-3 text-left outline-none hover:bg-hover focus-visible:bg-hover">
                      <span className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground">{sender(m)[0]?.toUpperCase()}</span>
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{sender(m)}</span>
                        <span className="flex-shrink-0 text-[12px] text-muted-foreground/70">{formatDistanceToNow(new Date(m.at), { addSuffix: true })}</span>
                      </span>
                      {!on && <span className="block truncate pb-2 pl-7 pt-1 text-[13px] text-muted-foreground/80">{text.replace(/\s+/g, " ")}</span>}
                    </button>
                    {on && (
                      <div className="px-4 pb-4 pl-11">
                        {m.to && <p className="truncate text-[12px] text-muted-foreground/70">to: {list(m.to)}</p>}
                        {m.subject && <p className="mt-1 text-[12px] text-muted-foreground/70">{m.subject}</p>}
                        <p className="mt-2 whitespace-pre-line break-words text-[13px] leading-relaxed text-foreground">{text}</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>}
      </PanelSection>
    );
  }
  if (ref && tool && MEETING_TOOLS.has(tool)) {
    return (
      <PanelSection title="Conversation">
        {/* The Meetings page is gone (2026-11-17): the call opens in its own tool when it has a link. */}
        <a href={t.source_url || undefined} target="_blank" rel="noreferrer"
          className={`-mx-2 flex w-[calc(100%+16px)] items-center gap-2.5 rounded-lg px-2 py-2 text-left ${t.source_url ? "hover:bg-hover" : "pointer-events-none"}`}>
          <Video className="h-4 w-4 flex-shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-foreground">{t.source_title?.split("\n")[0] || "Meeting"}</span>
            <span className="block text-[12px] text-muted-foreground/70"><Source source={tool} />{t.occurred_at ? ` · ${format(new Date(t.occurred_at), "MMM d, yyyy")}` : ""}</span>
          </span>
          {t.source_url && <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
        </a>
      </PanelSection>
    );
  }
  return null;
}

/** A commitment (ours) or a waiting item (theirs). */
export function TaskPanel({ task: t, waiting, busy, onClose, onDone, onSnooze, onDue }: {
  task: TaskRecord; waiting: boolean; busy: boolean; onClose: () => void; onDone: () => void; onSnooze: () => void;
  /** A new due day (yyyy-MM-dd), or null to clear it. */
  onDue: (day: string | null) => void;
}) {
  const due = dueDate(t);
  const contact = waiting ? (t.owed_by ?? t.for_name) : t.for_name;
  const said = t.occurred_at ? format(new Date(t.occurred_at), "MMM d, yyyy") : null;
  return (
    <SidePanel icon={waiting ? Hourglass : CheckSquare} title={t.title} onClose={onClose}
      footer={<>
        <button type="button" disabled={busy} onClick={onSnooze} className={cn(btn, "text-muted-foreground hover:bg-hover hover:text-foreground")}>Snooze</button>
        <button type="button" disabled={busy} onClick={onDone} className={cn(btn, "bg-foreground text-background hover:opacity-90")}>{waiting ? "Received" : "Done"}</button>
      </>}>
      {/* The whole item, however long: the header can only hold a line of it. */}
      <p className="px-4 pt-4 text-[15px] font-medium leading-snug text-foreground">{t.title}</p>
      <PanelSection title="Fields">
        <Field icon={Calendar} label="Due">
          <input type="date" aria-label="Due date" disabled={busy} value={due ? format(due, "yyyy-MM-dd") : ""}
            onChange={(e) => onDue(e.target.value || null)}
            className={cn("h-7 rounded-md border border-transparent bg-transparent px-1.5 text-[13px] hover:border-border/70 focus:border-border focus:outline-none",
              isLate(t) ? "text-amber-700 dark:text-amber-400" : due ? "text-foreground" : "text-muted-foreground/60")} />
        </Field>
        <Field icon={CircleDot} label="Status">
          <select aria-label="Status" disabled={busy} value="open" onChange={(e) => { if (e.target.value === "done") onDone(); }}
            className="h-7 rounded-md border border-transparent bg-transparent px-1 text-[13px] text-foreground hover:border-border/70 focus:border-border focus:outline-none">
            <option value="open">{isLate(t) ? "Overdue" : "Open"}</option>
            <option value="done">{waiting ? "Received" : "Done"}</option>
          </select>
        </Field>
        <Field icon={User} label="Contact">
          {!contact ? <span className="text-muted-foreground/60">None</span>
            : contact === t.for_name && t.for_entity_id ? <Link to={`/contacts/${t.for_entity_id}`}><RelationChip>{contact}</RelationChip></Link>
            : contact}
        </Field>
        {!waiting && t.owner_name && <Field icon={Users} label="Owner">{t.assignee?.name ?? t.owner_label ?? t.owner_name}</Field>}
        <Field icon={Building2} label="Account">
          {!taskAccount(t) ? <span className="text-muted-foreground/60">{t.internal ? "Internal" : "None"}</span>
            : t.company_id ? <Link to={`/companies/${t.company_id}`}><RelationChip>{taskAccount(t)}</RelationChip></Link>
            : <RelationChip>{taskAccount(t)}</RelationChip>}
        </Field>
        <Field icon={Plug} label="Source">
          {t.source_url ? <a href={t.source_url} target="_blank" rel="noreferrer" className="hover:underline"><Source source={taskSource(t)} /></a> : <Source source={taskSource(t)} />}
          {said && <span className="text-muted-foreground/70"> · {said}</span>}
        </Field>
      </PanelSection>
      <Conversation task={t} />
    </SidePanel>
  );
}
