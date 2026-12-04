// One in-app workflow (GET-1438): /workflows/:id for a workflow built here.
//
// The page saves as you go. Top right: whether it is saved, Test (run it now) and a menu. Then the name
// and a short summary, the status, visibility and owner, and the sections: Triggers,
// Instructions (with the model), Channels, Run history (with what each run cost) and Advanced (Brain).
// A run reads with the owner's access and writes its output as a page.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { ChevronRight, Loader2, MoreHorizontal, Play, Plus, X } from "lucide-react";
import { useTopBarActionsSlot, useTopBarCrumbs } from "@/components/shell/topBar";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dot } from "@/components/WorkflowsList";
import { Prose } from "@/components/AgentMarkdown";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { pageHref } from "@/lib/pageLinks";
import { cn } from "@/lib/utils";
import {
  MODEL_LOGO, RUN_STATUS, SHARE_CONFIRM, TRIGGER_WORD, durationWords, isTime, tokens, triggerWords, usd,
  type TeamRun, type TeamWorkflowDetail, type Trigger, type Visibility,
} from "./teamWorkflows";
import { useTeamModels, useTeamWorkflow } from "./useTeamWorkflows";

type Save = "saved" | "saving" | "error";
type Patch = Record<string, unknown>;

const SECTION = "border-t border-hairline px-8 py-6";
const H2 = "mb-3 text-[14px] font-medium text-foreground";
const SOON_TRIGGERS = ["After a call", "Deal won or lost", "Before a meeting", "New email from an account"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

const tone = (s: string): "ok" | "failing" | "running" | "none" => (s === "ok" ? "ok" : s === "error" ? "failing" : s === "running" ? "running" : "none");

function Chip({ children, onClick, title }: { children: React.ReactNode; onClick?: () => void; title?: string }) {
  const cls = "inline-flex h-6 items-center gap-1.5 rounded-[6px] border border-border/80 px-2 text-[12px] text-ink-2";
  return onClick ? <button type="button" title={title} onClick={onClick} className={cn(cls, "hover:bg-hover hover:text-foreground")}>{children}</button> : <span title={title} className={cls}>{children}</span>;
}

function ScheduleEditor({ t, disabled, onChange, onRemove }: { t: Trigger; disabled: boolean; onChange: (t: Trigger) => void; onRemove: () => void }) {
  const [at, setAt] = useState(t.at ?? "08:00");
  useEffect(() => setAt(t.at ?? "08:00"), [t.at]);
  const sel = "h-8 rounded-md border border-input bg-card px-2 text-[13px] text-foreground disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-[13px]">
      <span className="text-foreground">Schedule</span>
      <select aria-label="How often" className={sel} disabled={disabled} value={t.frequency ?? "daily"} onChange={e => onChange({ ...t, frequency: e.target.value })}>
        <option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option>
      </select>
      {t.frequency === "weekly" && (
        <select aria-label="Day" className={sel} disabled={disabled} value={t.day_of_week ?? 1} onChange={e => onChange({ ...t, day_of_week: Number(e.target.value) })}>
          {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
        </select>
      )}
      {t.frequency === "monthly" && (
        <select aria-label="Day of month" className={sel} disabled={disabled} value={t.day_of_month ?? 1} onChange={e => onChange({ ...t, day_of_month: Number(e.target.value) })}>
          {Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>Day {i + 1}</option>)}
        </select>
      )}
      <span className="text-muted-foreground">at</span>
      <input aria-label="Time" type="time" className={sel} disabled={disabled} value={at} onChange={e => setAt(e.target.value)} onBlur={() => isTime(at) && at !== t.at && onChange({ ...t, at })} />
      <span className="text-muted-foreground">{t.timezone}</span>
      <span className="flex-1" />
      <span className="text-[12px] text-muted-foreground">{triggerWords(t)}</span>
      {!disabled && <button type="button" aria-label="Remove trigger" onClick={onRemove} className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3.5 w-3.5" /></button>}
    </div>
  );
}

function ModelPicker({ value, disabled, onChange }: { value: string | null; disabled: boolean; onChange: (id: string) => void }) {
  const models = useTeamModels();
  const current = models.find(m => m.id === value) ?? models.find(m => m.default) ?? null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" aria-label="Model" className="inline-flex h-8 min-w-[176px] items-center gap-2 rounded-md border border-input bg-card px-2.5 text-[13px] text-foreground hover:bg-hover disabled:opacity-60">
          {current && MODEL_LOGO[current.logo] && <img src={MODEL_LOGO[current.logo]} alt="" className="size-4 rounded-[4px] bg-white object-contain" />}
          <span className="truncate">{current?.label ?? "Model"}</span>
          <ChevronRight className="ml-auto h-3.5 w-3.5 rotate-90 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[220px]">
        <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">Open models</DropdownMenuLabel>
        {models.map(m => (
          <DropdownMenuItem key={m.id} onSelect={() => onChange(m.id)} className="gap-2">
            {MODEL_LOGO[m.logo] && <img src={MODEL_LOGO[m.logo]} alt="" className="size-4 rounded-[4px] bg-white object-contain" />}
            <span className="flex-1">{m.label}</span>
            <span className="text-[11.5px] text-muted-foreground">{m.vendor}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RunHistory({ runs, onOpen }: { runs: TeamRun[]; onOpen: (r: TeamRun) => void }) {
  if (!runs.length) return <p className="text-[13px] text-muted-foreground">No runs yet. Hit Test to try this play.</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <table className="w-full text-[13px]">
        <thead className="bg-muted/40 text-left text-[12px] text-muted-foreground">
          <tr><th className="px-3 py-2 font-normal">Time</th><th className="px-3 py-2 font-normal">Trigger</th><th className="px-3 py-2 font-normal">Status</th><th className="px-3 py-2 font-normal">Duration</th><th className="px-3 py-2 font-normal">Usage</th><th className="px-3 py-2 font-normal"><span className="sr-only">Output</span></th></tr>
        </thead>
        <tbody>
          {runs.map(r => (
            <tr key={r.id} className="border-t border-hairline align-top">
              <td className="whitespace-nowrap px-3 py-2 text-ink-2">{format(new Date(r.started_at), "d MMM, HH:mm")}</td>
              <td className="px-3 py-2 text-ink-2">{TRIGGER_WORD[r.trigger ?? ""] ?? "Run"}</td>
              <td className="px-3 py-2">
                <span className="inline-flex items-center gap-1.5 text-ink-2"><Dot tone={tone(r.status)} />{RUN_STATUS[r.status] ?? r.status}</span>
                {r.error && <span className="mt-0.5 block max-w-[320px] text-[12px] text-muted-foreground">{r.error}</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-2">{durationWords(r)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ink-2" title={r.usage ? `${r.usage.input_tokens} in, ${r.usage.output_tokens} out` : undefined}>
                {r.usage ? <>{usd(r.usage.billable_usd)} <span className="text-muted-foreground">· {tokens(r.usage.input_tokens + r.usage.output_tokens)} tokens</span></> : <span className="text-muted-foreground">None</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-right">
                {r.output === "page" && r.document_id ? <Link to={pageHref(r.document_id)} className="text-foreground underline-offset-2 hover:underline">Open</Link>
                  : r.output === "private" ? <button type="button" onClick={() => onOpen(r)} className="text-foreground underline-offset-2 hover:underline">Open</button>
                  : r.output === "hidden" ? <span className="text-[12px] text-muted-foreground">Private</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TeamWorkflowEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const { w, setW, reload, call } = useTeamWorkflow(id);
  const [save, setSave] = useState<Save>("saved");
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [confirmShare, setConfirmShare] = useState(false);
  const [output, setOutput] = useState<{ title: string | null; headline: string | null; markdown: string } | null>(null);
  const [draft, setDraft] = useState({ name: "", description: "", instructions: "", identity: "" });
  const pending = useRef<Patch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedId = useRef<string | null>(null);

  useEffect(() => {
    if (w && loadedId.current !== w.id) {
      loadedId.current = w.id;
      setDraft({ name: w.name, description: w.description ?? "", instructions: w.instructions ?? "", identity: w.channels.slack.identity_name ?? "" });
    }
  }, [w]);

  const flush = useCallback(async () => {
    const body = pending.current; pending.current = {};
    if (!Object.keys(body).length) return;
    setSave("saving");
    const r = await call<Partial<TeamWorkflowDetail>>(`/${id}`, { method: "PATCH", body: JSON.stringify(body) }).catch(() => null);
    if (!r?.ok) { setSave("error"); setError(r?.body?.message ?? "Could not save."); return; }
    setSave("saved"); setError(null);
    setW(cur => (cur ? { ...cur, ...r.body, instructions: cur.instructions, channels: cur.channels, memory: cur.memory, brain: cur.brain, runs: cur.runs } : cur));
  }, [call, id, setW]);

  const patch = (p: Patch, wait = 700) => {
    const cur = pending.current as { channels?: { slack?: Patch }; memory?: Patch };
    const next = p as { channels?: { slack?: Patch }; memory?: Patch; brain?: Patch };
    pending.current = {
      ...pending.current, ...p,
      ...(next.channels ? { channels: { slack: { ...cur.channels?.slack, ...next.channels.slack } } } : {}),
      ...(next.memory ? { memory: { ...cur.memory, ...next.memory } } : {}),
    };
    setSave("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), wait);
  };
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); void flush(); } }, [flush]);

  // A run in flight: look again every two seconds until it ends.
  const running = w?.runs?.some(r => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [running, reload]);

  useTopBarCrumbs(w ? [{ label: "Plays", href: "/workflows" }, { label: w.name }] : null);
  const actionsSlot = useTopBarActionsSlot();

  if (w === undefined) return <div className="py-16 text-center text-[13px] text-muted-foreground">Loading…</div>;
  if (w === null) return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
      This play is gone.
      <button onClick={() => navigate("/workflows")} className="text-foreground underline-offset-2 hover:underline">Back to Plays</button>
    </div>
  );

  const ro = !w.can_edit;
  const test = async () => {
    if (timer.current) { clearTimeout(timer.current); await flush(); }
    setTesting(true); setError(null);
    const r = await call<{ run_id: string; message?: string }>(`/${id}/test`, { method: "POST", body: "{}" }).catch(() => null);
    setTesting(false);
    if (!r?.ok) setError(r?.body?.message ?? "Could not start a run.");
    await reload();
  };
  const setLive = async (live: boolean) => {
    setSave("saving");
    const r = await call<Partial<TeamWorkflowDetail>>(`/${id}`, { method: "PATCH", body: JSON.stringify({ live }) });
    if (!r.ok) { setSave("error"); setError(r.body.message ?? "Could not change it."); return; }
    setSave("saved"); setError(null); await reload();
  };
  const remove = async () => {
    const r = await call(`/${id}`, { method: "DELETE" });
    if (r.ok) navigate("/workflows"); else setError(r.body.message ?? "Could not delete it.");
  };
  const duplicate = async () => {
    const r = await call<{ id: string }>(`/${id}/duplicate`, { method: "POST", body: "{}" });
    if (r.ok) navigate(`/workflows/${r.body.id}`); else setError(r.body.message ?? "Could not duplicate it.");
  };
  const setTrigger = async (t: Partial<Trigger> & { kind: string }) => {
    const r = await call<Partial<TeamWorkflowDetail>>(`/${id}`, { method: "PATCH", body: JSON.stringify({ trigger: t }) });
    if (!r.ok) { setError(r.body.message ?? r.body.error ?? "Could not change the trigger."); return; }
    setError(null); await reload();
  };
  const setChannels = (slack: Partial<TeamWorkflowDetail["channels"]["slack"]>) => {
    setW(cur => (cur ? { ...cur, channels: { slack: { ...cur.channels.slack, ...slack } } } : cur));
    patch({ channels: { slack } }, 0);
  };
  const setBrain = (on: boolean) => { setW(cur => (cur ? { ...cur, brain: { on } } : cur)); patch({ brain: { on } }, 0); };
  const onAvatar = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 140_000) { setError("Pick an image under 140 KB."); return; }
    const reader = new FileReader();
    reader.onload = () => setChannels({ avatar: String(reader.result) });
    reader.readAsDataURL(file);
  };

  const setVisibility = async (v: Visibility) => {
    setSave("saving");
    const r = await call<Partial<TeamWorkflowDetail>>(`/${id}`, { method: "PATCH", body: JSON.stringify({ visibility: v }) });
    if (!r.ok) { setSave("error"); setError(r.body.message ?? "Could not change who sees it."); return; }
    setSave("saved"); setError(null); await reload();
  };
  const toggleVisibility = () => (w.visibility === "personal" ? setConfirmShare(true) : void setVisibility("personal"));
  const openOutput = async (run: TeamRun) => {
    const r = await call<{ title: string | null; headline: string | null; markdown: string }>(`/${id}/runs/${run.id}/output`);
    if (r.ok) setOutput(r.body); else setError(r.body.message ?? "Could not open it.");
  };

  const saveWord = save === "saving" ? "Saving…" : save === "error" ? "Not saved" : "Saved";
  const actions = (
    <span className="flex items-center gap-2">
      <span className={cn("text-[12.5px]", save === "error" ? "text-risk" : "text-muted-foreground")} aria-live="polite">{saveWord}</span>
      {!ro && (
        <Button size="sm" onClick={() => void test()} disabled={testing || running}>
          {testing || running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3 w-3 fill-current" />}Test
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="More" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><MoreHorizontal className="h-4 w-4" /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void duplicate()}>Duplicate</DropdownMenuItem>
          {!ro && <DropdownMenuItem onSelect={() => void setLive(!w.enabled)}>{w.enabled ? "Pause" : "Make live"}</DropdownMenuItem>}
          {!ro && <DropdownMenuSeparator />}
          {!ro && <DropdownMenuItem className="text-risk focus:text-risk" onSelect={() => void remove()}>Delete</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );

  const slack = w.channels.slack;
  return (
    <div className="h-full overflow-y-auto bg-background">
      {actionsSlot ? createPortal(actions, actionsSlot) : (
        <div className="flex h-12 items-center gap-2 border-b border-hairline px-4 text-[13px]">
          <Link to="/workflows" className="text-muted-foreground/70 hover:text-foreground">Workflows</Link>
          <span className="text-muted-foreground/30">/</span><span className="truncate text-foreground">{w.name}</span>
          <span className="flex-1" />{actions}
        </div>
      )}
      <div className="mx-auto max-w-[880px] pb-16">
        <header className="px-8 pb-6 pt-8">
          <input aria-label="Name" value={draft.name} readOnly={ro} maxLength={120}
            onChange={e => { setDraft(d => ({ ...d, name: e.target.value })); if (e.target.value.trim()) patch({ name: e.target.value }); }}
            className="w-full bg-transparent text-[22px] font-medium tracking-[-0.01em] text-foreground outline-none placeholder:text-muted-foreground" />
          <input aria-label="Summary" value={draft.description} readOnly={ro} maxLength={500} placeholder="Add a short summary"
            onChange={e => { setDraft(d => ({ ...d, description: e.target.value })); patch({ description: e.target.value }); }}
            className="mt-1 w-full bg-transparent text-[13.5px] text-ink-2 outline-none placeholder:text-muted-foreground/70" />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Chip onClick={ro ? undefined : () => void setLive(!w.enabled)} title={ro ? undefined : w.enabled ? "Pause it" : "Make it live"}>
              <Dot tone={w.enabled ? "ok" : "none"} />{w.enabled ? "Live" : "Draft"}
            </Chip>
            <Chip onClick={ro ? undefined : toggleVisibility} title={ro ? undefined : w.visibility === "company" ? "Make it personal" : "Share it with the workspace"}>
              {w.visibility === "company" ? "Company" : "Personal"}
            </Chip>
            <Chip>Owner: {w.owner?.name ?? "Workspace"}</Chip>
          </div>
        </header>

        {error && <p className="px-8 pb-4 text-[12.5px] text-risk">{error}</p>}

        <section className={SECTION} aria-labelledby="wf-triggers">
          <h2 id="wf-triggers" className={H2}>Triggers</h2>
          {w.trigger.kind === "clock" ? (
            <ScheduleEditor t={w.trigger} disabled={ro} onChange={t => void setTrigger({ ...t, kind: "clock" })} onRemove={() => void setTrigger({ kind: "manual" })} />
          ) : (
            <div className="flex items-center gap-3 rounded-lg border border-dashed border-border px-3 py-3 text-[13px]">
              <span className="text-muted-foreground">This play only runs when you test it.</span>
              <span className="flex-1" />
              {!ro && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline"><Plus className="h-3.5 w-3.5" />Add trigger</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-[230px]">
                    <DropdownMenuItem onSelect={() => void setTrigger({ kind: "clock", frequency: "weekly", at: "08:00", day_of_week: 1, timezone: localZone() })}>Schedule</DropdownMenuItem>
                    {SOON_TRIGGERS.map(s => (
                      <DropdownMenuItem key={s} disabled className="justify-between">{s}<span className="text-[11.5px] text-muted-foreground">Soon</span></DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
        </section>

        <section className={SECTION} aria-labelledby="wf-instructions">
          <div className="mb-3 flex items-center gap-3">
            <h2 id="wf-instructions" className="text-[14px] font-medium text-foreground">Instructions</h2>
            <span className="flex-1" />
            <ModelPicker value={w.model?.id ?? null} disabled={ro} onChange={m => { setW(cur => (cur ? { ...cur, model: cur.model ? { ...cur.model, id: m } : null } : cur)); patch({ model: m }, 0); }} />
          </div>
          <textarea aria-label="Instructions" value={draft.instructions} readOnly={ro} rows={10}
            onChange={e => { setDraft(d => ({ ...d, instructions: e.target.value })); patch({ instructions: e.target.value }); }}
            placeholder={"What should it do? For example: Every Monday, list the deals that moved stage last week, what the buyer said on the latest call, and the next step. Group by owner."}
            className="w-full resize-y rounded-lg border border-input bg-card px-3.5 py-3 text-[13.5px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-foreground/40" />
          <p className="mt-2 text-[12px] text-muted-foreground">It reads your accounts, calls, emails and Brain with the owner's access. {w.visibility === "personal" ? "What it writes is private to the owner." : "What it writes is saved as a page the workspace can read."}</p>
        </section>

        <section className={SECTION} aria-labelledby="wf-channels">
          <h2 id="wf-channels" className={H2}>Channels</h2>
          <div className="rounded-lg border border-border">
            <div className="flex items-center gap-3 px-3.5 py-3">
              <img src="/provider-logos/slack.svg" alt="" className="size-5" />
              <span className="text-[13px] text-foreground">Slack</span>
              <span className="text-[12px] text-muted-foreground">Posts each run's output to a Slack channel</span>
              <span className="flex-1" />
              <Switch checked={slack.on} disabled={ro || (!slack.connected && !slack.on)} onCheckedChange={on => setChannels({ on })} aria-label="Slack" />
            </div>
            {!slack.connected && !slack.on && (
              <p className="border-t border-hairline px-3.5 py-2.5 text-[12.5px] text-muted-foreground">
                Slack isn't connected. <Link to="/settings?section=company-sources" className="text-foreground underline-offset-2 hover:underline">Connect it in Integrations</Link> to turn this on.
              </p>
            )}
            {slack.on && (
              <div className="flex flex-wrap items-center gap-3 border-t border-hairline px-3.5 py-3 text-[13px]">
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">Identity</span>
                  <Input className="h-8 w-[200px]" value={draft.identity} readOnly={ro} placeholder="Root" maxLength={80}
                    onChange={e => { setDraft(d => ({ ...d, identity: e.target.value })); setW(cur => (cur ? { ...cur, channels: { slack: { ...cur.channels.slack, identity_name: e.target.value } } } : cur)); patch({ channels: { slack: { identity_name: e.target.value } } }); }} />
                </label>
                <label className={cn("flex items-center gap-2", !ro && "cursor-pointer")}>
                  {slack.avatar ? <img src={slack.avatar} alt="" className="size-8 rounded-md object-cover" /> : <span className="flex size-8 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground"><Plus className="h-3.5 w-3.5" /></span>}
                  <span className="text-muted-foreground">Avatar</span>
                  {!ro && <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={e => onAvatar(e.target.files?.[0])} />}
                </label>
                <p className="w-full text-[12px] text-muted-foreground">
                  {slack.connected ? "Saved. Posting to Slack is not on yet." : "Connect Slack from the workspace Slack connection."}
                </p>
              </div>
            )}
          </div>
        </section>

        <section className={SECTION} aria-labelledby="wf-runs">
          <h2 id="wf-runs" className={H2}>Run history</h2>
          <RunHistory runs={w.runs} onOpen={r => void openOutput(r)} />
        </section>

        <section className={SECTION}>
          <button type="button" onClick={() => setAdvanced(a => !a)} aria-expanded={advanced} className="flex items-center gap-1.5 text-[14px] font-medium text-foreground">
            <ChevronRight className={cn("h-4 w-4 text-muted-foreground transition-transform", advanced && "rotate-90")} />Advanced
          </button>
          {advanced && (
            <div className="mt-3 rounded-lg border border-border">
              <div className="flex items-center gap-3 px-3.5 py-3">
                <span className="text-[13px] text-foreground">Brain</span>
                <span className="text-[12px] text-muted-foreground">Reads your Brain and suggests updates you accept there</span>
                <span className="flex-1" />
                <Switch checked={w.brain?.on !== false} disabled={ro} onCheckedChange={setBrain} aria-label="Brain" />
              </div>
            </div>
          )}
        </section>
      </div>
      <Dialog open={confirmShare} onOpenChange={setConfirmShare}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader><DialogTitle>Share with the workspace?</DialogTitle></DialogHeader>
          <p className="text-[13px] text-ink-2">{SHARE_CONFIRM}.</p>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setConfirmShare(false)}>Cancel</Button>
            <Button size="sm" onClick={() => { setConfirmShare(false); void setVisibility("company"); }}>Share</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!output} onOpenChange={o => !o && setOutput(null)}>
        <DialogContent className="max-h-[80vh] max-w-[720px] overflow-y-auto">
          <DialogHeader><DialogTitle>{output?.headline ?? output?.title ?? "Output"}</DialogTitle></DialogHeader>
          <p className="-mt-2 text-[12px] text-muted-foreground">Private to you</p>
          {output && <Prose text={output.markdown} doc />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
