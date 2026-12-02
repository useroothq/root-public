// Workflows (GET-1371): what runs on its own, read-only. Workflows are set up and changed by the
// user's own agent over MCP, so there is no New button and no editor here: a row says what starts
// it, when it runs next, how its last run went, whether it is healthy, and a switch to pause it.
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { format } from "date-fns";
import { Activity, CalendarClock, Check, Clock, Copy, Loader2, PlayCircle, Workflow } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Switch } from "@/components/ui/switch";
import { SkeletonRows } from "@/components/ui/skeleton";
import { when as whenAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { triggerDef } from "@/lib/flows";
import { RUN_WORD, healthOf, runTone, triggerWords } from "@/lib/workflowView";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { ViewTabs } from "@/components/ui/view-tabs";
import { PlaybookGrid, WorkflowLibrary } from "@/components/WorkflowLibrary";
import { useWorkflows, type WorkflowRow } from "@/hooks/useWorkflows";

const triggerLabel = (k: string) => triggerDef(k)?.label ?? null;

/** A small status dot; colour only for status. */
export function Dot({ tone }: { tone: "ok" | "failing" | "running" | "none" }) {
  return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", tone === "ok" ? "bg-positive" : tone === "failing" ? "bg-risk" : tone === "running" ? "bg-warning-dot" : "bg-muted-foreground/30")} />;
}

/** The prompt to give your agent, with a Copy button. */
export function PromptBox({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {});
  };
  return (
    <div className="relative w-full max-w-[520px] rounded-xl border border-border bg-card px-4 pb-4 pt-3.5 text-left">
      <p className="pr-16 font-mono text-[12.5px] leading-relaxed text-foreground/85">{text}</p>
      <button type="button" onClick={copy}
        className="absolute right-2.5 top-2.5 inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** No workflows yet: the first three prompts from Library, and the way to the rest. */
function Empty({ onLibrary }: { onLibrary: () => void }) {
  return (
    <div className="flex w-full flex-col px-4 pb-10 pt-10">
      <p className="text-[14px] text-foreground">No plays yet</p>
      <p className="mb-5 mt-1 text-[13px] text-muted-foreground">
        Copy a prompt and give it to your agent. <button type="button" onClick={onLibrary} className="text-foreground underline-offset-2 hover:underline">See all in Library</button>
      </p>
      <PlaybookGrid limit={3} />
    </div>
  );
}

type Tab = "workflows" | "library";

/** Workflows | Library (GET-1376): what runs, and the prompts to set more up. */
export function WorkflowsPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "library" ? "library" : "workflows";
  const setTab = (t: Tab) => setParams(p => { const n = new URLSearchParams(p); if (t === "library") n.set("tab", "library"); else n.delete("tab"); return n; }, { replace: true });
  return (
    <div className="flex min-h-full flex-col">
      <PageToolbar>
        <ViewTabs<Tab> aria-label="Plays" value={tab} onChange={setTab} options={[{ value: "workflows", label: "Plays" }, { value: "library", label: "Library" }]} />
      </PageToolbar>
      {tab === "library" ? <WorkflowLibrary /> : <WorkflowsList onLibrary={() => setTab("library")} />}
    </div>
  );
}

const nextRun = (w: WorkflowRow) => (w.enabled && w.next_run_at ? format(new Date(w.next_run_at), "d MMM, HH:mm") : null);

export function WorkflowsList({ onLibrary = () => {} }: { onLibrary?: () => void }) {
  const navigate = useNavigate();
  const { rows, error, busy, setEnabled } = useWorkflows();

  if (rows === null) return <div className="px-6 pt-6"><SkeletonRows rows={4} /></div>;
  if (!rows.length) return <>{error && <p className="px-6 pt-4 text-[12.5px] text-risk">{error}</p>}<Empty onLibrary={onLibrary} /></>;

  const columns: Column<WorkflowRow>[] = [
    { key: "name", header: "Play", icon: Workflow, cell: w => (
      <span className={cn("flex min-w-0 items-center gap-2", !w.enabled && "opacity-55")}>
        <span className="truncate text-foreground">{w.name}</span>
      </span>
    ) },
    { key: "trigger", header: "Trigger", icon: PlayCircle, width: "24%", cell: w => (
      <span className="block truncate text-ink-2">{triggerWords(w, triggerLabel)}</span>
    ) },
    { key: "next", header: "Next run", icon: CalendarClock, width: "128px", cell: w => (
      <span className="whitespace-nowrap text-xs text-muted-foreground">{nextRun(w) ?? (w.enabled ? "On trigger" : "Paused")}</span>
    ) },
    { key: "last", header: "Last run", icon: Clock, width: "140px", cell: w => {
      const last = w.recent_runs?.[0];
      if (!last) return <span className="text-xs text-muted-foreground">{w.last_run_at ? whenAgo(w.last_run_at) : "Never"}</span>;
      return (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-ink-2">
          <Dot tone={runTone(last.status)} />{RUN_WORD[last.status] ?? last.status} · {whenAgo(last.started_at)}
        </span>
      );
    } },
    { key: "health", header: "Health", icon: Activity, width: "26%", cell: w => {
      const h = healthOf(w.recent_runs);
      return (
        <span className="flex min-w-0 items-center gap-1.5 text-xs" title={h.reason ?? undefined}>
          <Dot tone={h.state} />
          <span className={cn("shrink-0", h.state === "failing" ? "text-risk" : "text-ink-2")}>{h.text}</span>
          {h.reason && <span className="truncate text-muted-foreground">{h.reason}</span>}
        </span>
      );
    } },
    { key: "on", header: <span className="sr-only">On</span>, align: "right", width: "56px", cell: w => (
      <span className="inline-flex" onClick={e => e.stopPropagation()}>
        {busy === w.id
          ? <span className="flex h-[18px] w-[30px] items-center justify-center"><Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /></span>
          : <Switch checked={w.enabled} disabled={w.can_edit === false} onCheckedChange={on => void setEnabled(w, on)} aria-label={`${w.name}: ${w.enabled ? "on" : "off"}`}
              className="h-[18px] w-[30px] border-0 data-[state=unchecked]:bg-border [&>span]:size-3.5 [&>span]:translate-x-0.5 [&>span]:shadow-[0_1px_2px_rgba(0,0,0,.2)] [&>span]:data-[state=checked]:translate-x-[14px]" />}
      </span>
    ) },
  ];

  return (
    <div className="text-[13px]">
      {error && <p className="px-6 pt-4 text-[12.5px] text-risk">{error}</p>}
      <DataTable<WorkflowRow>
        aria-label="Plays"
        grid
        columns={columns}
        rows={rows}
        rowKey={w => w.id}
        onRowClick={w => navigate(`/workflows/${w.id}`)}
        keyboard
        minWidth={880}
      />
    </div>
  );
}
