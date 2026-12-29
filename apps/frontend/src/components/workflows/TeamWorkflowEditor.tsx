// One operational workflow (/workflows/:id, GET-1438, GET-1946, GET-1948):
// Aligned to the minimalistic Inbox detail view and T3/Buzz floating right card:
//   - Left main canvas: ultra-minimalistic title + summary header, top tabs (Configuration | History),
//     spacious Instructions editor on Configuration, and clean dot-free Run History table on History.
//   - Right sticky T3/Buzz-style floating card: Test/Status/Visibility card + collapsible dropdowns
//     for Trigger, Agent, Destinations (Email, Webhook), and Connectors (Linear with inline API-key connect, Slack).
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { format } from "date-fns";
import {
  Brain,
  ChevronDown,
  Clock,
  Cpu,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MoreHorizontal,
  Play,
  Plug,
  Plus,
  Send,
  Users,
  Webhook,
  Zap,
} from "lucide-react";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { useApiTopBar } from "@/components/shell/ApiTopBar";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Prose } from "@/components/AgentMarkdown";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { UserAvatar } from "@/components/ui/character-avatar";
import { cn } from "@/lib/utils";
import {
  CALL_TOPIC_LABELS, MODEL_LOGO, RUN_STATUS, SHARE_CONFIRM, TRIGGER_WORD, durationWords, isTime, parseEmailList, tokens, triggerWords, usd,
  type CallScope, type CallTopic, type EmailChannel, type LinearChannel, type LinearMode, type TeamRun, type TeamWorkflowDetail, type Trigger, type Visibility, type WebhookChannel,
} from "./teamWorkflows";
import { useTeamModels, useTeamWorkflow } from "./useTeamWorkflows";

type Save = "saved" | "saving" | "error";
type Patch = Record<string, unknown>;
type WorkflowTab = "configuration" | "history";
type RightSection = "trigger" | "agent" | "destinations" | "connectors";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const CALL_TOPIC_LIST: CallTopic[] = ["product_dev", "gtm", "customer", "hiring", "ops", "general"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

function RunStatusPill({ status }: { status: string }) {
  const label = RUN_STATUS[status] ?? status;
  const cls =
    status === "ok"
      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
      : status === "error"
        ? "bg-destructive/10 text-destructive"
        : status === "running"
          ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
          : "bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex items-center rounded-md px-2 py-0.5 text-[11.5px] font-medium", cls)}>
      {label}
    </span>
  );
}

function ModelPicker({ value, disabled, onChange }: { value: string | null; disabled: boolean; onChange: (id: string) => void }) {
  const models = useTeamModels();
  const current = models.find((m) => m.id === value) ?? models.find((m) => m.default) ?? null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label="Model"
          className="inline-flex h-7 min-w-0 max-w-[164px] items-center gap-1.5 rounded-md border border-hairline bg-background px-2 text-[12px] text-foreground transition-colors hover:bg-hover disabled:opacity-60"
        >
          {current?.logo && MODEL_LOGO[current.logo] && (
            <img src={MODEL_LOGO[current.logo]} alt="" className="size-3.5 shrink-0 rounded-[3px] bg-white object-contain" />
          )}
          <span className="truncate">{current?.label ?? "Model"}</span>
          <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[240px]">
        <DropdownMenuLabel className="text-[11.5px] font-normal text-muted-foreground">Models</DropdownMenuLabel>
        {models.map((m) => (
          <DropdownMenuItem key={m.id} disabled={m.configured === false} onSelect={() => onChange(m.id)} className="gap-2 text-[12.5px]">
            {m.logo && MODEL_LOGO[m.logo] && <img src={MODEL_LOGO[m.logo]} alt="" className="size-4 rounded-[4px] bg-white object-contain" />}
            <span className="flex-1 truncate">{m.label}</span>
            <span className="text-[11px] text-muted-foreground">{m.configured === false ? "Not set" : m.vendor}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RunHistoryTable({ runs, onOpen }: { runs: TeamRun[]; onOpen: (r: TeamRun) => void }) {
  if (!runs.length) {
    return (
      <div className="rounded-xl border border-hairline bg-card/60 px-6 py-10 text-center">
        <p className="text-[13px] font-medium text-foreground">No runs yet</p>
        <p className="mt-1 text-[12px] text-muted-foreground">
          Run a test to inspect execution status and outputs.
        </p>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-hairline bg-card">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead>
            <tr className="border-b border-hairline text-[11px] text-muted-foreground">
              <th className="px-3.5 py-2 font-normal">Run</th>
              <th className="px-3 py-2 font-normal">Status</th>
              <th className="px-3 py-2 font-normal">Delivered</th>
              <th className="px-3 py-2 font-normal">Cost</th>
              <th className="px-3 py-2 font-normal">Time</th>
              <th className="px-3.5 py-2 text-right font-normal"><span className="sr-only">Output</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {runs.map((r) => {
              const emailOk = r.deliveries?.email?.ok;
              const webhookOk = r.deliveries?.webhook?.ok;
              const triggerLabel = TRIGGER_WORD[r.trigger ?? ""] ?? (r.trigger === "call_ended" ? "After call" : "Manual run");
              const shortErr = r.error ? r.error.replace(/\s+/g, " ").trim().slice(0, 88) : null;
              return (
                <tr key={r.id} className="transition-colors hover:bg-hover/35">
                  <td className="max-w-[260px] px-3.5 py-2.5">
                    <div className="truncate font-medium text-foreground">{triggerLabel}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                      <span>{format(new Date(r.started_at), "d MMM, HH:mm")}</span>
                      {durationWords(r) && <span>· {durationWords(r)}</span>}
                      {shortErr && <span className="truncate text-destructive/80">· {shortErr}</span>}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    <RunStatusPill status={r.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    {emailOk || webhookOk ? (
                      <div className="flex items-center gap-1.5">
                        {emailOk && (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-foreground/80" title="Email sent">
                            <Mail className="size-3 text-muted-foreground" /> Email
                          </span>
                        )}
                        {webhookOk && (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-foreground/80" title="Webhook sent">
                            <Webhook className="size-3 text-muted-foreground" /> {r.deliveries?.webhook?.status ?? "OK"}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground/45">—</span>
                    )}
                  </td>
                  <td
                    className="whitespace-nowrap px-3 py-2.5 tabular-nums text-foreground/75"
                    title={r.usage ? `${r.usage.input_tokens.toLocaleString()} in, ${r.usage.output_tokens.toLocaleString()} out` : undefined}
                  >
                    {r.usage ? usd(r.usage.billable_usd) : <span className="text-muted-foreground/45">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-muted-foreground">
                    {r.usage ? tokens(r.usage.input_tokens + r.usage.output_tokens) : "—"}
                  </td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                    {r.output === "page" && r.document_id ? (
                      <Link
                        to={`/inbox?page=${encodeURIComponent(r.document_id)}`}
                        className="text-[12px] font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        Open
                      </Link>
                    ) : r.output === "private" ? (
                      <button
                        type="button"
                        onClick={() => onOpen(r)}
                        className="text-[12px] font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        Open
                      </button>
                    ) : r.output === "hidden" ? (
                      <span className="text-[11.5px] text-muted-foreground">Private</span>
                    ) : (
                      <span className="text-muted-foreground/40">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TeamWorkflowEditor({ id, embedded = false, onChanged }: { id: string; embedded?: boolean; onChanged?: () => void }) {
  const navigate = useNavigate();
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const { w, setW, reload, call } = useTeamWorkflow(id);
  const [tab, setTab] = useState<WorkflowTab>("configuration");
  const [openSection, setOpenSection] = useState<RightSection | null>("trigger");
  const [save, setSave] = useState<Save>("saved");
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [confirmShare, setConfirmShare] = useState(false);
  const [output, setOutput] = useState<{ title: string | null; headline: string | null; markdown: string } | null>(null);
  const [draft, setDraft] = useState({ name: "", description: "", instructions: "", identity: "", emailTo: "", webhookUrl: "" });
  const [linearApiKey, setLinearApiKey] = useState("");
  const [connectingLinear, setConnectingLinear] = useState(false);
  const [linearMsg, setLinearMsg] = useState<string | null>(null);
  const [scheduleAt, setScheduleAt] = useState("08:00");
  const pending = useRef<Patch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedId = useRef<string | null>(null);

  useEffect(() => {
    if (w && loadedId.current !== w.id) {
      loadedId.current = w.id;
      setDraft({
        name: w.name,
        description: w.description ?? "",
        instructions: w.instructions ?? "",
        identity: w.channels.slack.identity_name ?? "",
        emailTo: (w.channels.email?.to ?? []).join(", "),
        webhookUrl: w.channels.webhook?.url ?? "",
      });
      setScheduleAt(w.trigger.at ?? "08:00");
    }
  }, [w]);

  const inFlight = useRef(false);
  const flush = useCallback(async () => {
    if (inFlight.current) return;
    const body = pending.current; pending.current = {};
    if (!Object.keys(body).length) return;
    inFlight.current = true;
    setSave("saving");
    try {
      const r = await call<Partial<TeamWorkflowDetail>>(`/${id}`, { method: "PATCH", body: JSON.stringify(body) }).catch(() => null);
      if (!r?.ok) {
        setSave("error");
        setError(r?.body?.message ?? "Could not save.");
        await reload();
        return;
      }
      setSave("saved"); setError(null);
      setW((cur) => (cur ? { ...cur, ...r.body, instructions: cur.instructions, channels: cur.channels, memory: cur.memory, brain: cur.brain, runs: cur.runs } : cur));
    } finally {
      inFlight.current = false;
      if (Object.keys(pending.current).length) void flush();
    }
  }, [call, id, reload, setW]);

  const patch = (p: Patch, wait = 700) => {
    const cur = pending.current as { channels?: { slack?: Patch; linear?: Patch; email?: Patch; webhook?: Patch }; memory?: Patch };
    const next = p as { channels?: { slack?: Patch; linear?: Patch; email?: Patch; webhook?: Patch }; memory?: Patch; brain?: Patch };
    pending.current = {
      ...pending.current, ...p,
      ...(next.channels ? {
        channels: {
          ...(cur.channels ?? {}),
          ...(next.channels.slack ? { slack: { ...cur.channels?.slack, ...next.channels.slack } } : {}),
          ...(next.channels.linear ? { linear: { ...cur.channels?.linear, ...next.channels.linear } } : {}),
          ...(next.channels.email ? { email: { ...cur.channels?.email, ...next.channels.email } } : {}),
          ...(next.channels.webhook ? { webhook: { ...cur.channels?.webhook, ...next.channels.webhook } } : {}),
        },
      } : {}),
      ...(next.memory ? { memory: { ...cur.memory, ...next.memory } } : {}),
    };
    setSave("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), wait);
  };
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); void flush(); } }, [flush]);

  const running = w?.runs?.some((r) => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [running, reload]);

  useTopBarCrumbs(!embedded && w ? [{ label: "Workflows", href: "/workflows" }, { label: w.name }] : null);
  useApiTopBar(w ? { title: w.name, parent: { label: "Workflows", href: "/workflows" } } : {});

  if (w === undefined) return <div className="py-16 text-center text-[13px] text-muted-foreground">Loading…</div>;
  if (w === null) return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
      This workflow is gone.
      <button onClick={() => navigate("/workflows")} className="text-foreground underline-offset-2 hover:underline">Back to Workflows</button>
    </div>
  );

  const ro = !w.can_edit;
  const slack = w.channels.slack;
  const linear: LinearChannel = w.channels.linear ?? { on: false, mode: "product_dev", create_issues: false, team_id: null, connected: false, teams: [] };
  const email: EmailChannel = w.channels.email ?? { on: false, to: [], configured: true };
  const webhook: WebhookChannel = w.channels.webhook ?? { on: false, url: null };

  const test = async () => {
    if (timer.current) { clearTimeout(timer.current); await flush(); }
    setTesting(true); setError(null);
    const r = await call<{ run_id: string; message?: string }>(`/${id}/test`, { method: "POST", body: "{}" }).catch(() => null);
    setTesting(false);
    if (!r?.ok) setError(r?.body?.message ?? "Could not start a run.");
    else setTab("history");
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
  const setChannels = (slackPatch: Partial<TeamWorkflowDetail["channels"]["slack"]>) => {
    setW((cur) => (cur ? { ...cur, channels: { ...cur.channels, slack: { ...cur.channels.slack, ...slackPatch } } } : cur));
    patch({ channels: { slack: slackPatch } }, 0);
  };
  const setLinear = (linearPatch: Partial<LinearChannel>) => {
    setW((cur) => {
      if (!cur) return cur;
      const prev: LinearChannel = cur.channels.linear ?? { on: false, mode: "product_dev", create_issues: false, team_id: null, connected: false, teams: [] };
      return { ...cur, channels: { ...cur.channels, linear: { ...prev, ...linearPatch } } };
    });
    patch({ channels: { linear: linearPatch } }, 0);
  };
  const setEmail = (emailPatch: Partial<EmailChannel>, wait = 0) => {
    setW((cur) => {
      if (!cur) return cur;
      const prev: EmailChannel = cur.channels.email ?? { on: false, to: [], configured: true };
      return { ...cur, channels: { ...cur.channels, email: { ...prev, ...emailPatch } } };
    });
    patch({ channels: { email: emailPatch } }, wait);
  };
  const setWebhook = (webhookPatch: Partial<WebhookChannel>, wait = 0) => {
    setW((cur) => {
      if (!cur) return cur;
      const prev: WebhookChannel = cur.channels.webhook ?? { on: false, url: null };
      return { ...cur, channels: { ...cur.channels, webhook: { ...prev, ...webhookPatch } } };
    });
    patch({ channels: { webhook: webhookPatch } }, wait);
  };
  const setBrain = (on: boolean) => {
    setW((cur) => (cur ? { ...cur, brain: { on } } : cur));
    patch({ brain: { on } }, 0);
  };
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
    if (v !== w.visibility) {
      setDraft((d) => ({ ...d, emailTo: "", webhookUrl: "" }));
    }
    setSave("saved"); setError(null); await reload();
  };
  const toggleVisibility = () => (w.visibility === "personal" ? setConfirmShare(true) : void setVisibility("personal"));
  const openOutput = async (run: TeamRun) => {
    const r = await call<{ title: string | null; headline: string | null; markdown: string }>(`/${id}/runs/${run.id}/output`);
    if (r.ok) setOutput(r.body); else setError(r.body.message ?? "Could not open it.");
  };

  const connectLinearWithKey = async () => {
    const key = linearApiKey.trim();
    if (!key) return;
    setConnectingLinear(true);
    setLinearMsg(null);
    try {
      const tok = (await freshAccessToken()) ?? session?.access_token ?? "";
      const res = await fetch(`${apiUrl}/api/workflow-providers/linear/oauth/api-key`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspace_id: workspaceId, api_key: key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLinearMsg(data.message || data.error || "Could not connect Linear.");
      } else {
        setLinearApiKey("");
        setLinearMsg("Linear connected.");
        await reload();
        setLinear({ on: true });
      }
    } catch {
      setLinearMsg("Network error connecting Linear.");
    } finally {
      setConnectingLinear(false);
    }
  };

  const saveWord = save === "saving" ? "Saving…" : save === "error" ? "Not saved" : "Saved";
  const selectedTopics: CallTopic[] = Array.isArray(w.trigger.topics) ? w.trigger.topics : [];
  const toggleTopic = (topic: CallTopic) => {
    const next = selectedTopics.includes(topic)
      ? selectedTopics.filter((x) => x !== topic)
      : [...selectedTopics, topic];
    void setTrigger({ kind: "call_ended", call_scope: w.trigger.call_scope ?? "all", topics: next, tools: w.trigger.tools ?? [] });
  };
  const toggleSection = (s: RightSection) => setOpenSection((cur) => (cur === s ? null : s));

  const destSummary = [email.on ? "Email" : null, webhook.on ? "Webhook" : null, slack.on ? "Slack" : null].filter(Boolean).join(" · ") || "None";
  const connSummary = [linear.on ? "Linear" : null, slack.connected ? "Slack" : null].filter(Boolean).join(" · ") || "None";
  const triggerShort = w.trigger.kind === "call_ended"
    ? (w.trigger.call_scope === "internal" ? "Internal calls" : w.trigger.call_scope === "external" ? "External calls" : "After calls")
    : w.trigger.kind === "clock"
      ? (w.trigger.frequency === "weekly" ? "Weekly" : w.trigger.frequency === "monthly" ? "Monthly" : "Daily")
      : "Manual";

  const sel = "h-7 rounded-md border border-hairline bg-background px-2 text-[12px] text-foreground outline-none disabled:opacity-60";

  return (
    <div className={cn("bg-background", embedded ? "max-h-[82vh] overflow-y-auto" : "h-full overflow-y-auto")}>
      <div className={cn("flex w-full flex-col gap-6 lg:flex-row lg:items-start", embedded ? "p-5" : "px-6 py-5 sm:px-7 lg:gap-7")}>
        {/* LEFT MAIN CANVAS: ultra-minimalistic header + Configuration | History tabs */}
        <div className="min-w-0 flex-1">
          <header className="pb-4">
            <input
              aria-label="Name"
              value={draft.name}
              readOnly={ro}
              maxLength={120}
              onChange={(e) => { setDraft((d) => ({ ...d, name: e.target.value })); if (e.target.value.trim()) patch({ name: e.target.value }); }}
              className="w-full bg-transparent text-[22px] font-semibold tracking-[-0.02em] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <input
              aria-label="Summary"
              value={draft.description}
              readOnly={ro}
              maxLength={500}
              placeholder="Add a short summary…"
              onChange={(e) => { setDraft((d) => ({ ...d, description: e.target.value })); patch({ description: e.target.value }); }}
              className="mt-1 w-full bg-transparent text-[13px] text-muted-foreground/85 outline-none placeholder:text-muted-foreground/50"
            />
          </header>

          {/* Clean top tabs: Configuration | History */}
          <div className="mb-6 flex items-center gap-5 border-b border-hairline text-[13px]" role="tablist" aria-label="Workflow sections">
            {([
              { id: "configuration" as const, label: "Configuration" },
              { id: "history" as const, label: "History", count: w.runs.length },
            ]).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "relative -mb-px flex items-center gap-1.5 border-b-2 pb-2.5 pt-1 font-medium transition-colors",
                    active
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{item.label}</span>
                  {typeof item.count === "number" && item.count > 0 && (
                    <span className="tabular-nums text-[11.5px] text-muted-foreground/75">{item.count}</span>
                  )}
                </button>
              );
            })}
            <span className="flex-1" />
            <span
              className={cn("pb-2 text-[11.5px]", save === "error" ? "text-risk" : "text-muted-foreground/70")}
              aria-live="polite"
            >
              {saveWord}
            </span>
          </div>

          {error && <p role="alert" className="mb-4 text-[12.5px] text-risk">{error}</p>}

          {tab === "configuration" ? (
            <section aria-labelledby="wf-instructions" className="root-card">
              <div className="root-card-head">
                <h2 id="wf-instructions" className="text-[13px] font-medium text-foreground">
                  Instructions
                </h2>
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  <span className="rounded-md bg-muted/60 px-2 py-0.5">Calls &amp; emails</span>
                  {w.brain?.on !== false && <span className="rounded-md bg-muted/60 px-2 py-0.5">Brain</span>}
                  {linear.on && <span className="rounded-md bg-muted/60 px-2 py-0.5">Linear</span>}
                </div>
              </div>
              <div className="px-4 py-3.5">
                <textarea
                  aria-label="Instructions"
                  value={draft.instructions}
                  readOnly={ro}
                  rows={14}
                  onChange={(e) => { setDraft((d) => ({ ...d, instructions: e.target.value })); patch({ instructions: e.target.value }); }}
                  placeholder="Write what this workflow should research and produce…"
                  className="w-full resize-y bg-transparent text-[13.5px] leading-[1.7] text-foreground outline-none placeholder:text-muted-foreground/45"
                />
              </div>
              <div className="flex items-center justify-between border-t border-hairline bg-muted/20 px-4 py-2 text-[11.5px] text-muted-foreground">
                <span>Runs with your workspace Brain &amp; connected sources</span>
                <span>{w.visibility === "personal" ? "Private · Inbox Pages" : "Shared · Workspace Page"}</span>
              </div>
            </section>
          ) : (
            <RunHistoryTable runs={w.runs} onOpen={(r) => void openOutput(r)} />
          )}
        </div>

        {/* RIGHT FLOATING T3/BUZZ-STYLE INSPECTOR CARD (collapsible dropdowns for Trigger, Agent, Destinations, Connectors) */}
        <aside aria-label="Workflow controls" className="w-full shrink-0 space-y-2.5 lg:sticky lg:top-5 lg:w-[288px]">
          {/* Group 1: Test + Active / Visibility / Owner */}
          <div className="root-card">
            {!ro && (
              <div className="root-card-head">
                <button
                  type="button"
                  onClick={() => void test()}
                  disabled={testing || running}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
                >
                  {testing || running ? <Loader2 className="size-3 animate-spin text-[#066B39]" /> : <Play className="size-3 text-[#066B39]" />}
                  {testing || running ? "Running…" : "Test workflow"}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="More"
                      className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void duplicate()}>Duplicate</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void setLive(!w.enabled)}>{w.enabled ? "Pause" : "Make live"}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-risk focus:text-risk" onSelect={() => void remove()}>Delete</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
            <div className="divide-y divide-hairline text-[13px]">
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-muted-foreground">Status</span>
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium text-foreground">{w.enabled ? "Live" : "Draft"}</span>
                  <Switch checked={w.enabled} disabled={ro} onCheckedChange={(live) => void setLive(live)} aria-label="Make live" />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-muted-foreground">Visibility</span>
                <button
                  type="button"
                  disabled={ro}
                  onClick={toggleVisibility}
                  className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-60"
                >
                  {w.visibility === "personal" ? <Lock className="size-3.5 text-muted-foreground" /> : <Users className="size-3.5 text-muted-foreground" />}
                  {w.visibility === "personal" ? "Personal" : "Company"}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-muted-foreground">Owner</span>
                <span className="inline-flex min-w-0 items-center gap-2">
                  <UserAvatar
                    id={w.owner?.id ?? userData?.user?.id ?? "owner"}
                    email={w.owner?.email ?? userData?.user?.email ?? ""}
                    name={w.owner?.name ?? userData?.user?.name ?? "Workspace"}
                    src={w.owner?.profile_picture_url ?? (w.owner?.id && w.owner.id === userData?.user?.id ? userData?.user?.profile_picture_url : null)}
                    size={20}
                  />
                  <span className="truncate font-medium text-foreground">{w.owner?.name ?? userData?.user?.name ?? "Workspace"}</span>
                </span>
              </div>
            </div>
          </div>

          {/* Group 2: Collapsible dropdown sections (Trigger, Agent, Destinations, Connectors) */}
          <div className="overflow-hidden rounded-2xl border border-hairline/90 bg-card/85 shadow-[0_1px_2px_rgba(0,0,0,0.025)]">
            <div className="divide-y divide-hairline text-[13px]">
              {/* 1. Trigger dropdown */}
              <div>
                <button
                  type="button"
                  aria-expanded={openSection === "trigger"}
                  onClick={() => toggleSection("trigger")}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-hover/60"
                >
                  <Zap className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="flex-1 font-medium text-foreground">Trigger</span>
                  <span className="max-w-[110px] truncate text-[12px] text-muted-foreground">{triggerShort}</span>
                  <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform", openSection === "trigger" && "rotate-180")} />
                </button>
                {openSection === "trigger" && (
                  <div className="space-y-2.5 border-t border-hairline bg-muted/15 px-3.5 py-3 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">When</span>
                      <select
                        aria-label="Trigger type"
                        disabled={ro}
                        value={w.trigger.kind}
                        onChange={(e) => {
                          const k = e.target.value;
                          if (k === "call_ended") void setTrigger({ kind: "call_ended", call_scope: "internal", topics: ["product_dev"], tools: [] });
                          else if (k === "clock") void setTrigger({ kind: "clock", frequency: "weekly", at: "08:00", day_of_week: 1, timezone: localZone() });
                          else void setTrigger({ kind: "manual" });
                        }}
                        className={sel}
                      >
                        <option value="call_ended">After a call</option>
                        <option value="clock">Schedule</option>
                        <option value="manual">Manual only</option>
                      </select>
                    </div>

                    {w.trigger.kind === "call_ended" && (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Calls</span>
                          <select
                            aria-label="Call scope"
                            className={sel}
                            disabled={ro}
                            value={w.trigger.call_scope ?? "all"}
                            onChange={(e) => void setTrigger({ kind: "call_ended", call_scope: e.target.value as CallScope, topics: selectedTopics, tools: w.trigger.tools ?? [] })}
                          >
                            <option value="all">All calls</option>
                            <option value="internal">Internal</option>
                            <option value="external">External</option>
                          </select>
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {CALL_TOPIC_LIST.map((topic) => {
                            const active = selectedTopics.includes(topic);
                            return (
                              <button
                                key={topic}
                                type="button"
                                disabled={ro}
                                onClick={() => toggleTopic(topic)}
                                className={cn(
                                  "rounded-md border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-60",
                                  active
                                    ? "border-foreground bg-foreground text-background"
                                    : "border-hairline bg-background text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {CALL_TOPIC_LABELS[topic]}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}

                    {w.trigger.kind === "clock" && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                          <select
                            aria-label="How often"
                            className={cn(sel, "flex-1")}
                            disabled={ro}
                            value={w.trigger.frequency ?? "daily"}
                            onChange={(e) => void setTrigger({ ...w.trigger, kind: "clock", frequency: e.target.value })}
                          >
                            <option value="daily">Every day</option>
                            <option value="weekly">Every week</option>
                            <option value="monthly">Every month</option>
                          </select>
                          <input
                            aria-label="Time"
                            type="time"
                            className={sel}
                            disabled={ro}
                            value={scheduleAt}
                            onChange={(e) => setScheduleAt(e.target.value)}
                            onBlur={() => isTime(scheduleAt) && scheduleAt !== w.trigger.at && void setTrigger({ ...w.trigger, kind: "clock", at: scheduleAt })}
                          />
                        </div>
                        {w.trigger.frequency === "weekly" && (
                          <select
                            aria-label="Day"
                            className={cn(sel, "w-full")}
                            disabled={ro}
                            value={w.trigger.day_of_week ?? 1}
                            onChange={(e) => void setTrigger({ ...w.trigger, kind: "clock", day_of_week: Number(e.target.value) })}
                          >
                            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                          </select>
                        )}
                        {w.trigger.frequency === "monthly" && (
                          <select
                            aria-label="Day of month"
                            className={cn(sel, "w-full")}
                            disabled={ro}
                            value={w.trigger.day_of_month ?? 1}
                            onChange={(e) => void setTrigger({ ...w.trigger, kind: "clock", day_of_month: Number(e.target.value) })}
                          >
                            {Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>Day {i + 1}</option>)}
                          </select>
                        )}
                        <p className="text-[11px] text-muted-foreground">{triggerWords(w.trigger)}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Destinations dropdown (Email + Webhook + Slack) */}
              <div>
                <button
                  type="button"
                  aria-expanded={openSection === "destinations"}
                  onClick={() => toggleSection("destinations")}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-hover/60"
                >
                  <Send className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="flex-1 font-medium text-foreground">Destinations</span>
                  <span className="flex items-center gap-1">
                    {email.on && <Mail className="size-3 text-muted-foreground" />}
                    {webhook.on && <Webhook className="size-3 text-muted-foreground" />}
                    {slack.on && <img src="/provider-logos/slack.svg" alt="" className="size-3 object-contain" />}
                    {!email.on && !webhook.on && !slack.on && (
                      <span className="text-[11.5px] text-muted-foreground">{destSummary}</span>
                    )}
                  </span>
                  <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform", openSection === "destinations" && "rotate-180")} />
                </button>
                {openSection === "destinations" && (
                  <div className="space-y-3 border-t border-hairline bg-muted/15 px-3.5 py-3 text-[12.5px]">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-medium text-foreground">
                          <img src="/provider-logos/gmail.svg" alt="" className="size-3.5 object-contain" /> Email
                        </span>
                        <Switch checked={email.on} disabled={ro} onCheckedChange={(on) => setEmail({ on })} aria-label="Email" />
                      </div>
                      {email.on && (
                        <>
                          <Input
                            aria-label="Email recipients"
                            className="h-7 bg-background text-[12px]"
                            value={draft.emailTo}
                            readOnly={ro}
                            placeholder="Blank = workflow owner"
                            onChange={(e) => setDraft((d) => ({ ...d, emailTo: e.target.value }))}
                            onBlur={() => setEmail({ to: parseEmailList(draft.emailTo) }, 0)}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            {email.configured === false ? "RESEND_API_KEY not configured." : "Comma-separated (max 10). Blank emails you."}
                          </p>
                        </>
                      )}
                    </div>

                    <div className="space-y-1.5 border-t border-hairline pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-medium text-foreground">
                          <img src="/provider-logos/http.svg" alt="" className="size-3.5 object-contain opacity-80" /> Webhook
                        </span>
                        <Switch
                          checked={webhook.on}
                          disabled={ro || (!webhook.on && !draft.webhookUrl.trim())}
                          onCheckedChange={(on) => setWebhook({ on, ...(on ? { url: draft.webhookUrl.trim() } : {}) })}
                          aria-label="Webhook"
                        />
                      </div>
                      <Input
                        aria-label="Webhook URL"
                        type="url"
                        className="h-7 bg-background text-[12px]"
                        value={draft.webhookUrl}
                        readOnly={ro}
                        placeholder="https://hooks.example.com/root"
                        onChange={(e) => setDraft((d) => ({ ...d, webhookUrl: e.target.value }))}
                        onBlur={() => {
                          const trimmed = draft.webhookUrl.trim();
                          if (trimmed !== (webhook.url ?? "")) {
                            setWebhook({ url: trimmed || null, ...(trimmed ? {} : { on: false }) }, 0);
                          }
                        }}
                      />
                    </div>

                    <div className="space-y-2 border-t border-hairline pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-medium text-foreground">
                          <img src="/provider-logos/slack.svg" alt="" className="size-3.5 object-contain" /> Slack
                        </span>
                        <Switch checked={slack.on} disabled={ro || (!slack.connected && !slack.on)} onCheckedChange={(on) => setChannels({ on })} aria-label="Slack" />
                      </div>
                      {!slack.connected ? (
                        <p className="text-[11px] text-muted-foreground">
                          <Link to="/settings?section=integrations" className="text-foreground underline underline-offset-2">Connect Slack in Settings</Link> to post digests to channels.
                        </p>
                      ) : slack.on ? (
                        <div className="space-y-2">
                          <Input
                            className="h-7 bg-background text-[12px]"
                            value={draft.identity}
                            readOnly={ro}
                            placeholder="Bot identity (Root)"
                            maxLength={80}
                            onChange={(e) => {
                              setDraft((d) => ({ ...d, identity: e.target.value }));
                              setW((cur) => (cur ? { ...cur, channels: { ...cur.channels, slack: { ...cur.channels.slack, identity_name: e.target.value } } } : cur));
                              patch({ channels: { slack: { identity_name: e.target.value } } });
                            }}
                          />
                          <label className={cn("inline-flex items-center gap-2 text-[11.5px] text-muted-foreground", !ro && "cursor-pointer")}>
                            {slack.avatar ? <img src={slack.avatar} alt="" className="size-6 rounded object-cover" /> : <span className="flex size-6 items-center justify-center rounded border border-dashed border-hairline"><Plus className="h-3 w-3" /></span>}
                            <span>Avatar</span>
                            {!ro && <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => onAvatar(e.target.files?.[0])} />}
                          </label>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>

              {/* 4. Connectors dropdown (Linear + Slack with provider logos) */}
              <div>
                <button
                  type="button"
                  aria-expanded={openSection === "connectors"}
                  onClick={() => toggleSection("connectors")}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-hover/60"
                >
                  <Plug className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="flex-1 font-medium text-foreground">Connectors</span>
                  <span className="flex items-center -space-x-1">
                    {linear.connected && (
                      <span className="flex size-[18px] items-center justify-center rounded-full bg-card ring-2 ring-card">
                        <img src="/provider-logos/linear.svg" alt="Linear" className="size-3 object-contain" />
                      </span>
                    )}
                    {slack.connected && (
                      <span className="flex size-[18px] items-center justify-center rounded-full bg-card ring-2 ring-card">
                        <img src="/provider-logos/slack.svg" alt="Slack" className="size-3 object-contain" />
                      </span>
                    )}
                    {!linear.connected && !slack.connected && (
                      <span className="text-[11.5px] text-muted-foreground">{connSummary}</span>
                    )}
                  </span>
                  <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform", openSection === "connectors" && "rotate-180")} />
                </button>
                {openSection === "connectors" && (
                  <div className="space-y-3 border-t border-hairline bg-muted/15 px-3.5 py-3 text-[12.5px]">
                    {/* Linear */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 font-medium text-foreground">
                          <img src="/provider-logos/linear.svg" alt="" className="size-3.5 object-contain" />
                          Linear
                        </span>
                        <Switch
                          checked={linear.on}
                          disabled={ro || (!linear.connected && !linear.on)}
                          onCheckedChange={(on) => setLinear({ on })}
                          aria-label="Linear"
                        />
                      </div>
                      {!linear.connected && !ro && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            Paste a Linear API key (<code className="text-[10.5px]">Settings → Security &amp; access</code>). Shared across the workspace — prefer a service-account key.
                          </p>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="password"
                              aria-label="Linear API key"
                              className="h-7 flex-1 bg-background text-[12px]"
                              placeholder="lin_api_…"
                              value={linearApiKey}
                              onChange={(e) => setLinearApiKey(e.target.value)}
                            />
                            <Button
                              size="sm"
                              className="h-7 px-2.5 text-[11.5px]"
                              disabled={connectingLinear || !linearApiKey.trim()}
                              onClick={() => void connectLinearWithKey()}
                            >
                              {connectingLinear ? <Loader2 className="h-3 w-3 animate-spin" /> : <KeyRound className="h-3 w-3" />}
                              {connectingLinear ? "" : "Connect"}
                            </Button>
                          </div>
                          {linearMsg && <p className="text-[11px] text-muted-foreground">{linearMsg}</p>}
                        </div>
                      )}
                      {linear.connected && linear.on && (
                        <div className="space-y-2 pt-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] text-muted-foreground">Route</span>
                            <select
                              aria-label="Linear routing mode"
                              disabled={ro}
                              value={linear.mode}
                              onChange={(e) => setLinear({ mode: e.target.value as LinearMode })}
                              className={sel}
                            >
                              <option value="product_dev">Product dev calls</option>
                              <option value="always">Every run</option>
                            </select>
                          </div>
                          {linear.teams.length > 0 && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11.5px] text-muted-foreground">Team</span>
                              <select
                                aria-label="Linear team"
                                disabled={ro}
                                value={linear.team_id ?? ""}
                                onChange={(e) => setLinear({ team_id: e.target.value || null })}
                                className={cn(sel, "max-w-[140px]")}
                              >
                                <option value="">Default</option>
                                {linear.teams.map((tm) => (
                                  <option key={tm.id} value={tm.id}>{tm.name} ({tm.key})</option>
                                ))}
                              </select>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] text-muted-foreground">Create issues</span>
                            <Switch checked={linear.create_issues} disabled={ro} onCheckedChange={(create_issues) => setLinear({ create_issues })} aria-label="Allow creating Linear issues" />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Slack */}
                    <div className="flex items-center justify-between gap-2 border-t border-hairline pt-2.5">
                      <span className="inline-flex items-center gap-2 font-medium text-foreground">
                        <img src="/provider-logos/slack.svg" alt="" className="size-3.5 object-contain" />
                        Slack
                      </span>
                      {slack.connected ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          Connected
                        </span>
                      ) : (
                        <Link to="/settings?section=integrations" className="text-[11.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground">
                          Connect
                        </Link>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Latest brief shortcut card */}
          {w.runs[0]?.document_id && (
            <div className="overflow-hidden rounded-2xl border border-hairline/90 bg-card/85 shadow-[0_1px_2px_rgba(0,0,0,0.025)]">
              <Link
                to={`/inbox?page=${encodeURIComponent(w.runs[0].document_id)}`}
                className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px] text-foreground no-underline transition-colors hover:bg-hover/60"
              >
                <span className="text-muted-foreground">Latest output</span>
                <span className="font-medium">Read brief →</span>
              </Link>
            </div>
          )}
        </aside>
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

      <Dialog open={!!output} onOpenChange={(o) => !o && setOutput(null)}>
        <DialogContent className="max-h-[80vh] max-w-[720px] overflow-y-auto">
          <DialogHeader><DialogTitle>{output?.headline ?? output?.title ?? "Output"}</DialogTitle></DialogHeader>
          <p className="-mt-2 text-[12px] text-muted-foreground">Private to you</p>
          {output && <Prose text={output.markdown} doc />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
