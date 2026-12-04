// Workflows built in the app (GET-1438): the workflows built here (the old agent-made ones are not
// listed), with All / Company / Personal tabs. "New workflow" opens a short dialog and then
// the workflow's page. Templates is the Library of prompts that was already here.
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlignLeft, Clock, Cpu, Database, History, MoreHorizontal, PlayCircle, Plus, Power, User, Workflow } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Chip } from "@/components/logdrawer/table";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { ViewTabs } from "@/components/ui/view-tabs";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { when as whenAgo } from "@/lib/format";
import { CopyPrompt, FIRST_PLAY_PROMPT } from "./ReadyPlays";
import { MODEL_LOGO, rowsForTab, triggerWords, type Tab, type TeamWorkflow } from "./teamWorkflows";
import { useTeamWorkflowList } from "./useTeamWorkflows";

export function ModelChip({ model }: { model: TeamWorkflow["model"] }) {
  // No AI step: nothing in it runs on a model (GET-1517).
  if (!model) return <span className="text-muted-foreground">No AI step</span>;
  const logo = model.logo ? MODEL_LOGO[model.logo] : undefined;
  const title = [model.label, model.effort ? `${model.effort} effort` : null, model.source_label ? `on ${model.source_label}` : null].filter(Boolean).join(", ");
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={title}>
      {logo && <img src={logo} alt="" className="size-4 flex-shrink-0 rounded-[4px] bg-white object-contain" />}
      <span className="truncate text-ink-2">{model.label}</span>
    </span>
  );
}

/** Narrower than this, the list scrolls sideways rather than squeezing a column to nothing. */
const PLAYS_TABLE_MIN = 1000;

export function TeamWorkflowsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = params.get("tab");
  const tab: Tab = view === "company" || view === "personal" ? view : "all";
  const setTab = (t: Tab) => setParams(p => { const n = new URLSearchParams(p); if (t === "all") n.delete("tab"); else n.set("tab", t); return n; }, { replace: true });
  const { data, error, reload, call } = useTeamWorkflowList();
  const [menuError, setMenuError] = useState<string | null>(null);
  const [reading, setReading] = useState<TeamWorkflow | null>(null);
  const [deleting, setDeleting] = useState<TeamWorkflow | null>(null);

  const act = async (w: TeamWorkflow, what: "duplicate" | "pause" | "resume" | "delete") => {
    setMenuError(null);
    const r = what === "duplicate" ? await call(`/${w.id}/duplicate`, { method: "POST", body: "{}" })
      : what === "delete" ? await call(`/${w.id}`, { method: "DELETE" })
      : await call(`/${w.id}`, { method: "PATCH", body: JSON.stringify({ live: what === "resume" }) });
    if (!r.ok) setMenuError(r.body.message ?? "Could not do that.");
    await reload();
  };

  // Only the Plays you or your agent made (GET-1481): the built-in ones run in the background, not listed here.
  const counts = data?.counts ?? { all: 0, company: 0, personal: 0 };
  const rows = data ? rowsForTab(data.workflows, tab) : null;
  const open = (w: TeamWorkflow) => navigate(`/workflows/${w.id}`);

  // Every column a share of the width but Description, which takes what is left (17% less the menu).
  // Name was the one column left without a width, and on a laptop screen it was squeezed to nothing.
  const columns: Column<TeamWorkflow>[] = [
    { key: "name", header: "Name", icon: Workflow, width: "18%", cell: w => (
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-foreground">{w.name}</span>
        {w.status === "draft" && <span className="flex-shrink-0 text-[11.5px] text-muted-foreground">Draft</span>}
      </span>
    ) },
    { key: "owner", header: "Owner", icon: User, width: "12%", cell: w => (
      <span className="flex min-w-0 items-center gap-2">
        {w.owner && <MemberAvatar id={w.owner.id} name={w.owner.name} size={18} />}
        <span className="truncate text-ink-2">{w.owner?.name ?? "Workspace"}</span>
      </span>
    ) },
    { key: "description", header: "Description", icon: AlignLeft, cell: w => w.description ? (
      <button type="button" onClick={e => { e.stopPropagation(); setReading(w); }} title={w.description}
        className="block w-full truncate text-left text-muted-foreground hover:text-foreground">{w.description}</button>
    ) : null },
    { key: "model", header: "Model", icon: Cpu, width: "13%", cell: w => <ModelChip model={w.model} /> },
    { key: "trigger", header: "Trigger", icon: PlayCircle, width: "13%", cell: w => <span className="block truncate text-ink-2" title={triggerWords(w.trigger)}>{triggerWords(w.trigger)}</span> },
    { key: "records", header: "Records", icon: Database, width: "7%", align: "right", cell: w => (
      <span className="tabular-nums text-ink-2" title={w.records_30d ? `${w.records_30d} records written in the last 30 days` : "This Play writes no records"}>
        {w.records_30d ? w.records_30d.toLocaleString() : <span className="text-muted-foreground/60">–</span>}
      </span>
    ) },
    { key: "status", header: "Status", icon: Power, width: "7%", cell: w => (
      <Chip tone={w.enabled ? "ok" : "muted"}>{w.enabled ? "Active" : "Paused"}</Chip>
    ) },
    { key: "runs", header: "Runs", icon: History, width: "6%", align: "right", cell: w => <span className="tabular-nums text-ink-2">{w.runs_30d}</span> },
    { key: "last", header: "Last run", icon: Clock, width: "7%", cell: w => <span className="whitespace-nowrap text-xs text-muted-foreground">{w.last_run_at ? whenAgo(w.last_run_at) : "Never"}</span> },
    { key: "menu", header: <span className="sr-only">Actions</span>, width: "44px", align: "right", cell: w => (
      <span onClick={e => e.stopPropagation()} className="inline-flex">
        {(w.runtime === "team" || w.can_delete) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`${w.name}: more`} className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {w.runtime === "team" && <DropdownMenuItem onSelect={() => void act(w, "duplicate")}>Duplicate</DropdownMenuItem>}
              {w.runtime === "team" && w.can_edit && <DropdownMenuItem onSelect={() => void act(w, w.enabled ? "pause" : "resume")}>{w.enabled ? "Pause" : "Make live"}</DropdownMenuItem>}
              {w.runtime === "team" && (w.can_delete ?? w.can_edit) && <DropdownMenuSeparator />}
              {(w.can_delete ?? w.can_edit) && <DropdownMenuItem className="text-risk focus:text-risk" onSelect={() => setDeleting(w)}>Delete</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    ) },
  ];

  return (
    <div className="flex min-h-full flex-col">
      <PageToolbar>
        <ViewTabs<Tab> aria-label="Plays" value={tab} onChange={setTab} options={[
          { value: "all", label: "All", count: counts.all },
          { value: "company", label: "Company", count: counts.company },
          { value: "personal", label: "Personal", count: counts.personal },
        ]} />
        <span className="flex-1" />
      </PageToolbar>
      {data?.usage.cap_reached && <p className="border-b border-hairline px-6 py-2 text-[12.5px] text-risk">This workspace reached its monthly play limit. Runs start again next month.</p>}
      {(error || menuError) && <p className="px-6 pt-3 text-[12.5px] text-risk">{error ?? menuError}</p>}
      {rows === null ? <div className="px-6 pt-6"><SkeletonRows rows={4} /></div> : !rows.length ? (
        // Plays are set up by the person's agent (GET-1475): no New play here, a prompt to hand it.
        <div className="flex max-w-[560px] flex-col items-start px-6 pt-10">
          <p className="text-[14px] text-foreground">No plays yet</p>
          <p className="mb-3 mt-1 text-[13px] text-muted-foreground">Ask your agent to set one up. For example:</p>
          <CopyPrompt text={FIRST_PLAY_PROMPT} />
        </div>
      ) : (
        <div className="text-[13px]">
          <DataTable<TeamWorkflow> aria-label="Plays" grid columns={columns} rows={rows} rowKey={w => w.id} onRowClick={open} keyboard minWidth={PLAYS_TABLE_MIN} resizable={false} fit />
        </div>
      )}
      {/* Delete asks first (GET-1562): it can't be undone, and the rows it saved stay. */}
      <Dialog open={!!deleting} onOpenChange={o => { if (!o) setDeleting(null); }}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader><DialogTitle>Delete {deleting?.name}?</DialogTitle></DialogHeader>
          <p className="text-[13px] leading-relaxed text-ink-2">It stops running and can't be brought back. The rows it saved stay in their table.</p>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={() => { const w = deleting; setDeleting(null); if (w) void act(w, "delete"); }}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!reading} onOpenChange={o => { if (!o) setReading(null); }}>
        <DialogContent className="max-w-[480px]">
          <DialogHeader><DialogTitle>{reading?.name}</DialogTitle></DialogHeader>
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">{reading?.description}</p>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setReading(null)}>Close</Button>
            <Button size="sm" onClick={() => { const w = reading; setReading(null); if (w) open(w); }}>Open play</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
