// One ready-made Play (GET-1469), Deepline's way: the Play's steps as a diagram on top, the accounts it
// found in a table under it, a line between them to drag. The table's columns are grouped by step, so
// it reads as the diagram's output; the last group is the Play's own: why now, and Approve or Skip.
// /plays/:slug.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, CornerUpLeft, Filter, Mail, Search, Send, Sparkles, UserSearch, Users, X, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PlayFlow } from "@/components/plays/PlayFlow";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { AccountTile } from "@/components/pipeline/DealBits";
import { accountPath } from "@/components/record/listOrder";
import { cn } from "@/lib/utils";
import { STEP_WORD, cellText, filterRows, type PlayDetail, type PlayFilter, type PlayRow, type PlayStep } from "@/lib/plays";

const SPLIT_KEY = "ns.play.split";
const readSplit = () => { try { const n = Number(localStorage.getItem(SPLIT_KEY)); return n >= 160 && n <= 700 ? n : 280; } catch { return 280; } };
const STEP_ICON: Record<PlayStep["kind"], LucideIcon> = { source: Users, check: Filter, find: UserSearch, draft: Mail };
const DOT = ["bg-sky-500", "bg-violet-500", "bg-amber-500", "bg-emerald-500", "bg-rose-500"];

export default function PlayPage() {
  const { id: slug = "" } = useParams();
  const { ws, call } = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["play", ws, slug];
  const q = useQuery({ queryKey: key, enabled: !!ws && !!slug, // While rows are being checked against the ICP, read again soon (GET-1477).
    refetchInterval: (query) => (query.state.data?.checking ? 5_000 : 60_000), placeholderData: (p) => p,
    queryFn: () => call<PlayDetail>(`/api/plays/${encodeURIComponent(slug)}`) });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "approve" | "skip" | "reopen" }) =>
      call(`/api/plays/${encodeURIComponent(slug)}/rows/${id}/${action}`, { method: "POST", body: "{}" }),
    onMutate: async ({ id, action }) => {
      // The row moves at once; the server confirms.
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<PlayDetail>(key);
      if (prev) {
        const status = action === "approve" ? "approved" : action === "skip" ? "skipped" : "waiting";
        const rows = prev.rows.map((r) => (r.id === id ? { ...r, status } as PlayRow : r));
        qc.setQueryData<PlayDetail>(key, { ...prev, rows, counts: { waiting: rows.filter((r) => r.status === "waiting").length, approved: rows.filter((r) => r.status === "approved").length, skipped: rows.filter((r) => r.status === "skipped").length } });
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const play = q.data?.play;
  useTopBarCrumbs(play ? [{ label: "Plays", href: "/workflows" }, { label: play.name }] : null);

  const [split, setSplit] = useState(readSplit);
  const drag = useRef<{ y: number; h: number } | null>(null);
  useEffect(() => { try { localStorage.setItem(SPLIT_KEY, String(split)); } catch { /* private mode */ } }, [split]);
  const [filter, setFilter] = useState<PlayFilter>("waiting");
  const [find, setFind] = useState("");

  if (q.isPending) return <p className="px-6 py-8 text-[13px] text-muted-foreground">Loading…</p>;
  if (q.error || !q.data || !play) return <p className="px-6 py-8 text-[13px] text-muted-foreground">Couldn't load this play.</p>;
  const { counts } = q.data;
  const needle = find.trim().toLowerCase();
  const rows = filterRows(q.data.rows, filter).filter((r) => !needle || [r.why, r.account?.name, r.person?.name, ...Object.values(r.cells)].some((v) => String(v ?? "").toLowerCase().includes(needle)));
  const open = (r: PlayRow) => { if (r.account?.id) navigate(accountPath(r.account.id)); };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The diagram. */}
      <section aria-label="How it works" style={{ height: split }}
        className="relative flex-shrink-0 overflow-auto bg-[radial-gradient(hsl(var(--foreground)/0.09)_1px,transparent_1.2px)] [background-size:22px_22px]">
        <PlayFlow cards={[
          ...play.steps.map((st, i) => ({ key: st.key, title: st.title, sub: st.detail, tag: STEP_WORD[st.kind], dot: DOT[i % DOT.length], icon: STEP_ICON[st.kind] })),
          { key: "output", title: "You approve", sub: `${counts.waiting} waiting · ${counts.approved} approved`, tag: "Output", icon: Send, output: true },
        ]} />
        <span className="absolute left-4 top-3 flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/90 px-2.5 py-1 text-[11.5px] text-muted-foreground">
            <span className="size-1.5 rounded-full bg-emerald-500" />Live · {play.trigger}
          </span>
          {/* Turned on by the person's agent; paused here (GET-1475). */}
          <button type="button" onClick={() => void call(`/api/plays/${encodeURIComponent(slug)}/disable`, { method: "POST", body: "{}" }).then(() => { void qc.invalidateQueries({ queryKey: ["plays"] }); navigate("/workflows"); })}
            className="inline-flex h-[26px] items-center rounded-full border border-border/70 bg-background/90 px-2.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground">Pause</button>
        </span>
      </section>

      {/* The line to drag. */}
      <div role="separator" aria-orientation="horizontal" aria-label="Resize" tabIndex={0}
        onPointerDown={(e) => { drag.current = { y: e.clientY, h: split }; (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setSplit(Math.max(160, Math.min(700, drag.current.h + e.clientY - drag.current.y))); }}
        onPointerUp={() => { drag.current = null; }}
        onKeyDown={(e) => { if (e.key === "ArrowUp") setSplit((h) => Math.max(160, h - 24)); if (e.key === "ArrowDown") setSplit((h) => Math.min(700, h + 24)); }}
        className="group relative h-px flex-shrink-0 cursor-row-resize bg-border">
        <span className="absolute inset-x-0 -top-1.5 h-3 group-hover:bg-foreground/5" />
      </div>

      {/* The accounts. */}
      <div className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-hairline px-3">
        {(["waiting", "approved", "skipped", "all"] as const).map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors", filter === f ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {{ waiting: "Waiting", approved: "Approved", skipped: "Skipped", all: "All" }[f]}
            <span className="tabular-nums text-muted-foreground/70">{f === "all" ? q.data.rows.length : counts[f]}</span>
          </button>
        ))}
        <span className="flex-1" />
        <label className="flex h-7 w-[200px] items-center gap-1.5 rounded-md border border-border bg-card px-2 text-muted-foreground focus-within:border-foreground/30">
          <Search className="size-3.5" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search" aria-label="Search accounts"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground" />
        </label>
        <span className="ml-2 text-[12px] tabular-nums text-muted-foreground">{rows.length} rows</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[900px] table-auto border-separate border-spacing-0 text-[13px]">
          <thead className="sticky top-0 z-[1] bg-card">
            <tr>
              {play.steps.map((s, i) => (
                <th key={s.key} colSpan={s.columns.length} className="h-[34px] border-b border-r border-hairline px-3 text-left text-[12.5px] font-medium text-foreground">
                  <span className="inline-flex items-center gap-2"><span className={cn("size-1.5 rounded-full", DOT[i % DOT.length])} />{s.title}</span>
                </th>
              ))}
              <th colSpan={2} className="h-[34px] border-b border-hairline bg-card px-3 text-left text-[12.5px] font-medium text-foreground">
                <span className="inline-flex items-center gap-2"><Sparkles className="size-3.5 text-muted-foreground" />Play</span>
              </th>
            </tr>
            <tr>
              {play.steps.flatMap((s) => s.columns.map((c, j) => (
                <th key={`${s.key}.${c.key}`} className={cn("h-[30px] whitespace-nowrap border-b border-hairline px-3 text-left text-[11.5px] font-normal text-muted-foreground/80", j === s.columns.length - 1 && "border-r")}>{c.label}</th>
              )))}
              <th className="h-[30px] whitespace-nowrap border-b border-hairline px-3 text-left text-[11.5px] font-normal text-muted-foreground/80">Why now</th>
              <th className="sticky right-0 h-[30px] w-[180px] whitespace-nowrap border-b border-l bg-card border-hairline px-3 text-left text-[11.5px] font-normal text-muted-foreground/80">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => open(r)} className={cn("group", r.account?.id && "cursor-pointer", "hover:bg-hover")}>
                {play.steps.flatMap((s) => s.columns.map((c, j) => (
                  <td key={`${s.key}.${c.key}`} title={c.key === "fit_line" ? String(r.cells[c.key] ?? "") || undefined : undefined}
                    className={cn("h-[42px] truncate whitespace-nowrap border-b border-hairline px-3", c.key === "fit_line" ? "max-w-[320px]" : "max-w-[220px]", j === s.columns.length - 1 && "border-r")}>
                    <Cell k={c.key} v={r.cells[c.key]} row={r} checking={!!q.data?.checking} />
                  </td>
                )))}
                <td className="h-[42px] max-w-[260px] truncate border-b border-hairline px-3 text-ink-2" title={r.why}>{r.why}</td>
                <td className="sticky right-0 h-[42px] whitespace-nowrap border-b border-l border-hairline bg-background px-3 group-hover:bg-hover" onClick={(e) => e.stopPropagation()}>
                  <Status r={r} busy={act.isPending} onAct={(action) => act.mutate({ id: r.id, action })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="px-4 py-10 text-center text-[13px] text-muted-foreground">
            {filter === "waiting" ? "Nothing waiting. New accounts show up here as they're found." : "Nothing here."}
          </p>
        )}
      </div>
    </div>
  );
}

function Cell({ k, v, row, checking }: { k: string; v: string | number | null | undefined; row: PlayRow; checking: boolean }) {
  if (k === "account" && row.account?.name) {
    return <span className="inline-flex min-w-0 items-center gap-2"><AccountTile name={row.account.name} domain={row.account.domain} size={18} /><span className="truncate font-medium">{row.account.name}</span></span>;
  }
  if (k === "draft" && row.draft) return <DraftCell d={row.draft} />;
  const text = cellText(k, v, checking);
  const empty = v == null || v === "";
  const notFit = k === "fit_line" && row.fit?.fits === false;
  return <span className={cn(empty ? "text-muted-foreground/50" : notFit ? "text-risk" : k === "person" ? "font-medium text-foreground" : "text-ink-2")}>{text}</span>;
}

/** The drafted email (GET-1479): its subject in the row, the whole email and Copy on click. */
function DraftCell({ d }: { d: { subject: string; body: string } }) {
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(`${d.subject}\n\n${d.body}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {}); };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" onClick={(e) => e.stopPropagation()} className="inline-flex max-w-full items-center gap-1.5 truncate text-left text-ink-2 hover:text-foreground">
          <Mail className="size-3.5 flex-shrink-0 text-muted-foreground" /><span className="truncate">{d.subject}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[440px] p-0" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-border/70 px-4 py-3 text-[13.5px] font-medium">{d.subject}</div>
        <p className="max-h-[320px] overflow-auto whitespace-pre-line px-4 py-3 text-[13px] leading-relaxed text-ink-2">{d.body}</p>
        <button type="button" onClick={copy} className="flex w-full items-center gap-1.5 border-t border-border/70 px-4 py-2.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-hover">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{copied ? "Copied" : "Copy"}
        </button>
      </PopoverContent>
    </Popover>
  );
}

function Status({ r, busy, onAct }: { r: PlayRow; busy: boolean; onAct: (a: "approve" | "skip" | "reopen") => void }) {
  if (r.status === "waiting") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <button type="button" disabled={busy} onClick={() => onAct("skip")}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"><X className="size-3.5" />Skip</button>
        <button type="button" disabled={busy} onClick={() => onAct("approve")}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background transition-opacity hover:opacity-90"><Check className="size-3.5" />Approve</button>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2 text-[12.5px]">
      <span className={r.status === "approved" ? "text-foreground" : "text-muted-foreground"}>{r.status === "approved" ? "Approved" : "Skipped"}</span>
      <button type="button" disabled={busy} onClick={() => onAct("reopen")} title="Undo" aria-label="Undo"
        className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover:opacity-100"><CornerUpLeft className="size-3.5" /></button>
    </span>
  );
}
