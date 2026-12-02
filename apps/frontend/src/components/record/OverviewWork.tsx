// Under a record's Summary (GET-1279): what is still to do with them on the left, what is coming up
// on the right. Outstanding tasks are the record's open tasks, the soonest due first; upcoming
// meetings are the calendar's next two weeks with them. Each card says plainly when it is empty.
import { CalendarDays, Plus } from "lucide-react";
import { day, time } from "@/lib/format";
import { cn } from "@/lib/utils";

type TaskRow = { id?: string; title?: string; due_at?: string | null; due_phrase?: string | null; owner_name?: string | null };
type MeetingRow = { id?: string; title?: string | null; when?: string | null; status?: string | null };

const SHOWN = 5;
const ts = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : Infinity; };

export function OverviewWork({ tasks, meetings, onAllTasks, onAddTask, name }: {
  tasks: TaskRow[]; meetings: MeetingRow[]; onAllTasks?: () => void; onAddTask?: () => void; name: string;
}) {
  const open = [...tasks].sort((a, b) => ts(a.due_at) - ts(b.due_at));
  const now = Date.now();
  const coming = meetings.filter((m) => m.status !== "cancelled" && m.when && Date.parse(m.when) > now)
    .sort((a, b) => ts(a.when) - ts(b.when));
  return (
    <div className="grid min-w-0 gap-4 md:grid-cols-[1.6fr_1fr]">
      <Panel title="Outstanding tasks" action={onAddTask && (
        <button type="button" onClick={onAddTask} aria-label="Add task" className="rounded-md p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><Plus className="size-4" /></button>
      )}>
        {open.length ? (
          <ul className="divide-y divide-hairline">
            {open.slice(0, SHOWN).map((t, i) => (
              <li key={t.id ?? i} className="flex items-baseline gap-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{t.title}</span>
                <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{t.due_at ? day(t.due_at) : t.due_phrase ?? ""}</span>
              </li>
            ))}
            {open.length > SHOWN && onAllTasks && (
              <li className="pt-2"><button type="button" onClick={onAllTasks} className="text-[12px] text-muted-foreground hover:text-foreground">All {open.length} tasks</button></li>
            )}
          </ul>
        ) : <Empty title="No outstanding tasks" text={`Nothing open with ${name}. New tasks appear here as calls and emails are read.`} />}
      </Panel>
      <Panel title="Upcoming meetings">
        {coming.length ? (
          <ul className="divide-y divide-hairline">
            {coming.slice(0, SHOWN).map((m, i) => (
              <li key={m.id ?? i} className="flex items-baseline gap-3 py-2">
                <CalendarDays className="size-3.5 flex-shrink-0 translate-y-0.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{m.title || "Meeting"}</span>
                <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{day(m.when)} {time(m.when)}</span>
              </li>
            ))}
          </ul>
        ) : <Empty title="No upcoming meetings" text={`Nothing on the calendar with ${name} yet. Scheduled meetings show up here.`} />}
      </Panel>
    </div>
  );
}

function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-foreground">{title}</h2>
        {action}
      </div>
      <div className={cn("min-h-[150px] rounded-2xl border border-border/70 bg-card px-4 py-2")}>{children}</div>
    </section>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex min-h-[134px] flex-col items-center justify-center px-4 text-center">
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      <p className="max-w-[340px] pt-1 text-[12px] text-muted-foreground">{text}</p>
    </div>
  );
}
