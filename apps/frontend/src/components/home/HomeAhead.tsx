// Home's top row (GET-1137): what's ahead (each row opens its account, GET-1141), then the five newest tasks, above the numbers. Both come
// from GET /api/tasks, so they cover the signed-in person only. A task opens in place (there is no Tasks page).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { day } from "@/lib/format";
import { meetingHref, meetingWhen, newestTasks, nextMeetings, AHEAD_ROWS } from "@/lib/homeAhead";
import { cn } from "@/lib/utils";
import type { Meeting } from "@/components/home/types";
import type { TaskRecord } from "@/components/tasks/taskModel";
import { useTaskDialog } from "@/components/tasks/TaskDialog";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

const th = "h-8 whitespace-nowrap px-2 text-[11.5px] font-normal text-muted-foreground/70";
const td = "h-10 px-2 py-0 text-[13px] first:rounded-l-lg last:rounded-r-lg";
const quiet = "text-[12px] tabular-nums text-muted-foreground/70";
const row = "cursor-pointer border-0 hover:bg-hover";

type TaskList = { meetings: Meeting[]; commitments: TaskRecord[] };

function Panel({ title, to, children }: { title: string; to?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-2xl border border-border/70 bg-card p-2">
      <div className="flex items-baseline justify-between px-2 pb-1 pt-1.5">
        <h2 className="section-title">{title}</h2>
        {to && <Link to={to} className="text-[12px] text-muted-foreground transition-colors duration-fast hover:text-foreground">See more</Link>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-2 pb-2 pt-1 text-[13px] text-muted-foreground/70">{children}</p>;
}

function Loading() {
  return (
    <div className="flex flex-col gap-4 px-2 py-3" aria-hidden="true">
      {[70, 54, 62].map((w) => <Skeleton key={w} className="h-2.5" style={{ width: `${w}%` }} />)}
    </div>
  );
}

const meetingName = (m: Meeting) => m.title || m.company || m.name || "Meeting";
const meetingWith = (m: Meeting) => m.company || m.attendees?.[0]?.company || m.attendees?.[0]?.name || m.name || "";

export function HomeAhead() {
  const { session, userData } = useAuth();
  const { can } = usePlan();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const taskDialog = useTaskDialog({ onDue: () => qc.invalidateQueries({ queryKey: ["home-ahead", workspaceId] }) });
  const enabled = can("tasks") && !!token && !!workspaceId;
  const list = useQuery<TaskList | null>({
    queryKey: ["home-ahead", workspaceId],
    queryFn: async () => {
      const r = await fetch(`${apiUrl}/api/tasks?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } });
      return r.ok ? ((await r.json()) as TaskList) : null;
    },
    enabled,
    staleTime: 30_000,
  });
  if (!enabled) return null;

  const loading = list.isLoading;
  const failed = !loading && !list.data;
  const meetings = nextMeetings(list.data?.meetings ?? []);
  const tasks = newestTasks(list.data?.commitments ?? []);

  return (
    <div className="grid flex-shrink-0 grid-cols-1 gap-3 px-4 pb-1 pt-4 sm:px-5 lg:grid-cols-2">
      <Panel title="Coming up">
        {loading ? <Loading /> : failed ? <Empty>Couldn't load your calendar right now.</Empty> : !meetings.length ? <Empty>Nothing booked.</Empty> : (
          <Table className="table-fixed text-[13px]">
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead className={cn(th, "w-[150px]")}>When</TableHead>
                <TableHead className={th}>Meeting</TableHead>
                <TableHead className={cn(th, "w-[120px]")}>With</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {meetings.map((m) => {
                const href = meetingHref(m);
                return (
                <TableRow key={`${m.when}-${meetingName(m)}`} className={href ? row : "border-0"} onClick={href ? () => navigate(href) : undefined}>
                  <TableCell className={cn(td, quiet, "whitespace-nowrap")}>{meetingWhen(m.when)}</TableCell>
                  <TableCell className={cn(td, "truncate")}>{meetingName(m)}</TableCell>
                  <TableCell className={cn(td, "truncate text-[12px] text-muted-foreground/70")}>{meetingWith(m)}</TableCell>
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
      <Panel title="Tasks">
        {loading ? <Loading /> : failed ? <Empty>Couldn't load your tasks right now.</Empty> : !tasks.length ? <Empty>You're all caught up.</Empty> : (
          <Table className="table-fixed text-[13px]">
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead className={th}>Task</TableHead>
                <TableHead className={cn(th, "w-[120px]")}>Account</TableHead>
                <TableHead className={cn(th, "w-[80px] text-right")}>Due</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.slice(0, AHEAD_ROWS).map((t) => (
                <TableRow key={t.id} className={row} onClick={() => taskDialog.open(t)}>
                  <TableCell className={cn(td, "truncate")}>{t.title}</TableCell>
                  <TableCell className={cn(td, "truncate text-[12px] text-muted-foreground/70")}>{t.company ?? t.account ?? ""}</TableCell>
                  <TableCell className={cn(td, quiet, "whitespace-nowrap text-right")}>{t.due_at ? day(t.due_at) : t.due_phrase ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      {taskDialog.dialog}
    </div>
  );
}
