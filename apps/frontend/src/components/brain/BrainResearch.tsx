// The research screen (GET-1418): onboarding step 2 and /brain/setup. Left, a chat that walks you
// through the research (GET-1504): your website as your message, a plan with four milestones and the
// detailed steps folded under it, one live line saying what it is doing, then one question at a time
// ("Looks right", or pick the personas, competitors and keywords that fit); your answer posts as your
// reply and a chip. Right, the GTM Brain as a graph that grows as suggestions come in, a card saying
// what is being worked on, and the open file beside it. Pancake's walk-through, Swan's brain.
//
// The server does the research (/api/brain/setup, the brain-setup worker); this screen starts it once
// and reads it. `demo` runs the same screen on invented data with nothing saved (/welcome?preview=1).
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Bot, Check, ChevronDown, Circle, Copy, Hourglass, Loader2, Pencil, Plus, Sparkles, X } from "lucide-react";
import { TRIAL } from "@plan-levels";
import { toast } from "sonner";
import { fromTheirDocs, sourceLabel, type OwnSources, type RepoSource } from "@/lib/ownSources";
import { BrainMap } from "@/components/brain/BrainMap";
import { Prose } from "@/components/AgentMarkdown";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { useBillingState } from "@/hooks/useBilling";
import { faviconUrl } from "@/lib/externalImages";
import { cn } from "@/lib/utils";
import { briefOf, withBrief } from "@/lib/brainBrief";
import { AGENT_SETUP_PROMPT, type BrainFile, type BrainOverview, type BrainProposal, type BrainSetupState, type SetupStep } from "@/lib/brain";
import {
  demoFile, readableBody, demoResearch, elapsed, writtenAt, mapShape, researchCards, researchFinished, researchLive, stepLine, withSuggestions,
  cardPages, chatTurns, narration, pickReply, researchPlan, withAnswered, workingOn,
  hidePaths, isWritten, pacedResearch, paceReveal, revealOrder, sectionOf, writtenFinds, REVEAL_GAP_MS,
  autoAccept, brainCounts, recogniseCompany, slugOf, startsPicked, trialDaysLeft,
  type CardKey, type CardPage, type CardState, type ChatTurn, type RevealState,
} from "@/lib/brainResearch";

type Decide = (p: BrainProposal, decision: "accept" | "dismiss", text?: string) => Promise<void>;
type Source = {
  setup: BrainSetupState | undefined; overview: BrainOverview | undefined; decide: Decide;
  /** `raw`: the file's whole text, front matter and all (what an edit is written back over, GET-1533). */
  file: (path: string) => { title: string; body: string; raw?: string; url?: string | null; loading?: boolean } | null;
  /** Add a persona or competitor you named (Write your own / Add a competitor). */
  create?: (kind: "personas" | "competitors", title: string, domain?: string) => Promise<void>;
  /** Days left on the workspace's free trial, for the ready pop-up; null when it has none. */
  trialDays?: number | null;
  /** Keep what you answered in this browser (live); the demo keeps nothing. */
  remember?: boolean;
  /** A file the research wrote: edit it (accept with text) or archive it (dismiss). */
  decideFile?: (path: string, decision: "accept" | "dismiss", text?: string) => Promise<void>;
  /** Save a corrected website and start the research again (after a website that couldn't be opened). */
  retry?: (website: string) => Promise<void>;
  /** Start the research again on the same website (after a run where every step failed, GET-1733). */
  rerun?: () => Promise<void>;
};

const card = "rounded-xl border border-border/70 bg-card";
const primary = "inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] bg-foreground px-4 text-[13px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40";

type Props = { demo?: boolean; onContinue?: () => void; continueLabel?: string;
  /** Links pasted at "Create your Brain" (GET-1518): sent with the research's start, read first. */
  links?: string[];
  /** The repo picked there (GET-1543): sent with the research's start, read once by the server, never synced. */
  repo?: RepoSource | null;
  /** The demo's repo and links (/welcome?preview=1). */
  own?: OwnSources | null };

export function BrainResearch({ demo = false, ...rest }: Props) {
  return demo ? <DemoResearch {...rest} /> : <LiveResearch {...rest} />;
}
function LiveResearch({ links, repo, own: _own, ...props }: Omit<Props, "demo">) { return <ResearchView src={useLiveSource(links, repo)} {...props} />; }
function DemoResearch({ own, links: _links, repo: _repo, ...props }: Omit<Props, "demo">) { return <ResearchView src={useDemoSource(own)} {...props} />; }

function ResearchView({ src, onContinue, continueLabel = "Continue" }: Omit<Props, "demo" | "links" | "own" | "repo"> & { src: Source }) {
  const { setup, overview } = src;
  const company = setup?.company || "Your company";
  // What you've answered on this run: the replies the chat reads back, and the written files you've
  // looked at (kept in this browser, so a reload doesn't ask again). GET-1504.
  const [mine, setMine] = useRunMemory(src.remember ? setup?.run?.id ?? null : null);
  const answers = mine.answers;

  // Everything the research found: its suggestions and the files it wrote (GET-1425), told one at a
  // time however fast the server wrote them, so you can follow along (GET-1504).
  const finds = [...(overview?.proposals ?? []), ...writtenFinds(setup?.steps ?? [], overview, mine.answered)];
  const reveal = useReveal(finds, setup);
  const paced = pacedResearch(setup?.steps ?? [], finds, reveal.st.shown);
  const steps = paced.steps;
  const proposals = paced.proposals;

  const decide: Decide = async (p, decision, text) => {
    if (!isWritten(p)) return src.decide(p, decision, text);
    if (decision === "dismiss" || text != null) await src.decideFile?.(p.path, decision, text);
    setMine((m) => ({ ...m, answered: [...m.answered, p.id] }));
  };
  // Company, value prop, market and voice are just added as they're told (GET-1504): no question.
  const added = useRef(new Set<string>());
  const toAdd = autoAccept(proposals);
  useEffect(() => {
    for (const p of toAdd) if (!added.current.has(p.id)) { added.current.add(p.id); void src.decide(p, "accept"); }
  }, [toAdd.map((p) => p.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const cards = withAnswered(researchCards(steps, proposals), answers);
  const turns = chatTurns({ website: setup?.website ?? null, company: setup?.company ?? null, steps, sources: setup?.sources }, cards, answers, mine.notes);
  const asking = turns.find((t): t is Extract<ChatTurn, { kind: "ask" }> => t.kind === "ask") ?? null;
  // A find's whole text: a suggestion carries it; a file the research wrote is read (GET-1533).
  const textOf = (p: BrainProposal) => (isWritten(p) ? src.file(p.path)?.raw ?? "" : p.body ?? "");
  const ask = useAsk(asking?.card ?? null, decide, src.create, textOf, (key, reply, note) => setMine((m) => ({ ...m, answers: { ...m.answers, [key]: reply }, notes: { ...m.notes, [key]: note } })));
  // The question pops up as soon as it's ready; close it and it waits in the chat until you open it again.
  const [closedFor, setClosedFor] = useState<CardKey | null>(null);
  const popup = !!asking && closedFor !== asking.card.def.key;
  const end = turns.at(-1);
  const done = end?.kind === "end";
  const [readyClosed, setReadyClosed] = useState(false);
  const live = researchLive(setup) || reveal.telling;
  const now = useClock(live);

  // The live line: the find that just landed, else what the research is doing.
  // The newest find told, kept once you've answered it (it leaves the list), so the pane doesn't jump back.
  const lastTold = useRef<BrainProposal | null>(null);
  if (paced.last && paced.last.id === reveal.st.shown.at(-1)) lastTold.current = paced.last;
  const last = lastTold.current;
  const section = last ? sectionOf(last.path) : null;
  const fresh = !!last && now - reveal.st.at < REVEAL_GAP_MS;
  const line = fresh ? `Added ${last!.title}${section ? ` to ${section}` : ""}` : narration(steps, Math.floor(now / NARRATE_MS));

  // The file pane follows the newest find until you open one yourself; X shuts it until you pick again.
  const [open, setOpen] = useState<string | null | false>(null);
  const shown = open === false ? null : open ?? last?.path ?? null;
  // The map holds only what has been told: a section shows once it has something (GET-1504).
  const hidden = new Set(finds.filter((p) => p.origin === "setup" && !reveal.st.shown.includes(p.id)).map((p) => p.path));
  const map = overview ? { ...hidePaths(overview, hidden), proposals: proposals.filter((p) => !isWritten(p)) } : undefined;

  // The chat keeps the newest turn in view.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [turns.length, ask.page, asking?.card.items.length]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background md:flex-row">
      <section aria-label="Research" className="flex min-h-0 w-full flex-col border-hairline md:w-[360px] md:flex-shrink-0 md:border-r">
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-5">
          <ol aria-label="Conversation" className="flex flex-col gap-3">
            {turns.map((t) => (
              <li key={t.id}>
                {t.kind === "bot" ? <Bubble from="bot">{t.text}</Bubble>
                  : t.kind === "me" ? <Bubble from="me">{t.text}</Bubble>
                  : t.kind === "chip" ? <ResultChip text={t.text} />
                  : t.kind === "plan" ? <PlanCard setup={setup} steps={steps} proposals={proposals} now={now} />
                  : t.kind === "fix" ? <WebsiteFix website={setup?.website ?? ""} note={steps.find((s) => s.id === "company")?.note ?? null} retry={src.retry} />
                  : t.kind === "end" ? <Bubble from="bot">{t.text}</Bubble>
                  : t.kind === "failed" ? <ResearchFailed text={t.text} rerun={src.rerun} />
                  : <AskInline card={t.card} onOpen={() => setClosedFor(null)} />}
              </li>
            ))}
          </ol>
        </div>
        <ReplyBar setup={setup} asking={asking?.card ?? null} onAsk={() => setClosedFor(null)} live={live} line={line}
          onContinue={done ? onContinue : undefined} label={continueLabel} />
      </section>

      <section aria-label="Brain" className="relative min-h-[420px] flex-1 overflow-hidden bg-rail/40">
        <Graph overview={map} company={company} onPick={setOpen} paneOpen={!!shown} />
        {live && !shown && <WorkingOn category={section ?? workingOn(steps)} line={line} />}
        {shown && <FilePane key={shown} path={shown} working={open === null && live ? sectionOf(shown) : null}
          proposals={proposals.filter((p) => p.path === shown && !isWritten(p))} file={src.file(shown)} onClose={() => setOpen(false)} />}
      </section>

      {popup && asking && <AskModal card={asking.card} ask={ask}
        onFull={(path) => { setOpen(path); setClosedFor(asking.card.def.key); }} onClose={() => setClosedFor(asking.card.def.key)} />}
      {done && !readyClosed && <ReadyModal files={map ? brainCounts(map).files : 0} missed={end?.kind === "end" ? end.missed : []}
        onStart={onContinue} label={continueLabel} onClose={() => setReadyClosed(true)} />}
    </div>
  );
}

/**
 * The finds told one at a time (REVEAL_GAP_MS apart), in the order they were found. Back on a research
 * that had already finished, everything is there at once: there is nothing to tell.
 */
function useReveal(finds: BrainProposal[], setup: BrainSetupState | undefined): { st: RevealState; telling: boolean } {
  const order = revealOrder(finds);
  const orderRef = useRef(order); orderRef.current = order;
  const [st, setSt] = useState<RevealState>({ shown: [], at: 0 });
  const [primed, setPrimed] = useState(false);
  useEffect(() => {
    if (primed || !setup) return;
    if (!researchLive(setup)) setSt({ shown: orderRef.current, at: 0 });
    setPrimed(true);
  }, [setup, primed]);
  const telling = primed && order.some((id) => !st.shown.includes(id));
  useEffect(() => {
    if (!telling) return;
    const tick = () => setSt((s) => paceReveal(orderRef.current, s, Date.now()));
    tick();
    const i = window.setInterval(tick, 400);
    return () => window.clearInterval(i);
  }, [telling]);
  return { st, telling };
}

type RunMemory = { answers: Partial<Record<CardKey, string>>; notes: Partial<Record<CardKey, string>>; answered: string[] };
/** What you answered on this run, in this browser (a convenience: the files themselves hold the truth). */
function useRunMemory(runId: string | null): [RunMemory, (f: (m: RunMemory) => RunMemory) => void] {
  const key = runId ? `brain-research:${runId}` : null;
  const empty: RunMemory = { answers: {}, notes: {}, answered: [] };
  const [m, setM] = useState<RunMemory>(empty);
  useEffect(() => {
    if (!key) return;
    try { const v = JSON.parse(localStorage.getItem(key) ?? "null"); if (v && typeof v === "object") setM({ ...empty, ...v }); } catch { /* none kept */ }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (f: (m: RunMemory) => RunMemory) => setM((cur) => {
    const next = f(cur);
    if (key) try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* storage off: this visit only */ }
    return next;
  });
  return [m, update];
}

/** How long one live line stays before the next running step's turn. */
const NARRATE_MS = 3500;

/** Now, ticking every second while `on`. */
function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!on) return; const i = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(i); }, [on]);
  return on ? now : Date.now();
}

// ── Where the data comes from ─────────────────────────────────────────────────

function useLiveSource(links?: string[], repo?: RepoSource | null): Source {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const setupQ = useQuery({ queryKey: ["brain-setup", ws], enabled: !!ws, queryFn: () => call<BrainSetupState>("/api/brain/setup"),
    refetchInterval: (q) => (researchLive(q.state.data as BrainSetupState | undefined) ? 3000 : false) });
  const live = researchLive(setupQ.data);
  const overviewQ = useQuery({ queryKey: ["brain", ws], enabled: !!ws, queryFn: () => call<BrainOverview>("/api/brain"), refetchInterval: live ? 3000 : false });

  // Start the research once, when there has never been a run and the person may suggest. A finished
  // run where every step failed (nothing was researched) starts again, once per visit.
  const started = useRef(false);
  useEffect(() => {
    const st = setupQ.data;
    const allFailed = !!st?.run && st.run.status === "done" && st.steps.length > 0 && st.steps.every((s) => s.status === "failed");
    if (!st || started.current || (st.run && !allFailed) || !st.rights?.propose || !st.website) return;
    started.current = true;
    call<BrainSetupState>("/api/brain/setup", { method: "POST", body: JSON.stringify({ ...(links?.length ? { links } : {}), ...(repo ? { repo } : {}) }) })
      .then((r) => cache.setQueryData(["brain-setup", ws], r))
      .catch(() => toast.error("Couldn't start the research"));
  }, [setupQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const [paths, setPaths] = useState<Record<string, BrainFile | null>>({});
  const loading = useRef(new Set<string>());
  // A file the research just wrote again is read again (GET-1463).
  const seen = useRef<Record<string, string>>({});
  const staleRef = useRef(new Set<string>());
  useEffect(() => {
    const now = writtenAt(setupQ.data?.steps ?? []);
    const stale = Object.keys(now).filter((p) => seen.current[p] !== now[p]);
    seen.current = now;
    for (const p of stale) if (p in paths) staleRef.current.add(p);
    // A file that wasn't there yet (BRAIN.md before the research wrote its map) is asked for again while the research runs.
    if (researchLive(setupQ.data)) for (const [p, f] of Object.entries(paths)) if (f === null) staleRef.current.add(p);
    if (stale.length || staleRef.current.size) setPaths((m) => ({ ...m }));
  }, [setupQ.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const file = (path: string) => {
    if (!ws) return null;
    const have = path in paths ? paths[path] : undefined;
    if (have !== undefined && !staleRef.current.has(path)) return have ? { title: have.title, body: have.content ?? have.body, raw: have.body } : null;
    if (!loading.current.has(path)) {
      loading.current.add(path);
      staleRef.current.delete(path);
      call<{ file?: BrainFile }>(`/api/brain/file?path=${encodeURIComponent(path)}`)
        .then((r) => setPaths((m) => ({ ...m, [path]: r.file ?? null })), () => setPaths((m) => ({ ...m, [path]: null })))
        .finally(() => loading.current.delete(path));
    }
    // Re-reading a file it just wrote: keep showing what it said until the new text is in.
    return have ? { title: have.title, body: have.content ?? have.body, raw: have.body } : { title: "", body: "", loading: true };
  };

  const decide: Decide = async (p, decision, text) => {
    try {
      await call(`/api/brain/proposals/${encodeURIComponent(p.id)}/${decision}`, { method: "POST", body: JSON.stringify(text != null ? { edits: { text } } : {}) });
      setPaths((m) => { const { [p.path]: _, ...rest } = m; return rest; });
      await Promise.all([cache.invalidateQueries({ queryKey: ["brain", ws] }), cache.invalidateQueries({ queryKey: ["brain-setup", ws] })]);
    } catch { toast.error(decision === "accept" ? "Couldn't save" : "Couldn't remove"); }
  };
  const decideFile = async (path: string, decision: "accept" | "dismiss", text?: string) => {
    try {
      if (decision === "dismiss") await call(`/api/brain/file?path=${encodeURIComponent(path)}`, { method: "DELETE" });
      else if (text != null) await call("/api/brain/file", { method: "PUT", body: JSON.stringify({ path, text, note: "Edited at setup" }) });
      setPaths((m) => { const { [path]: _, ...rest } = m; return rest; });
      await cache.invalidateQueries({ queryKey: ["brain", ws] });
    } catch (e) { toast.error(decision === "dismiss" ? "Couldn't remove" : "Couldn't save"); throw e; }
  };
  // A persona or competitor you named: a file with what you gave us (the research fills in the rest
  // on its next pass; there is no endpoint to research one name on its own yet).
  const create = async (kind: "personas" | "competitors", title: string, domain?: string) => {
    const text = `# ${title}\n\n${domain ? `Website: ${domain}\n\n` : ""}Added at setup.\n`;
    try { await call("/api/brain/file", { method: "PUT", body: JSON.stringify({ path: `brain/${kind}/${slugOf(title)}.md`, text, title, note: "Added at setup" }) }); }
    catch (e) { toast.error("Couldn't add it"); throw e; }
    await cache.invalidateQueries({ queryKey: ["brain", ws] });
  };
  const billing = useBillingState().data;
  const trialDays = billing?.trial?.active ? trialDaysLeft(billing.trial.endsAt) : null;
  const retry = async (website: string) => {
    await call(`/api/workspaces/${ws}`, { method: "PATCH", body: JSON.stringify({ website: `https://${website}` }) });
    const r = await call<BrainSetupState>("/api/brain/setup", { method: "POST", body: "{}" });
    cache.setQueryData(["brain-setup", ws], r);
    await cache.invalidateQueries({ queryKey: ["brain", ws] });
  };
  const rerun = async () => {
    const r = await call<BrainSetupState>("/api/brain/setup", { method: "POST", body: "{}" });
    cache.setQueryData(["brain-setup", ws], r);
    await cache.invalidateQueries({ queryKey: ["brain", ws] });
  };
  return { setup: setupQ.data, overview: overviewQ.data, decide, decideFile, create, trialDays, file, retry, rerun, remember: true };
}

function useDemoSource(own?: OwnSources | null): Source {
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [decided, setDecided] = useState<Record<string, "accept" | "dismiss">>({});
  const [edited, setEdited] = useState<Record<string, string>>({});
  useEffect(() => { const i = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(i); }, []);
  const [made, setMade] = useState<{ kind: "personas" | "competitors"; title: string; domain?: string }[]>([]);
  const { setup, overview } = useMemo(() => {
    const r = demoResearch(now - t0, decided, new Date(t0).toISOString(), own);
    // What you added yourself (Write your own / Add a competitor) is a file in its folder.
    const folders = r.overview.folders.map((f) => {
      const mine = made.filter((m) => m.kind === f.key).map((m) => ({ id: `made-${m.title}`, path: `brain/${f.key}/${slugOf(m.title)}.md`, name: m.title, title: m.title, status: "live", updated_at: new Date(t0).toISOString() }));
      return mine.length ? { ...f, files: [...f.files, ...mine], count: f.count + mine.length } : f;
    });
    return { setup: r.setup, overview: { ...r.overview, folders } };
  }, [now, t0, decided, made, own]);
  const decide: Decide = async (p, decision, text) => {
    setDecided((d) => ({ ...d, [p.id]: decision }));
    if (text != null) setEdited((e) => ({ ...e, [p.path]: text }));
  };
  const create = async (kind: "personas" | "competitors", title: string, domain?: string) => { setMade((m) => [...m, { kind, title, domain }]); };
  const file = (path: string) => {
    const f = demoFile(path, own);
    if (f) return { ...f, body: edited[path] ?? f.body };
    const m = made.find((x) => path === `brain/${x.kind}/${slugOf(x.title)}.md`);
    return m ? { title: m.title, body: m.domain ? `Website: ${m.domain}` : "Added by you. The research fills in the rest.", url: m.domain ? `https://${m.domain}` : null } : null;
  };
  return { setup, overview, decide, create, trialDays: TRIAL.days, file };
}

// ── Left: the chat ───────────────────────────────────────────────────────────

function Bubble({ from, children }: { from: "bot" | "me"; children: React.ReactNode }) {
  return from === "me" ? (
    <div className="flex justify-end animate-in fade-in slide-in-from-bottom-1 duration-300">
      <p className="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-3.5 py-2 text-[13.5px] leading-relaxed text-background">{children}</p>
    </div>
  ) : (
    <p className="max-w-[95%] text-[13.5px] leading-relaxed text-foreground animate-in fade-in slide-in-from-bottom-1 duration-300">{children}</p>
  );
}

function ResultChip({ text }: { text: string }) {
  return (
    <div className="flex animate-in fade-in duration-300">
      <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border border-border/70 bg-card px-2.5 py-1 text-[12px] text-ink-2">
        <Check className="size-3.5 flex-shrink-0 text-positive" strokeWidth={2.4} aria-hidden /><span className="truncate">{text}</span>
      </span>
    </div>
  );
}

/** The plan: four milestones with a count, the active one timed, the detailed steps folded under it. */
function PlanCard({ setup, steps, proposals, now }: { setup: BrainSetupState | undefined; steps: SetupStep[]; proposals: BrainProposal[]; now: number }) {
  const { milestones, done } = researchPlan(steps, proposals, setup?.run?.created_at);
  return (
    <div className={cn(card, "px-3.5 pb-2 pt-3")}>
      <div className="flex items-center text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
        Plan<span className="ml-auto font-medium tabular-nums tracking-normal">{done}/{milestones.length}</span>
      </div>
      <ol className="mt-2 flex flex-col gap-1.5">
        {milestones.map((m) => (
          <li key={m.key} className="flex items-center gap-2.5 text-[13px]">
            {m.status === "done" ? <Check className="size-4 flex-shrink-0 text-positive" strokeWidth={2.4} aria-hidden />
              : m.status === "failed" ? <X className="size-4 flex-shrink-0 text-destructive" strokeWidth={2.4} aria-hidden />
              : m.status === "active" ? <Loader2 className="size-4 flex-shrink-0 animate-spin text-foreground" aria-hidden />
              : m.status === "waiting" ? <Hourglass className="size-4 flex-shrink-0 text-amber-600 dark:text-amber-400" strokeWidth={2} aria-hidden />
              : <Circle className="size-4 flex-shrink-0 text-muted-foreground opacity-50" strokeWidth={1.8} aria-hidden />}
            <span className={cn(m.status === "pending" ? "text-muted-foreground" : "text-foreground", m.status === "done" && "text-ink-2", (m.status === "active" || m.status === "waiting") && "font-medium")}>{m.label}</span>
            {m.status === "active" && m.since && <span className="ml-auto text-[11.5px] tabular-nums text-muted-foreground">{elapsed(m.since, now)}</span>}
            {m.status === "waiting" && <span className="ml-auto text-[11.5px] text-amber-700 dark:text-amber-400">Waiting for you</span>}
            {m.status === "failed" && <span className="ml-auto text-[11.5px] text-destructive">Didn't run</span>}
          </li>
        ))}
      </ol>
      <Steps setup={setup} steps={steps} now={now} />
    </div>
  );
}

type Added = { title: string; domain?: string };
type Ask = {
  page: number; setPage: (n: number) => void; busy: boolean; pages: CardPage[];
  isPicked: (p: BrainProposal) => boolean; toggle: (p: BrainProposal) => void;
  /** A find's short line (GET-1533): your edit, else the line from its file. */
  brief: (p: BrainProposal) => string;
  /** Your edit of a find's short line, if you made one. */
  edit: (p: BrainProposal) => string | undefined; setEdit: (p: BrainProposal, text: string) => void;
  /** What you added yourself on this question (Write your own / Add a competitor), picked. */
  added: Added[]; add: (a: Added) => void; unadd: (title: string) => void;
  submit: () => Promise<void>;
};

/**
 * The open question's state: which page, what's picked (the best personas start picked, the rest are
 * there to opt into; every competitor starts picked; a new find comes in picked), your edits, what you
 * added, and the answer.
 */
function useAsk(c: CardState | null, decide: Decide, create: Source["create"], textOf: (p: BrainProposal) => string, answered: (key: CardKey, reply: string, note: string) => void): Ask {
  const [page, setPage] = useState(0);
  const [flip, setFlip] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const [busy, setBusy] = useState(false);
  const key = c?.def.key;
  useEffect(() => { setPage(0); setFlip({}); setEdits({}); setAdded([]); }, [key]);
  const pages = c ? cardPages(c) : [];
  const start = startsPicked(c?.items ?? []);
  const isPicked = (p: BrainProposal) => flip[p.id] ?? start.has(p.id);
  const toggle = (p: BrainProposal) => setFlip((f) => ({ ...f, [p.id]: !isPicked(p) }));
  const submit = async () => {
    if (!c || busy) return;
    setBusy(true);
    try {
      for (const pg of pages) for (const p of pg.items) {
        if (pg.kind === "pick" && !isPicked(p)) await decide(p, "dismiss");
        else {
          // An edit is to the short line: it goes back as the file's summary, the rest of the file as it
          // was. A file whose text isn't read yet is accepted as it is rather than written over.
          const full = textOf(p), was = briefOf(p.path, full), now = edits[p.id];
          await decide(p, "accept", now != null && now.trim() && now.trim() !== was && full.trim() ? withBrief(full, now) : undefined);
        }
      }
      const kind = c.def.key === "competitors" ? "competitors" : "personas";
      for (const a of added) await create?.(kind, a.title, a.domain);
      const pick = pages.find((pg) => pg.kind === "pick");
      const kept = [...(pick?.items.filter(isPicked).map((p) => p.title) ?? []), ...added.map((a) => a.title)];
      const reply = pickReply(kept, (pick?.items.length ?? 0) + added.length);
      const icp = pages.some((pg) => pg.kind === "review");
      const n = (x: number, one: string) => `${x} ${one}${x === 1 ? "" : "s"}`;
      const note = c.def.key === "audience"
        ? `Audience confirmed · ${[icp ? "ICP" : null, n(kept.length, "persona")].filter(Boolean).join(" and ")}`
        : `Competitors confirmed · ${n(kept.length, "competitor")}`;
      answered(c.def.key, reply, note);
    } finally { setBusy(false); }
  };
  return {
    page: Math.min(page, Math.max(0, pages.length - 1)), setPage, busy, pages, isPicked, toggle,
    brief: (p) => edits[p.id] ?? briefOf(p.path, textOf(p)),
    edit: (p) => edits[p.id], setEdit: (p, text) => setEdits((e) => ({ ...e, [p.id]: text })),
    added, add: (a) => setAdded((x) => (x.some((y) => y.title.toLowerCase() === a.title.toLowerCase()) ? x : [...x, a])),
    unadd: (title) => setAdded((x) => x.filter((y) => y.title !== title)),
    submit,
  };
}

/** The question in the chat, once asked: a short card that opens the pop-up again. */
function AskInline({ card: c, onOpen }: { card: CardState; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cn(card, "flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-[13px] transition-colors hover:bg-hover/50 animate-in fade-in duration-300")}>
      <Sparkles className="size-4 flex-shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{c.def.title}</span>
      <span className="text-[12px] text-muted-foreground">{c.items.length} to check</span>
    </button>
  );
}

const PAGE_HEAD: Record<string, { title: string; sub: string }> = {
  "audience:review": { title: "Your ideal customer", sub: "Drafted from your site. Change anything that's off before it goes in." },
  "audience:pick": { title: "Who do you sell to?", sub: "The best fits are picked. Add the others if they buy from you too, or write your own." },
  "competitors:pick": { title: "Who do you run into?", sub: "Keep the competitors you meet in deals, or add one we missed." },
};

/** The question as a pop-up over the screen (Pancake's), with its pages, Back, and the counted button. */
function AskModal({ card: c, ask, onFull, onClose }: {
  /** onFull: open a find's whole file on the right (the pop-up steps aside; Check reopens it). */
  card: CardState; ask: Ask; onFull: (path: string) => void; onClose: () => void;
}) {
  const pg = ask.pages[ask.page];
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  if (!pg) return null;
  const head0 = PAGE_HEAD[`${c.def.key}:${pg.kind}`] ?? { title: pg.title, sub: "" };
  // Drafted from what they wrote down (GET-1518): say so, not "from your site".
  const head = pg.kind === "review" && pg.items.some((p) => fromTheirDocs(p.evidence?.sources)) ? { ...head0, sub: head0.sub.replace("Drafted from your site.", "Drafted from your docs.") } : head0;
  const last = ask.page >= ask.pages.length - 1;
  const picked = pg.kind === "pick" ? pg.items.filter(ask.isPicked).length + ask.added.length : 0;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px] animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-label={head.title}>
      <div className="flex max-h-[86vh] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[0_30px_80px_-30px_rgba(0,0,0,0.45)] animate-in zoom-in-95 duration-200">
        <div className="flex items-start gap-3 px-6 pt-5">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">{c.def.title}</p>
            <h2 className="mt-1 text-[19px] font-semibold tracking-[-0.01em] text-foreground">{head.title}</h2>
            {head.sub && <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{head.sub}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Later" className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="size-4" /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-4">
          {pg.kind === "review" ? (
            <div className="flex flex-col gap-3">
              {pg.items.map((p) => (
                <div key={p.id}>
                  <label className="block">
                    <span className="text-[13px] font-medium text-foreground">{p.title}</span>
                    {/* The short line, not the file (GET-1533): edit it here, read the rest on the right. */}
                    <textarea value={ask.brief(p)} onChange={(e) => ask.setEdit(p, e.target.value)} rows={3} aria-label={`Edit ${p.title}`}
                      className="mt-1.5 w-full resize-y rounded-lg border border-border bg-background px-3 py-2.5 text-[13.5px] leading-relaxed text-foreground outline-none focus:border-foreground/40" />
                  </label>
                  <span className="mt-1 flex items-center gap-2 text-[11.5px] text-muted-foreground">
                    {sourceHost(p) && <span>From {sourceHost(p)}</span>}
                    <button type="button" onClick={() => onFull(p.path)} className="ml-auto underline-offset-2 hover:text-foreground hover:underline">See full file</button>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {pg.items.map((p) => <PickTile key={p.id} p={p} on={ask.isPicked(p)} body={ask.brief(p)}
                  toggle={() => ask.toggle(p)} onEdit={(text) => ask.setEdit(p, text)} onFull={() => onFull(p.path)} />)}
                {ask.added.map((a) => (
                  <li key={a.title} className="flex items-start gap-2.5 rounded-xl border border-foreground/50 bg-background px-3 py-2.5">
                    <span className="mt-0.5 inline-flex size-4 flex-shrink-0 items-center justify-center rounded border border-foreground bg-foreground text-background"><Check className="size-3" strokeWidth={3} aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-medium text-foreground">{a.title}</span>
                      <span className="mt-0.5 block text-[12px] text-muted-foreground">{a.domain ?? "Added by you. The research fills in the rest."}</span>
                    </span>
                    <button type="button" aria-label={`Remove ${a.title}`} onClick={() => ask.unadd(a.title)} className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-hover"><X className="size-3.5" /></button>
                  </li>
                ))}
              </ul>
              {c.def.key === "competitors" ? <AddCompetitor onAdd={ask.add} /> : <WriteYourOwn onAdd={ask.add} />}
            </>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-hairline px-6 py-3.5">
          {ask.page > 0 && (
            <button type="button" onClick={() => ask.setPage(ask.page - 1)} className="inline-flex h-9 items-center gap-1 rounded-[10px] px-2.5 text-[13px] text-muted-foreground hover:bg-hover hover:text-foreground">
              <ArrowLeft className="size-3.5" />Back
            </button>
          )}
          {ask.pages.length > 1 && (
            <span className="flex items-center gap-1.5" aria-label={`Page ${ask.page + 1} of ${ask.pages.length}`}>
              {ask.pages.map((_, i) => <span key={i} className={cn("size-1.5 rounded-full", i === ask.page ? "bg-foreground" : "bg-border")} />)}
            </span>
          )}
          <button type="button" disabled={ask.busy} onClick={() => (last ? void ask.submit() : ask.setPage(ask.page + 1))} className={cn(primary, "ml-auto")}>
            {ask.busy ? <Loader2 className="size-4 animate-spin" /> : !last ? <>Looks right<ArrowRight className="size-4" /></> : pg.kind === "pick" ? `Use selected · ${picked}` : "Looks right"}
          </button>
        </div>
      </div>
    </div>
  );
}

function PickTile({ p, on, body, toggle, onEdit, onFull }: { p: BrainProposal; on: boolean; body: string; toggle: () => void; onEdit: (text: string) => void; onFull: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className={cn("group relative flex flex-col rounded-xl border px-3 py-2.5 transition-colors",
      on ? "border-foreground/50 bg-background" : "border-border/70 bg-transparent")}>
      <button type="button" role="checkbox" aria-checked={on} onClick={toggle} className="flex items-start gap-2.5 pr-6 text-left">
        <span className={cn("mt-0.5 inline-flex size-4 flex-shrink-0 items-center justify-center rounded border",
          on ? "border-foreground bg-foreground text-background" : "border-border bg-background")}>
          {on && <Check className="size-3" strokeWidth={3} aria-hidden />}
        </span>
        <span className={cn("min-w-0 flex-1", !on && "opacity-70")}>
          <span className="block text-[13.5px] font-medium leading-snug text-foreground">{p.title}</span>
          {!editing && body && <span className="mt-0.5 line-clamp-3 block text-[12.5px] leading-relaxed text-ink-2">{body}</span>}
        </span>
      </button>
      {editing && (
        <textarea value={body} onChange={(e) => onEdit(e.target.value)} rows={3} autoFocus aria-label={`Edit ${p.title}`}
          className="mt-2 w-full resize-y rounded-lg border border-border bg-background px-2.5 py-2 text-[12.5px] leading-relaxed text-foreground outline-none focus:border-foreground/40" />
      )}
      <button type="button" onClick={onFull} className="mt-1.5 self-start pl-[26px] text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">See full file</button>
      <button type="button" aria-label={editing ? `Done editing ${p.title}` : `Edit ${p.title}`} onClick={() => setEditing((e) => !e)}
        className="absolute right-1.5 top-1.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground focus:opacity-100 group-hover:opacity-100">
        {editing ? <Check className="size-3.5" /> : <Pencil className="size-3.5" />}
      </button>
    </li>
  );
}

/** "Write your own": a title is enough, the research fills in the rest. */
function WriteYourOwn({ onAdd }: { onAdd: (a: Added) => void }) {
  const [title, setTitle] = useState("");
  const add = (e: React.FormEvent) => { e.preventDefault(); const t = title.trim(); if (t) { onAdd({ title: t }); setTitle(""); } };
  return (
    <form onSubmit={add} className="mt-3 flex items-center gap-2">
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Write your own: a title, like Head of RevOps" aria-label="Write your own persona"
        className="h-9 min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-foreground outline-none focus:border-foreground/40" />
      <button type="submit" disabled={!title.trim()} className="inline-flex h-9 items-center gap-1 rounded-[10px] border border-border px-3 text-[13px] text-foreground hover:bg-hover disabled:opacity-40">
        <Plus className="size-3.5" />Add
      </button>
    </form>
  );
}

/** "Add a competitor": recognised by its website, shown before it's added. A bare name asks for the site. */
function AddCompetitor({ onAdd }: { onAdd: (a: Added) => void }) {
  const [value, setValue] = useState("");
  const match = recogniseCompany(value);
  const add = (e: React.FormEvent) => { e.preventDefault(); if (match) { onAdd({ title: match.name, domain: match.domain }); setValue(""); } };
  return (
    <form onSubmit={add} className="mt-3">
      <div className="flex items-center gap-2">
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Add a competitor: their website, like rival.com" aria-label="Add a competitor"
          className="h-9 min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-foreground outline-none focus:border-foreground/40" />
        <button type="submit" disabled={!match} className="inline-flex h-9 items-center gap-1 rounded-[10px] border border-border px-3 text-[13px] text-foreground hover:bg-hover disabled:opacity-40">
          <Plus className="size-3.5" />Add
        </button>
      </div>
      {value.trim() && (match ? (
        <p className="mt-2 flex items-center gap-2 text-[12.5px] text-ink-2">
          <img src={faviconUrl(match.domain) ?? undefined} alt="" className="size-4 rounded-sm" />
          Found <span className="font-medium text-foreground">{match.name}</span><span className="text-muted-foreground">{match.domain}</span>
        </p>
      ) : (
        <p className="mt-2 text-[12.5px] text-muted-foreground">Type their website so we find the right company.</p>
      ))}
    </form>
  );
}

/** When the research is done: the Brain is ready, the trial starts, no card needed. */
function ReadyModal({ files, missed, onStart, label, onClose }: { files: number; missed: string[]; onStart?: () => void; label: string; onClose: () => void }) {
  const title = missed.length ? "Your GTM Brain is set up" : "Your GTM Brain is ready";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px] animate-in fade-in duration-300" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-[440px] rounded-2xl border border-border/70 bg-card px-7 pb-6 pt-7 text-center shadow-[0_30px_80px_-30px_rgba(0,0,0,0.45)] animate-in zoom-in-95 duration-300">
        <span className="mx-auto inline-flex size-11 items-center justify-center rounded-full bg-positive/15 text-positive"><Check className="size-5" strokeWidth={2.6} /></span>
        <h2 className="mt-4 text-[21px] font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">
          {files > 0 ? `${files} files on what you sell, who buys it and who you're up against. ` : ""}
        </p>
        {missed.length > 0 && <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{missed.join(", ")} didn't finish. You can run the research again from the Brain page.</p>}
        <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">
          You can now connect your sources, so Intelligence can map your team's conversations to your Brain and it keeps learning what wins.
        </p>
        <div className="mt-6 flex flex-col gap-2">
          {onStart && <button type="button" onClick={onStart} className={cn(primary, "h-10 w-full")}>{label === "Continue" ? "Get started" : label}<ArrowRight className="size-4" /></button>}
          <button type="button" onClick={onClose} className="h-9 rounded-[10px] text-[13px] text-muted-foreground hover:bg-hover hover:text-foreground">Look around first</button>
        </div>
      </div>
    </div>
  );
}

/** The website couldn't be opened: say so, and take the right one. */
/** Every research step failed (GET-1733): say so plainly and offer to run it again, never "ready". */
function ResearchFailed({ text, rerun }: { text: string; rerun?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!rerun || busy) return;
    setBusy(true);
    try { await rerun(); } catch { toast.error("Couldn't start the research"); } finally { setBusy(false); }
  };
  return (
    <div className={cn(card, "px-4 py-3.5")} role="alert">
      <p className="flex items-start gap-2 text-[13.5px] leading-relaxed text-foreground"><X className="mt-0.5 size-4 flex-shrink-0 text-destructive" strokeWidth={2.4} aria-hidden />{text}</p>
      {rerun && <button type="button" onClick={go} disabled={busy} className={cn(primary, "mt-3")}>{busy ? <Loader2 className="size-4 animate-spin" /> : null}Run the research again</button>}
    </div>
  );
}

function WebsiteFix({ website, note, retry }: { website: string; note: string | null; retry?: (website: string) => Promise<void> }) {
  const [value, setValue] = useState(website);
  const [busy, setBusy] = useState(false);
  const clean = value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0].toLowerCase();
  const valid = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(clean);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!retry || !valid || busy) return;
    setBusy(true);
    try { await retry(clean); } catch { toast.error("Couldn't save the website"); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className={cn(card, "mt-4 flex flex-col gap-3 border-destructive/40 px-4 py-3")}>
      <div className="flex items-start gap-2 text-[13px]">
        <X className="mt-0.5 size-4 flex-shrink-0 text-destructive" strokeWidth={2.2} aria-hidden />
        <p className="text-foreground">{note ?? `Couldn't open ${website}. Check your website and try again.`}</p>
      </div>
      <div className="flex items-center gap-2">
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="yourcompany.com" aria-label="Website" autoFocus
          className="h-9 min-w-0 flex-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-foreground outline-none focus:border-foreground/40" />
        <button type="submit" disabled={!retry || !valid || busy} className={primary}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : "Try again"}
        </button>
      </div>
    </form>
  );
}

function Steps({ setup, steps, now }: { setup: BrainSetupState | undefined; steps: SetupStep[]; now: number }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const finished = researchFinished(steps);
  const took = elapsed(setup?.run?.created_at, finished && setup?.run?.finished_at ? Date.parse(setup.run.finished_at) : now);
  return (
    <div className="mt-2.5 border-t border-hairline pt-1.5">
      <button type="button" onClick={() => setOpen((f) => !f)} aria-expanded={open}
        className="flex w-full items-center gap-1.5 py-1 text-left text-[12.5px] text-muted-foreground hover:text-foreground">
        <ChevronDown className={cn("size-3.5 transition-transform", !open && "-rotate-90")} />
        {finished ? `Worked through ${steps.length} steps` : `Working through ${steps.length} steps`}
        {took && <span className="ml-auto tabular-nums">{took}</span>}
      </button>
      {open && (
        <ol className="mt-0.5 flex flex-col pb-1">
          {steps.map((s) => <StepRow key={s.id} step={s} webSearch={!!setup?.web_search} />)}
        </ol>
      )}
    </div>
  );
}

function StepRow({ step, webSearch }: { step: SetupStep; webSearch: boolean }) {
  const line = stepLine(step, webSearch);
  const spinning = step.status === "running" || step.status === "waiting";
  const Icon = step.status === "done" ? Check : spinning ? Loader2 : step.status === "needs_agent" ? Bot : step.status === "failed" ? X : Circle;
  return (
    <li className="flex items-start gap-2.5 py-1 pl-0.5">
      <Icon className={cn("mt-0.5 size-3.5 flex-shrink-0", step.status === "done" ? "text-positive" : "text-muted-foreground", spinning && "animate-spin", step.status === "pending" && "opacity-50")}
        strokeWidth={step.status === "done" ? 2.4 : 1.8} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className={cn("text-[12.5px]", step.status === "pending" ? "text-muted-foreground" : "text-foreground")}>{step.label}</p>
        {line && <p className="truncate text-[11.5px] text-muted-foreground">{line}</p>}
      </div>
    </li>
  );
}

/**
 * Where a reply would go, but there's no text box: you only answer what's asked (GET-1504). The live
 * line while the research runs, a button to the open question, and at the end Continue.
 */
function ReplyBar({ setup, asking, onAsk, live, line, onContinue, label }: {
  setup: BrainSetupState | undefined; asking: CardState | null; onAsk: () => void; live: boolean; line: string | null; onContinue?: () => void; label: string;
}) {
  const agentSteps = (setup?.steps ?? []).some((s) => s.status === "needs_agent");
  const copy = async () => { try { await navigator.clipboard.writeText(AGENT_SETUP_PROMPT); toast("Copied. Paste it into your agent."); } catch { toast.error("Couldn't copy"); } };
  const action = !!asking || !!onContinue || agentSteps;
  if (!(live && line) && !action) return null;
  return (
    <div className="border-t border-hairline px-4 pb-3 pt-2.5">
      {live && line && (
        <p aria-live="polite" className={cn("flex items-center gap-2 text-[12.5px] text-muted-foreground", action && "mb-2")}>
          <Loader2 className="size-3.5 flex-shrink-0 animate-spin" aria-hidden />
          <span key={line} className="truncate animate-in fade-in duration-500">{line}</span>
        </p>
      )}
      {asking ? (
        <button type="button" onClick={onAsk} className={cn(primary, "w-full")}>Check {asking.def.title.toLowerCase().replace("icp", "ICP")}<ArrowRight className="size-4" /></button>
      ) : onContinue || agentSteps ? (
        <div className="flex items-center gap-2">
          {agentSteps && (
            <button type="button" onClick={copy} className="inline-flex h-9 items-center gap-1.5 rounded-[10px] px-2.5 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
              <Copy className="size-3.5" />Prompt for your agent
            </button>
          )}
          {onContinue && <button type="button" onClick={onContinue} className={cn(primary, "ml-auto")}>{label}<ArrowRight className="size-4" /></button>}
        </div>
      ) : null}
    </div>
  );
}

/** Floating on the map: the part of the Brain being worked on right now, and what it is doing. */
function WorkingOn({ category, line }: { category: string | null; line: string | null }) {
  if (!category) return null;
  return (
    <div className="pointer-events-none absolute right-4 top-4 z-10 hidden w-[300px] rounded-xl border border-border/70 bg-card/95 px-3.5 py-2.5 shadow-[0_12px_30px_-18px_rgba(20,20,18,0.3)] backdrop-blur md:block">
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Working on</p>
      <p key={category} className="mt-0.5 text-[14px] font-medium text-foreground animate-in fade-in duration-500">{category}</p>
      {line && <p key={line} className="mt-0.5 truncate text-[12px] text-muted-foreground animate-in fade-in duration-500">{line}</p>}
    </div>
  );
}

// ── Right: the Brain's map, the open file, the folders ───────────────────────

function Graph({ overview, company, onPick, paneOpen }: { overview: BrainOverview | undefined; company: string; onPick: (path: string) => void; paneOpen: boolean }) {
  // The Brain's own map (GET-1416) with the research's suggestions grown in. It redraws only when what
  // it holds changes, not on every poll.
  const grown = withSuggestions(overview);
  const shape = mapShape(grown);
  const map = useMemo(() => grown, [shape]); // eslint-disable-line react-hooks/exhaustive-deps -- `shape` is what `grown` holds
  return (
    <div className={cn("absolute inset-y-0 left-0 right-0", paneOpen && "md:right-[412px]")}>
      <BrainMap view="files" overview={map} company={company} hideEmpty
        onPick={(n) => { const path = n.path ?? map.folders.find((f) => f.key === n.folder)?.files[0]?.path; if (path) onPick(path); }} />
    </div>
  );
}

function FilePane({ path, working, proposals, file, onClose }: {
  /** The section being filled while the pane follows the research ("Working on · Personas"), else null. */
  path: string; working: string | null; proposals: BrainProposal[]; file: ReturnType<Source["file"]>; onClose: () => void;
}) {
  const suggestion = proposals[0];
  const title = suggestion?.title || file?.title || path.split("/").pop();
  // The pane shows the title once, and never the "Draft by Root" note (GET-1463).
  const body = readableBody(suggestion?.body ?? file?.body ?? "");
  const urls = (suggestion?.evidence?.sources ?? []).map((s) => s.url).filter(Boolean) as string[];
  if (!urls.length && file?.url) urls.push(file.url);
  return (
    <aside aria-label="File" className="absolute bottom-4 right-4 top-4 hidden w-[380px] flex-col animate-in fade-in slide-in-from-right-2 duration-300 overflow-hidden rounded-xl border border-border/70 bg-card shadow-[0_16px_40px_-20px_rgba(20,20,18,0.25)] md:flex">
      {working && (
        <p className="flex items-center gap-1.5 border-b border-hairline px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" aria-hidden />Working on<span className="font-medium normal-case tracking-normal text-foreground">{working}</span>
        </p>
      )}
      <div className="flex items-start gap-2 px-5 pt-4">
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[11.5px] text-muted-foreground">/{path}</p>
          <h2 className="mt-1 text-[17px] font-semibold leading-snug tracking-[-0.01em] text-foreground">{title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-2">
        {suggestion && <span className="mb-2 inline-flex rounded border border-amber-500/40 px-1.5 py-px text-[11.5px] text-amber-700 dark:text-amber-400">Suggested</span>}
        {file?.loading && !suggestion ? <p className="text-[13px] text-muted-foreground">Loading…</p>
          : body ? <Prose text={body} doc /> : <p className="text-[13px] text-muted-foreground">Nothing here yet.</p>}
        {urls.length > 0 && (
          <ul className="mt-4 flex flex-col gap-1">
            {urls.slice(0, 4).map((u) => (
              <li key={u}><a href={u} target="_blank" rel="noopener noreferrer" className="text-[12px] text-muted-foreground underline-offset-2 hover:underline">{sourceLabel(u)}</a></li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

/** Where a find came from: a repo file by name, a Notion page or Google Doc by what it is, else its address (GET-1518). */
function sourceHost(p: BrainProposal): string | null {
  const u = p.evidence?.sources?.find((s) => s.url)?.url;
  return u ? sourceLabel(u) : null;
}
