// One workflow, read-only (GET-1371; diagram, Output and Runs redone in GET-1379). /workflows/:id.
//
// Workflows are created and changed by the user's own agent over MCP (rev_plays get/update); the
// app only shows them. This page replaced the canvas editor (pages/AutomationEditor.tsx, kept in
// the tree, no longer routed). Deepline's play page is the reference: the header carries the name,
// the version, a Diagram | Code switch, Pause/Resume and Run now; the left shows the flow (trigger,
// then a card per step, with the latest run's result on each connector) or the definition as code;
// the right shows what the latest run produced, and the run history under it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { format } from "date-fns";
import {
  ArrowUpRight, Briefcase, Building2, CalendarClock, Check, Clock, Copy, Database, FileText, Filter, GitBranch, Hourglass, LayoutDashboard,
  AtSign, CircleDot, Coins, Linkedin, Mail, Search, User, Users,
  Loader2, Play, Sparkles, Table2, UserCheck, Webhook, Zap, type LucideIcon,
} from "lucide-react";
import { useTopBarActionsSlot, useTopBarCrumbs, useTopBarSlot } from "@/components/shell/topBar";
import { useApiTopBar, useInApiShell } from "@/components/shell/ApiTopBar";
import { AutomationRunDetail, OutputView, type RunOutput } from "@/components/AutomationRunDetail";
import { WorkflowRunTable } from "@/components/WorkflowRunTable";
import { PlayOutputTable } from "@/components/plays/PlayOutputTable";
import { SegmentedControl } from "@/components/ui/view-tabs";
import { PlayFlow, type FlowCard, type FlowEdge } from "@/components/plays/PlayFlow";
import { Prose } from "@/components/AgentMarkdown";
import { Dot } from "@/components/WorkflowsList";
import { useWorkflows, type WorkflowRow } from "@/hooks/useWorkflows";
import { useFields } from "@/hooks/useFields";
import { automationsFetch, type Run } from "@/lib/automations";
import { runCostText, runOutputText } from "@/lib/runCost";
import { when as whenAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { HeaderLabel, TYPE_ICON } from "@/components/table/fieldIcons";
import { Chip, Grid, td } from "@/components/logdrawer/table";
import { EntityAvatar } from "@/components/EntityAvatar";
import type { FieldType } from "@/lib/fieldsModel";
import { useDoc } from "@/components/docs/api";
import {
  RUN_WORD, runTone, cleanError, codeTokens, duration, diagramEdges, diagramNodes, stepsOf, workflowCode, LOGOS, outputGroups, runTable, crmLogoOf, crmNameOf,
  runWord, waitsForRunner, WAITING_FOR_RUNNER, RUNNER_INSTALL, reportTable, isDataOnly, outputRecords, deliversDraft, linkedInHandle,
  type ReportTable, type OutputRecord, type DiagramNode, type LoggedStep, type OutputItem, type Token, type WfStep,
} from "@/lib/workflowView";

type RunDetail = {
  id: string; status: string; error: string | null; started_at: string;
  steps: (LoggedStep & { output?: RunOutput | null })[];
};
type View = "diagram" | "code";

// ── Diagram ────────────────────────────────────────────────────────────────
// Deepline's play canvas (GET-1375, redone in GET-1379): a dotted canvas and a column of white cards,
// each a little deck (one or two thin edges below it), a square logo tile, the title in medium weight.
// Between two cards a thin coloured line with an arrowhead: green once done, blue while it runs, grey
// before the run. What the step did sits to the right of the line, by the arrow ("✓ 14 deals"). The
// card the run is on now has a coloured ring and a light tint.

const GLYPH: Record<DiagramNode["glyph"], LucideIcon> = {
  clock: CalendarClock, play: Play, bolt: Zap, table: Table2, page: FileText, filter: Filter, wait: Hourglass, check: UserCheck,
  branch: GitBranch, webhook: Webhook, ai: Sparkles, record: Database, dashboard: LayoutDashboard,
  search: Search, people: Users, mail: AtSign,
};

/** The square tile on a card's left: the tool's logo on white, or the step's own glyph. */
function LogoTile({ logo, glyph, size = "md" }: { logo: string | null; glyph: DiagramNode["glyph"]; size?: "sm" | "md" }) {
  const Icon = GLYPH[glyph] ?? Sparkles;
  return (
    <span className={cn("flex flex-shrink-0 items-center justify-center border border-black/[0.08] bg-white dark:border-white/10",
      size === "md" ? "size-10 rounded-[10px]" : "size-7 rounded-[7px]",
      !logo && "dark:bg-muted")}>
      {logo
        ? <img src={logo} alt="" className={size === "md" ? "size-5 object-contain" : "size-4 object-contain"} />
        : <Icon className={cn(size === "md" ? "size-[18px]" : "size-[14px]", "text-foreground/70")} strokeWidth={1.75} />}
    </span>
  );
}

/** The step the run is on now: the first without a finished line in the log, while it runs. */
function currentStep(steps: WfStep[], detail: RunDetail | null): number {
  if (!detail || (detail.status !== "running" && detail.status !== "waiting")) return -1;
  const resultOf = (i: number) => detail.steps.find(s => s.step === i + 1) ?? null;
  return steps.findIndex((_, j) => { const r = resultOf(j); return !r || r.status === "waiting" || r.status === "running"; });
}

function Diagram({ w, steps, detail, tableLabel, onOpenTable }: { w: WorkflowRow; steps: WfStep[]; detail: RunDetail | null; tableLabel: (t: string) => string; onOpenTable: (t: string) => void }) {
  const nodes = useMemo(() => diagramNodes({ ...w, steps }, { tableLabel }), [w, steps, tableLabel]);
  const current = currentStep(steps, detail);
  const edges = diagramEdges(nodes, steps, detail?.steps ?? null, { current, started: !!detail });
  // One look for every Play (GET-1474): the steps left to right, the same cards as the ready-made Plays.
  const cards: FlowCard[] = nodes.map((n) => ({
    key: n.key, title: n.title, sub: n.sub ?? null, logo: n.logo, icon: GLYPH[n.glyph] ?? Sparkles,
    active: n.step != null && (n.step === current || n.feed === current),
    onOpen: n.table ? () => onOpenTable(n.table!) : undefined,
  }));
  const flowEdges: FlowEdge[] = nodes.slice(0, -1).map((_, i) => ({
    tone: edges[i]?.tone ?? "idle",
    label: edges[i]?.label ? { text: edges[i]!.label!.text, tone: edges[i]!.label!.tone as "ok" | "failed" | "waiting" | "idle", spin: edges[i]!.label!.spin } : null,
  }));
  return (
    <div className="h-full overflow-auto bg-muted/30 bg-[radial-gradient(hsl(var(--foreground)/0.11)_1px,transparent_1px)] [background-size:16px_16px]">
      {steps.length ? <PlayFlow cards={cards} edges={flowEdges} /> : <p className="mt-10 text-center text-[12.5px] text-muted-foreground">No steps yet.</p>}
    </div>
  );
}

// ── Code ───────────────────────────────────────────────────────────────────

const TOKEN_CLASS: Record<Token["kind"], string> = {
  kw: "text-[#8a5cf5] dark:text-[#b69cff]",
  str: "text-[#2f7d4f] dark:text-[#7fcf9d]",
  key: "text-foreground",
  fn: "text-[#2c6bd1] dark:text-[#8bb6ff]",
  num: "text-[#b5651d] dark:text-[#f0a868]",
  comment: "text-muted-foreground/70 italic",
  plain: "text-foreground/70",
};

function Code({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => codeTokens(code), [code]);
  const copy = () => void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {});
  return (
    <div className="flex flex-col px-8 pb-8 pt-4">
      <button type="button" onClick={copy}
        className="mb-2 inline-flex h-7 items-center gap-1.5 self-end rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? "Copied" : "Copy"}
      </button>
      <pre className="overflow-x-auto whitespace-pre font-mono text-[12.5px] leading-[1.7] [&_span]:font-mono" aria-label="Play code">
        {tokens.map((t, i) => <span key={i} className={TOKEN_CLASS[t.kind]}>{t.text}</span>)}
      </pre>
    </div>
  );
}

// ── Output ─────────────────────────────────────────────────────────────────
// What the chosen run made (GET-1379): every table, page and dashboard, grouped by type, newest first,
// each linking to the item itself. A table shows only the rows that run saved (GET-1538, see
// components/plays/PlayOutputTable): a checkbox per row, resizable columns, the name pinned left.

/**
 * The workspace's own tables, to name a table key and link it. A run can make a table after this
 * page read the list (GET-1538): a name the list lacks reads the list again, once per name, so the
 * new table shows without a refresh. `pending()` while that read is out.
 */
function useTables() {
  const fields = useFields();
  const list = fields.data?.object_list;
  const missing = useRef(new Set<string>());
  const asked = useRef(new Set<string>());
  const tableOf = (want: string) => {
    const w = want.trim().toLowerCase();
    const hit = (list ?? []).find(o => !o.standard && [o.key, o.label, o.plural].some(x => x.toLowerCase() === w)) ?? null;
    if (!hit && w && list && !asked.current.has(w)) missing.current.add(w);
    return hit;
  };
  const { isFetching, refetch } = fields;
  useEffect(() => {
    if (!missing.current.size || isFetching) return;
    for (const w of missing.current) asked.current.add(w);
    missing.current.clear();
    void refetch();
  });
  // Asked after the lookups of this render, so a name just found missing counts as pending.
  const pending = () => fields.isLoading || isFetching || missing.current.size > 0;
  return { tableOf, pending };
}

/** One output as a row to open: its tile, its name, what it is, and the way to it. */
function OutputLink({ item, glyph, kind }: { item: OutputItem; glyph: DiagramNode["glyph"]; kind: string }) {
  const navigate = useNavigate();
  const inner = (
    <>
      <LogoTile logo={null} glyph={glyph} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-foreground">{item.title}</span>
        <span className="block text-[11.5px] text-muted-foreground">{kind}</span>
      </span>
      {item.href && <ArrowUpRight className="size-3.5 flex-shrink-0 text-muted-foreground" />}
    </>
  );
  const cls = "flex items-center gap-3 rounded-[10px] border border-border bg-card px-3 py-2.5 transition-colors";
  return item.href
    ? <a href={item.href} onClick={e => { e.preventDefault(); navigate(item.href!); }} className={cn(cls, "hover:border-foreground/20")}>{inner}</a>
    : <div className={cls}>{inner}</div>;
}

/** The people a run touched, in the table the Inbox and Companies use (GET-1511): the same Grid,
 *  the same 42px rows, the same avatars. A click goes to the person, where the draft is waiting. */
function RecordRows({ records, draft }: { records: OutputRecord[]; draft: boolean }) {
  const navigate = useNavigate();
  const href = (r: OutputRecord) => (r.person ? `/contacts/${r.person.id}` : r.company ? `/companies/${r.company.id}` : null);
  const stopRow = (e: React.MouseEvent) => e.stopPropagation();
  return (
    <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
      <Grid
        cols={[
          { label: "Company", icon: Building2, w: 220 },
          { label: "Person", icon: User, w: 200 },
          { label: "Role", icon: Briefcase, w: 180 },
          { label: "LinkedIn", icon: Linkedin, w: 200 },
          { label: "Email", icon: Mail },
          ...(draft ? [{ label: "", w: 130 }] : []),
        ]}
        minWidth={900} resizeKey="play-records" loading={false} empty="Nobody on this run.">
        {records.map((r) => {
          const to = href(r);
          return (
            <tr key={r.id} onClick={() => to && navigate(to)} className={cn("hover:bg-hover", to && "cursor-pointer")}>
              <td className={td}>
                {r.company?.name ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <EntityAvatar kind="company" name={r.company.name} domain={r.company.domain}
                      className="h-5 w-5 flex-shrink-0 rounded-[5px] border border-border/60 bg-white" textClassName="text-[9px]" />
                    <span className="truncate">{r.company.name}</span>
                  </span>
                ) : <span className="text-muted-foreground/60">–</span>}
              </td>
              <td className={td}>
                {r.person?.name ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <EntityAvatar kind="person" name={r.person.name} email={r.person.email}
                      className="h-5 w-5 flex-shrink-0 rounded-full" textClassName="text-[9px]" />
                    <span className="truncate text-foreground">{r.person.name}</span>
                  </span>
                ) : <span className="text-muted-foreground/60">–</span>}
              </td>
              <td className={td} title={r.person?.title ?? undefined}>{r.person?.title || <span className="text-muted-foreground/60">–</span>}</td>
              <td className={td} onClick={stopRow}>
                {(() => {
                  const url = r.person?.linkedin ?? r.company?.linkedin ?? null;
                  const handle = linkedInHandle(url);
                  return handle && url
                    ? <a href={url} target="_blank" rel="noreferrer" className="truncate hover:underline">{handle}</a>
                    : <span className="text-muted-foreground/60">–</span>;
                })()}
              </td>
              <td className={td} title={r.person?.email ?? undefined}>{r.person?.email || <span className="text-muted-foreground/60">–</span>}</td>
              {draft && <td className={cn(td, "text-right")}><Chip tone="warn">Draft ready</Chip></td>}
            </tr>
          );
        })}
      </Grid>
    </div>
  );
}

/** A report as the same table as every other output (GET-1477): its one-line summary above, rows below. */
function ReportRows({ t }: { t: ReportTable }) {
  return (
    <div className="flex flex-col gap-2">
      {t.summary && <p className="text-[13px] leading-relaxed text-foreground/85">{t.summary.split("\n")[0].replace(/[*_`]/g, "")}</p>}
      <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
        <table className="min-w-full text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-muted-foreground">
              <th className="w-10 px-3 py-2 text-right font-normal tabular-nums" aria-label="Row" />
              {t.columns.map((c, i) => (
                <th key={i} className="whitespace-nowrap px-3 py-2 font-normal">
                  <HeaderLabel icon={i === 0 && t.accountHref !== undefined ? Building2 : TYPE_ICON[(t.kinds?.[i] ?? "text") as FieldType]}>{c}</HeaderLabel>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{t.rows.map((r, i) => (
            <tr key={i} className="border-t border-border/60 align-top first:border-t-0">
              <td className="w-10 px-3 py-2 text-right tabular-nums text-muted-foreground">{i + 1}</td>
              {t.columns.map((_, j) => (
                <td key={j} title={r[j] || undefined} className={cn("max-w-[360px] px-3 py-2", j === 0 ? "whitespace-nowrap font-medium text-foreground" : "text-ink-2")}>
                  {j === 0 && t.accountHref
                    ? <Link to={t.accountHref} className="line-clamp-2 hover:underline">{r[j] ?? ""}</Link>
                    : <span className="line-clamp-2">{r[j] ?? ""}</span>}
                </td>
              ))}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {t.after && <div className="text-[12.5px] text-muted-foreground"><Prose text={t.after} doc /></div>}
    </div>
  );
}

/** A report a run wrote, shown right here (GET-1474), as a table (GET-1477); never a trip to Artifacts. */
function PageOutputLink({ item, draft }: { item: OutputItem; draft: boolean }) {
  const { data, isLoading } = useDoc(item.docId ?? null);
  const doc = data?.document ?? null;
  const subject = data?.subject ?? null;
  if (isLoading) return <p className="text-[12.5px] text-muted-foreground">Loading…</p>;
  if (!doc) return <OutputLink item={item} glyph="page" kind="Page" />;
  // A Play that ends in a draft shows WHO it is about, not the page it wrote (GET-1511). The page
  // is how the Gmail step gets its subject and body, so it stays on file; it is simply not the
  // output. The draft itself is waiting on the person.
  if (draft) {
    const records = outputRecords(subject, data?.mentions ?? []);
    if (records.length) return <RecordRows records={records} draft />;
  }
  // A report about one account leads with it (GET-1510); the fields the model answered with follow.
  const table = reportTable(doc.body_md, {
    account: subject ? { name: subject.name, href: subject.type === "person" ? `/contacts/${subject.id}` : subject.type === "company" ? `/companies/${subject.id}` : null } : null,
  });
  // Raw JSON that is not rows is never shown (GET-1474).
  if (!table && isDataOnly(doc.body_md)) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2.5">
        <LogoTile logo={null} glyph="page" size="sm" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {doc.title || item.title}
          {table && <span className="font-normal text-muted-foreground"> · {table.rows.length} {table.rows.length === 1 ? "row" : "rows"}</span>}
        </span>
        {item.href && <a href={item.href} className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground">Open<ArrowUpRight className="h-3 w-3" /></a>}
      </div>
      {table ? <ReportRows t={table} /> : (
        <article className="rounded-[10px] border border-border bg-card px-5 py-4"><Prose text={doc.body_md} doc /></article>
      )}
    </div>
  );
}

function Group({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11.5px] text-muted-foreground">{label}{count > 1 && <span className="ml-1 tabular-nums text-muted-foreground/70">{count}</span>}</p>
      {children}
    </div>
  );
}

function Output({ w, run, detail, steps }: { w: WorkflowRow; run: Run | null; detail: RunDetail | null; steps: WfStep[] }) {
  const { tableOf, pending } = useTables();
  if (!run) return <p className="text-[12.5px] text-muted-foreground">Nothing yet. The first run's output shows here.</p>;
  // The run as a table first (GET-1381): the deals it found, filling in as the steps finish.
  const live = runTable(steps, detail?.steps, { current: currentStep(steps, detail), tableLabel: t => tableOf(t)?.plural ?? t });
  const liveTable = live ? <WorkflowRunTable table={live} crmLogo={crmLogoOf(w)} crmName={crmNameOf(w)} /> : null;
  if (waitsForRunner(run)) return <div className="flex flex-col gap-5">{liveTable}<WaitingForRunner /></div>;
  const groups = outputGroups(detail?.steps, run, t => { const o = tableOf(t); return o ? `/objects/${o.key}` : null; });
  // Does this Play end in a draft? Then its page is plumbing, not output (GET-1511).
  const draft = deliversDraft(steps);
  // The table the run table already is is not shown twice.
  const sameTable = (t: { table?: string; title: string }) => !!live?.table && [t.table, t.title].some(x => x && x.toLowerCase() === live.table!.toLowerCase());
  const listed = (groups.tables.length ? groups.tables
    // Before the run logged its tables: the tables the workflow saves to.
    : !detail ? steps.filter(s => s.type === "save_rows" && s.config?.table).map((s, i) => ({ key: `w-${i}`, step: i, title: String(s.config!.table), table: String(s.config!.table), recordIds: [] as string[] }))
    : []).filter(t => !sameTable(t));
  // Only the tables that exist show (GET-1538): one the list has not caught up with yet is read for
  // (useTables), and shows the moment it is found, never as an empty space or a bare count.
  const tables = listed.flatMap(t => { const obj = tableOf(t.table ?? t.title); return obj ? [{ ...t, obj }] : []; });
  const finding = tables.length < listed.length && pending();
  const any = !!live || finding || tables.length + groups.pages.length + groups.dashboards.length > 0;
  const outputs = (detail?.steps ?? []).map(s => s.output).filter((o): o is RunOutput => !!o);
  const preview = !any ? outputs[outputs.length - 1] ?? null : null;
  const text = !any && !preview ? (run.status === "error" ? cleanError(run.error) : detail?.steps.filter(s => s.detail).map(s => s.detail).pop() ?? null) : null;
  const readsCrm = steps.some(s => s.type === "memory" || s.type === "hubspot");
  const crmLogo = readsCrm ? crmLogoOf(w) : null;
  // What an AI step wrote carries Root's mark, never a model vendor's (GET-1381).
  const aiLogo = steps.some(s => s.type === "agent") ? LOGOS.root : null;
  return (
    <div className="flex flex-col gap-5">
      {liveTable}
      {/* Only the table (GET-1538). With more than one, each carries its name, small, above it. */}
      {tables.map(t => (
        <div key={t.key} className="flex flex-col gap-1.5">
          {tables.length > 1 && <p className="truncate text-[11.5px] text-muted-foreground">{t.obj.plural}</p>}
          <PlayOutputTable objectKey={t.obj.key} label={t.obj.plural} fields={t.obj.fields} recordIds={t.recordIds ?? []} crmLogo={crmLogo} aiLogo={aiLogo} playId={w.id} runId={run?.id ?? null} />
        </div>
      ))}
      {finding && !tables.length && <p className="text-[12px] text-muted-foreground">Loading…</p>}
      {!!groups.pages.length && (draft
        // A draft Play has no report to show: the rows ARE the output (GET-1511), so no heading
        // over them either.
        ? <>{groups.pages.map(p => p.docId ? <PageOutputLink key={p.key} item={p} draft /> : <OutputLink key={p.key} item={p} glyph="page" kind="Page" />)}</>
        : (
          <Group label={groups.pages.length === 1 ? "Report" : "Reports"} count={groups.pages.length}>
            {groups.pages.map(p => p.docId ? <PageOutputLink key={p.key} item={p} draft={false} /> : <OutputLink key={p.key} item={p} glyph="page" kind="Page" />)}
          </Group>
        ))}
      {!!groups.dashboards.length && (
        <Group label={groups.dashboards.length === 1 ? "Dashboard" : "Dashboards"} count={groups.dashboards.length}>
          {groups.dashboards.map(d => <OutputLink key={d.key} item={d} glyph="dashboard" kind="Dashboard" />)}
        </Group>
      )}
      {preview && (() => { const t = preview.kind === "brief" ? reportTable(preview.text) : null; return t ? <ReportRows t={t} /> : <OutputView output={preview} />; })()}
      {text && <p className={cn("whitespace-pre-line text-[12.5px] leading-relaxed", run.status === "error" ? "text-risk" : "text-foreground/80")}>{text}</p>}
      {!any && !preview && !text && <p className="text-[12.5px] text-muted-foreground">This run made nothing to show.</p>}
    </div>
  );
}

/** An AI step waits on the owner's Claude or Codex (GET-1374): what to run to start it. */
function WaitingForRunner() {
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(RUNNER_INSTALL).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {}); };
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-[13px] text-foreground"><Hourglass className="h-[15px] w-[15px] text-warning" strokeWidth={1.75} />{WAITING_FOR_RUNNER}</p>
      <p className="text-[12.5px] text-muted-foreground">Start it on your computer. The run carries on when it answers, and stops after 24 hours without one.</p>
      <button type="button" onClick={copy}
        className="flex w-fit items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-[12px] text-foreground hover:bg-accent/60">
        {RUNNER_INSTALL}{copied ? <Check className="h-3 w-3 text-positive" /> : <Copy className="h-3 w-3 text-muted-foreground" />}
      </button>
    </div>
  );
}

/**
 * The runs, newest first, as a table with column headers like every other list in the app
 * (GET-1496). A click shows that run's output; Details opens its step log.
 */
function History({ runs, selected, onSelect, onDetails }: { runs: Run[] | null; selected: string | null; onSelect: (id: string) => void; onDetails: (id: string) => void }) {
  if (runs === null) return <p className="text-[12.5px] text-muted-foreground">Loading…</p>;
  if (!runs.length) return <p className="text-[12.5px] text-muted-foreground">Not run yet.</p>;
  return (
    <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
      <table className="min-w-full text-left text-[12.5px]">
        <thead>
          <tr className="border-b border-border bg-muted/40 text-muted-foreground">
            <th scope="col" className="whitespace-nowrap px-3 py-2 font-normal"><HeaderLabel icon={CircleDot}>Status</HeaderLabel></th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 font-normal"><HeaderLabel icon={CalendarClock}>Started</HeaderLabel></th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 font-normal"><HeaderLabel icon={Hourglass}>Duration</HeaderLabel></th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 font-normal"><HeaderLabel icon={FileText}>Output</HeaderLabel></th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 font-normal"><HeaderLabel icon={Coins}>Cost</HeaderLabel></th>
            <th scope="col" className="w-0 px-3 py-2"><span className="sr-only">Step log</span></th>
          </tr>
        </thead>
        <tbody>
          {runs.slice(0, 30).map(r => {
            const on = r.id === selected;
            return (
              <tr
                key={r.id}
                onClick={() => onSelect(r.id)}
                aria-selected={on}
                className={cn("group cursor-pointer border-t border-border/60 transition-colors first:border-t-0", on ? "bg-accent" : "hover:bg-accent/60")}
              >
                <td className="whitespace-nowrap px-3 py-2">
                  <span className="flex items-center gap-2">
                    <Dot tone={runTone(r.status)} />
                    <span title={runWord(r)} className={cn("font-medium", r.status === "error" ? "text-risk" : "text-foreground")}>{RUN_WORD[r.status] ?? r.status}</span>
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-ink-2">{format(new Date(r.started_at), "d MMM, HH:mm")}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-2">{duration(r.started_at, r.finished_at)}</td>
                <td className="max-w-[260px] truncate px-3 py-2 text-ink-2" title={runOutputText(r) ?? r.error ?? undefined}>
                  {r.error ? <span className="text-risk">{cleanError(r.error)}</span> : runOutputText(r) || <span className="text-muted-foreground/60">–</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-2">
                  {runCostText(r) ?? <span className="text-muted-foreground/60">–</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={e => { e.stopPropagation(); onDetails(r.id); }}
                    className={cn("h-6 rounded px-1.5 text-[11.5px] text-muted-foreground hover:text-foreground", on ? "visible" : "invisible group-hover:visible")}
                  >
                    Details
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── Resizing ───────────────────────────────────────────────────────────────
// The diagram | panel split and the Output | Runs split are dragged (GET-1379), and remembered.

function useStoredSize(key: string, fallback: number) {
  const [size, setSize] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : fallback; } catch { return fallback; }
  });
  const save = useCallback((v: number) => { try { localStorage.setItem(key, String(Math.round(v))); } catch { /* not remembered */ } }, [key]);
  return [size, setSize, save] as const;
}

/** A thin handle to drag. `onMove` gets the distance from where the drag started; `onEnd` saves. */
function Splitter({ axis, label, onStart, onMove, onEnd }: { axis: "x" | "y"; label: string; onStart: () => void; onMove: (d: number) => void; onEnd: () => void }) {
  const from = useRef<number | null>(null);
  return (
    <div role="separator" aria-orientation={axis === "x" ? "vertical" : "horizontal"} aria-label={label}
      onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); from.current = axis === "x" ? e.clientX : e.clientY; onStart(); }}
      onPointerMove={e => { if (from.current != null) onMove((axis === "x" ? e.clientX : e.clientY) - from.current); }}
      onPointerUp={() => { if (from.current != null) { from.current = null; onEnd(); } }}
      className={cn("group relative z-[2] flex-shrink-0 touch-none select-none",
        axis === "x" ? "-mx-[3px] w-[7px] cursor-col-resize" : "-my-[3px] h-[7px] cursor-row-resize")}>
      <span className={cn("absolute bg-hairline transition-colors group-hover:bg-sky-500/60 group-active:bg-sky-500",
        axis === "x" ? "inset-y-0 left-[3px] w-px" : "inset-x-0 top-[3px] h-px")} />
    </div>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// ── Page ───────────────────────────────────────────────────────────────────

const QUIET_BTN = "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[12.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

export default function WorkflowPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view: View = params.get("view") === "code" ? "code" : "diagram";
  const setView = (v: View) => setParams(p => { const n = new URLSearchParams(p); if (v === "code") n.set("view", "code"); else n.delete("view"); return n; }, { replace: true });
  const { rows, busy, setEnabled, error: listError, token, workspaceId } = useWorkflows();
  const w = rows?.find(r => r.id === id) ?? null;
  const fields = useFields();
  // A save_rows step names its table by key; the diagram says the table's own name.
  const steps = useMemo(() => (w ? stepsOf(w) : []).map(s => {
    if (s.type !== "save_rows") return s;
    const want = String(s.config?.table ?? "").toLowerCase();
    const obj = (fields.data?.object_list ?? []).find(o => [o.key, o.label, o.plural].some(x => x.toLowerCase() === want));
    return obj ? { ...s, config: { ...s.config, table_label: obj.plural } } : s;
  }), [w, fields.data]);
  const code = useMemo(() => (w ? workflowCode(w) : ""), [w]);
  // A table named in a step, by its own name in the diagram, and opened from its card.
  const tableLabel = useCallback((t: string) => {
    const want = t.toLowerCase();
    return (fields.data?.object_list ?? []).find(o => [o.key, o.label, o.plural].some(x => x.toLowerCase() === want))?.plural ?? t;
  }, [fields.data]);
  const openTable = (t: string) => {
    const want = t.toLowerCase();
    const obj = (fields.data?.object_list ?? []).find(o => [o.key, o.label, o.plural].some(x => x.toLowerCase() === want));
    if (obj) navigate(`/objects/${obj.key}`);
  };

  const [runs, setRuns] = useState<Run[] | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  // The runs, newest first; while the newest is still going, read again every few seconds.
  useEffect(() => {
    if (!token || !workspaceId || !id) return;
    let alive = true;
    (async () => {
      const res = await automationsFetch(`/runs?${new URLSearchParams({ workspaceId, routines: id })}`, token).catch(() => null);
      const body = res && res.ok ? await res.json().catch(() => ({})) : {};
      if (alive) setRuns(Array.isArray(body.runs) ? body.runs : []);
    })();
    return () => { alive = false; };
  }, [token, workspaceId, id, tick]);
  const latest = runs?.[0] ?? null;
  // The run the Output shows: the one picked in Runs, else the latest (GET-1379).
  const [picked, setPicked] = useState<string | null>(null);
  const shown = (picked && runs?.find(r => r.id === picked)) || latest;
  useEffect(() => {
    if (!shown || !token || !workspaceId) { setDetail(null); return; }
    let alive = true;
    setDetail(d => (d?.id === shown.id ? d : null));
    automationsFetch(`/runs/${shown.id}?workspaceId=${workspaceId}`, token).then(r => (r.ok ? r.json() : null)).then(b => { if (alive) setDetail(b?.steps ? { ...b, id: b.id ?? shown.id } : null); }).catch(() => {});
    return () => { alive = false; };
    // While it runs, read it again on every tick (GET-1381): the run table fills in as the steps land.
  }, [shown?.id, shown?.status, token, workspaceId, shown?.status === "running" || shown?.status === "waiting" ? tick : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // The split between the diagram and the panel, and between Output and Runs, dragged and remembered.
  // One Play page (GET-1474): the steps on top, what it produced under them, a line between to drag.
  const rowRef = useRef<HTMLDivElement>(null);
  const [topH, setTopH, saveTopH] = useStoredSize("play.steps.height", 260);
  const dragBase = useRef(0);
  const maxTop = () => Math.max(180, (rowRef.current?.clientHeight ?? 800) - 160);
  const [tab, setTab] = useState<"output" | "runs">("output");
  useEffect(() => {
    // Running: every few seconds. Waiting on the owner's Claude or Codex (GET-1374): every 15s.
    if (latest?.status !== "running" && !waitsForRunner(latest)) return;
    const t = setTimeout(() => setTick(n => n + 1), latest?.status === "running" ? 2500 : 15_000);
    return () => clearTimeout(t);
  }, [latest?.status, latest?.waiting_for, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const runNow = async () => {
    if (!w) return;
    setStarting(true); setRunError(null); setPicked(null);
    try {
      const res = await automationsFetch(`/${w.id}/test-run?workspaceId=${workspaceId}`, token, { method: "POST", body: "{}" });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || out.ok === false) setRunError(out.message ?? "Could not start a run.");
      setTick(n => n + 1);
    } finally { setStarting(false); }
  };

  useTopBarCrumbs(w ? [{ label: "Plays", href: "/workflows" }, { label: w.name }] : null);
  // The API plan's bar says the Play's name too (GET-1481), so the page never repeats "Plays / name".
  useApiTopBar({ title: w?.name ?? null });
  const slot = useTopBarSlot();
  const actionsSlot = useTopBarActionsSlot();
  const inApiShell = useInApiShell();

  if (rows === null) return <div className="py-16 text-center text-[13px] text-muted-foreground">Loading…</div>;
  if (!w) return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
      {listError ?? "This play is gone."}
      <button onClick={() => navigate("/workflows")} className="text-foreground underline-offset-2 hover:underline">Back to Plays</button>
    </div>
  );

  const canEdit = w.can_edit !== false;
  const chip = <span className="flex-shrink-0 rounded-[6px] border border-border/70 px-1.5 py-[1px] text-[11.5px] tabular-nums text-muted-foreground">v{w.version ?? 1}</span>;
  const actions = (
    <span className="flex items-center gap-1.5">
      <SegmentedControl<View> aria-label="View" value={view} onChange={setView} options={[{ value: "diagram", label: "Diagram" }, { value: "code", label: "Code" }]} />
      {canEdit && (
        <button type="button" className={QUIET_BTN} disabled={busy === w.id} onClick={() => void setEnabled(w, !w.enabled)}>
          {busy === w.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{w.enabled ? "Pause" : "Resume"}
        </button>
      )}
      {canEdit && (
        <button type="button" onClick={() => void runNow()} disabled={starting || latest?.status === "running"}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-foreground px-3 text-[12.5px] text-background transition-opacity hover:opacity-90 disabled:opacity-50">
          {starting || latest?.status === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3 w-3 fill-current" />}Run now
        </button>
      )}
    </span>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {slot ? createPortal(<span className="ml-1 flex items-center gap-2">{chip}{!w.enabled && <span className="text-[12px] text-muted-foreground">Paused</span>}</span>, slot) : null}
      {actionsSlot ? createPortal(actions, actionsSlot) : (
        // Outside the app's top bar (the API plan's own bar): the same header, on the page.
        <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-hairline px-4 text-[13px]">
          {inApiShell ? chip : <>
            <Link to="/workflows" className="text-muted-foreground/70 hover:text-foreground">Plays</Link>
            <span className="text-muted-foreground/30">/</span>
            <span className="truncate text-foreground">{w.name}</span>{chip}
          </>}
          <span className="flex-1" />{actions}
        </div>
      )}
      {(runError || listError) && <p className="border-b border-hairline px-6 py-2 text-[12.5px] text-risk">{runError ?? listError}</p>}
      <div ref={rowRef} className="flex min-h-0 flex-1 flex-col">
        <div style={{ height: clamp(topH, 160, 900) }} className="min-h-[160px] flex-shrink-0">
          {view === "code" ? <div className="h-full overflow-auto"><Code code={code} /></div> : <Diagram w={w} steps={steps} detail={detail} tableLabel={tableLabel} onOpenTable={openTable} />}
        </div>
        <Splitter axis="y" label="Resize the steps and the output"
          onStart={() => { dragBase.current = topH; }}
          onMove={d => setTopH(clamp(dragBase.current + d, 160, maxTop()))}
          onEnd={() => saveTopH(topH)} />
        <section className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-hairline px-3">
            {(["output", "runs"] as const).map(t => (
              <button key={t} type="button" onClick={() => setTab(t)} aria-pressed={tab === t}
                className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors", tab === t ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {t === "output" ? "Output" : <><Clock className="h-3.5 w-3.5" strokeWidth={1.75} />Runs</>}
                {t === "runs" && runs?.length ? <span className="tabular-nums text-muted-foreground/70">{runs.length}</span> : null}
              </button>
            ))}
            <span className="flex-1" />
            {shown && <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><Dot tone={runTone(shown.status)} />{waitsForRunner(shown) ? "Waiting" : RUN_WORD[shown.status] ?? shown.status} · {whenAgo(shown.started_at)}</span>}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {tab === "output"
              ? <Output w={w} run={shown} detail={detail?.id === shown?.id ? detail : null} steps={steps} />
              : <History runs={runs} selected={shown?.id ?? null} onSelect={(id) => { setPicked(id); setTab("output"); }} onDetails={setOpenRun} />}
          </div>
        </section>
      </div>
      <AutomationRunDetail runId={openRun} onClose={() => setOpenRun(null)} onOpenApprovals={() => navigate("/priorities?tab=workflows")} />
    </div>
  );
}
