// /welcome — a new person's first pages (GET-1189), full screen, one thing at a time:
//
//   1. Create your Brain       name and company domain (the person who made it, alone in it). The
//                              logo comes from the domain, and the Company page in Settings is written
//                              from it. Optional, closed by default (GET-1518): what they already wrote
//                              down, a GitHub repo (the context-repo connection) and a few links, which
//                              the research reads first. A workspace that already uses their email's domain is offered
//                              to join instead (GET-1191).
//   2. Your GTM Brain          researched from the website on the server (GET-1418): live steps and cards
//                              to confirm on the left, the brain growing as a graph on the right. Continue
//                              goes on while it keeps running. The workspace's maker only.
//   3. Connect Google          Gmail and Google Calendar, a row each with its own Connect. Optional
//                              (GET-1504): Skip moves on and skips the email settings too. Each consent
//                              opens in a new tab (GET-1350). Once both are in (or Gmail alone, then
//                              Continue), the same step is "Your email and calendar" (GET-1328): another
//                              inbox, and for the workspace's maker, personal addresses, who sees what and
//                              how far back to read. Continue saves. Calendar alone has no settings: Continue
//                              moves on.
//   4. Meeting notes           notetakers, as many as they use. An API key goes in the row itself; Wispr
//                              signs in in a new tab (GET-1350). Optional: Skip until one is connected,
//                              then Continue.
//   5. Your agent              connect Claude, ChatGPT or Claude Code over MCP (GET-1428).
//   6. Setting up              a few real steps while the contacts start syncing, then Home, where the
//                              top bar already shows the sync, and the maker gets one pop-up to connect
//                              their own Claude or Codex in Settings › Inference (GET-1453). The old
//                              "Use your AI subscription" step (GET-1323) left onboarding there.
//
// Invited teammates start at 3. Each step reads what is true (the onboarding checklist), so a
// connection made elsewhere ticks it here too. AppRoutes sends everyone here until they are through.
//
// /welcome?preview=1 is the same pages with nothing real behind them: Connect ticks after a moment,
// nothing is saved, joining is off. It ends on Home with the Import guide armed, like a real signup.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Github, Loader2, Plus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOnboardingChecklist } from "@/hooks/useOnboardingChecklist";
import { Logo, ToolRow } from "@/components/connect/ToolRow";
import { activeTeam } from "@/lib/activeTeam";
import { faviconUrl } from "@/lib/externalImages";
import { AUTO_FLAG } from "@/lib/branding/auto";
import { BRANDING_ENABLED } from "@/lib/branding/apply";
import { CALENDAR, MAIL, NOTES, toolName } from "@/lib/getStarted";
import { cleanDomain, currentStep, firstRunSteps, HISTORY_CHOICES, nameFromDomain, SETUP_MAX_MS, setupLines, setupStepMs } from "@/lib/firstRun";
import { contactUrl } from "@/config/contact";
import { BrainResearch } from "@/components/brain/BrainResearch";
import { AgentVisual, CallVisual, CompanyVisual, MailVisual, SetupVisual, StepDots, WelcomeFrame } from "@/components/welcome/WelcomeFrame";
import { ClientLogo } from "@/components/connect/shared";
import { mcpClientSetup } from "@/lib/mcpClientSetup";
import { MCP_URL } from "@/config/agentEndpoints";
import { cn } from "@/lib/utils";
import { IMPORT_GUIDE_FORCE, importGuideKey } from "@/components/account/ImportAccounts";
import { CodeSnippet } from "@/components/connect/shared";
import { Prose } from "@/components/AgentMarkdown";
import { cleanRepo, DEMO_REPO, DEMO_REPO_FILES, linkLabel, LINKS_KEY, MAX_LINKS, parseFolders, parseLinks, repoReadLine, type OwnSources, type RepoSource } from "@/lib/ownSources";
import { ONBOARDING_PROMPT } from "@/lib/onboardingPrompt";
import { welcomeArmedKey, welcomeSeenKey } from "@/lib/trialWelcome";
import { connectComposioInTab, connectOAuthInTab, KEY_PAGE, noteConnectKind, saveNoteKey } from "@/lib/connectTab";
import { connectNativeGoogle, fetchGoogleNative, isGoogleProduct } from "@/lib/googleConnect";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type FirstRun = { done: boolean; creator: boolean; domain: string | null; join: { team_id: string; workspace_id: string; name: string; domain: string }[] };

const NOTE_HELP: Record<string, string> = {
  fireflies: "With your Fireflies API key",
  granola: "With your Granola API key",
  wispr: "Sign in with Wispr Flow",
  fathom: "With your Fathom API key",
};

const primary = "inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[10px] bg-foreground text-[13.5px] font-medium text-background shadow-[0_1px_2px_rgba(20,20,18,0.2)] transition-opacity hover:opacity-90 disabled:opacity-40";
const input = "h-10 w-full rounded-[10px] border border-border bg-card px-3 text-[14px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-foreground/40";

export default function Welcome() {
  const { session, userData, refreshUserData, signOut } = useAuth();
  const navigate = useNavigate();
  const token = session?.access_token ?? "";
  const workspace = (userData?.workspace ?? {}) as { id?: string; name?: string; website?: string | null };
  const userId = String(userData?.user?.id ?? "");
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" }), [token]);

  const [params] = useSearchParams();
  const preview = params.get("preview") === "1";
  const [asTeammate, setAsTeammate] = useState(false);
  const [sim, setSim] = useState({ named: false, website: "", gmail: false, calendar: false, inboxes: [] as string[], notes: [] as string[], own: null as OwnSources | null });
  const restart = () => {
    setSim({ named: false, website: "", gmail: false, calendar: false, inboxes: [], notes: [], own: null });
    setNotesSkipped(false); setGoogleDone(false); setNotesDone(false); setBrainDone(false); setAgentDone(false);
  };

  const [run, setRun] = useState<FirstRun | null>(null);
  useEffect(() => {
    if (!token || preview) return;
    let stop = false;
    const load = (tries = 0) => fetch(`${apiUrl}/api/onboarding/first-run`, { headers }).then(async (r) => {
      if (r.status === 409 && tries < 5) { setTimeout(() => !stop && load(tries + 1), 800); return; }
      if (r.ok && !stop) setRun(await r.json());
    }).catch(() => {});
    load();
    return () => { stop = true; };
  }, [token, headers]);

  const { checklist: c, reload } = useOnboardingChecklist(3_000);
  // The tool whose consent is open in another tab right now, and how to stop waiting on it.
  const [waiting, setWaiting] = useState<string | null>(null);
  // Continue from Connect Google with Gmail but not Calendar: on to the email settings (GET-1504).
  const [mailOpen, setMailOpen] = useState(false);
  const stopWaiting = useRef<(() => void) | null>(null);
  useEffect(() => () => stopWaiting.current?.(), []);
  // Back from the other tab: look again straight away, not at the next poll.
  useEffect(() => {
    const onFocus = () => { if (!preview) reload(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [preview, reload]);
  // What this run has moved past, per person, for the tab's life: Skip on notes, and Continue on the
  // Google and notes steps, which stay put after a connection so another can be added (GET-1204).
  const flagKey = (name: string) => `root.firstrun.${name}:${userId}`;
  const readFlag = (name: string) => { try { return sessionStorage.getItem(flagKey(name)) === "1"; } catch { return false; } };
  const [notesSkipped, setNotesSkipped] = useState(() => readFlag("notes-skipped"));
  const [googleDone, setGoogleDone] = useState(() => readFlag("google-done"));
  const [notesDone, setNotesDone] = useState(() => readFlag("notes-done"));
  const markFlag = (name: string, set: (v: boolean) => void) => { set(true); if (!preview) try { sessionStorage.setItem(flagKey(name), "1"); } catch { /* private mode */ } };
  const skipNotes = () => markFlag("notes-skipped", setNotesSkipped);
  const [brainDone, setBrainDone] = useState(() => readFlag("brain-done"));
  // The links pasted at step 1 (GET-1518), for the research's start at step 2; kept for the tab's life.
  const [links, setLinks] = useState<string[]>(() => { try { return JSON.parse(sessionStorage.getItem(LINKS_KEY(userId)) ?? "[]"); } catch { return []; } });
  const keepLinks = (next: string[]) => { setLinks(next); if (!preview) try { sessionStorage.setItem(LINKS_KEY(userId), JSON.stringify(next)); } catch { /* private mode */ } };
  // The repo handed over at step 1 (GET-1543), with its token: kept in memory only, never in storage, and
  // read once by the server when the research starts. A reload drops it; the research then runs without it.
  const [repoSource, setRepoSource] = useState<RepoSource | null>(null);
  const [agentDone, setAgentDone] = useState(() => readFlag("agent-done"));

  // Self-host (GET-1737): the same pages, with Google through this server's own OAuth client, and a
  // tool whose OAuth app root.env doesn't have yet shown as needing setup instead of a Connect that fails.
  const selfHosted = (userData as { self_hosted?: boolean } | null)?.self_hosted === true;
  const setupIds = new Set<string>((userData as { integrations_needing_setup?: string[] } | null)?.integrations_needing_setup ?? []);
  const needsSetup = (id: string) => !preview && selfHosted && (setupIds.has(id) || (isGoogleProduct(id) && setupIds.has("gmail_oauth")));
  const [googleNative, setGoogleNative] = useState(false);
  useEffect(() => {
    if (!selfHosted || preview || !token || !workspace.id) return;
    void fetchGoogleNative(apiUrl, token, String(workspace.id)).then(setGoogleNative);
  }, [selfHosted, preview, token, workspace.id]);

  const demoRun: FirstRun = { done: false, creator: !asTeammate, domain: "acme.com",
    join: [] };
  const liveRun = preview ? demoRun : run;
  const call = (path: string, init?: RequestInit) => fetch(`${apiUrl}${path}`, { ...init, headers });
  // Connect one tool. Preview: it just ticks. Gmail and Calendar: Google's consent in a new tab, then
  // this page waits for Composio to say yes. Wispr: its sign-in in a new tab. API keys go in the row.
  const connect = (id: string) => {
    if (preview) {
      setTimeout(() => setSim((x) => id === "gmail_oauth" ? { ...x, gmail: true, inboxes: [...x.inboxes, previewInbox(x.inboxes.length)] }
        : id === "google_calendar" ? { ...x, calendar: true } : { ...x, notes: [...x.notes, id] }), 600);
      return;
    }
    if (!workspace.id) return;
    if (id === "wispr") {
      void connectOAuthInTab({ call, workspaceId: String(workspace.id), provider: id, name: toolName(id) })
        .then((ok) => { if (!ok) toast.error(`Couldn't start ${toolName(id)}. Try again.`); });
      return;
    }
    if (needsSetup(id)) return;
    if (googleNative && isGoogleProduct(id)) {
      setWaiting(id);
      void connectNativeGoogle({ apiUrl, workspaceId: String(workspace.id), provider: id, getToken: () => token }).then((r) => {
        setWaiting((w) => (w === id ? null : w));
        reload();
        if (r.ok) toast.success(`${toolName(id)} connected`);
        else if (!("closed" in r)) toast.error(r.message);
      });
      return;
    }
    stopWaiting.current?.();
    setWaiting(id);
    const run = connectComposioInTab({ call, workspaceId: String(workspace.id), provider: id, origin: window.location.origin });
    stopWaiting.current = run.stop;
    void run.done.then((r) => {
      setWaiting((w) => (w === id ? null : w));
      reload();
      if (r === "connected") toast.success(`${toolName(id)} connected`);
      else if (r === "failed") toast.error("Google didn't approve it. Try again.");
      else if (r === "error") toast.error(`Couldn't start ${toolName(id)}. Try again.`);
    });
  };

  if (!liveRun || (!preview && !c)) {
    return <div className="flex h-dvh items-center justify-center bg-background"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  }

  const state = preview
    ? { creator: liveRun.creator, named: sim.named, gmail: sim.gmail, calendar: sim.calendar, googleDone, notes: sim.notes.length > 0, notesSkipped, notesDone, brainDone, agentDone }
    : { creator: liveRun.creator, named: !!String(workspace.website ?? "").trim(), gmail: !!c?.mail.done, calendar: !!c?.calendar?.done, googleDone, notes: !!c?.notes.done, notesSkipped, notesDone, brainDone, agentDone };
  const noteProviders = preview ? sim.notes : (c?.notes.providers ?? []);
  const inboxes = preview ? sim.inboxes : (c?.mail.accounts ?? []);
  const step = currentStep(state);
  const steps = firstRunSteps(state);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {preview && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-hairline bg-muted/60 px-4 py-2 text-[12px] text-muted-foreground">
          <span className="font-medium text-foreground">Preview</span>
          <span>Nothing is saved or connected.</span>
          <span className="inline-flex gap-0.5 rounded-md bg-card p-0.5 shadow-[inset_0_0_0_1px_hsl(var(--border))]">
            {(["Owner", "Teammate"] as const).map((r) => (
              <button key={r} type="button" onClick={() => { setAsTeammate(r === "Teammate"); restart(); }}
                className={cn("rounded px-2 py-0.5", (r === "Teammate") === asTeammate ? "bg-muted font-medium text-foreground" : "hover:text-foreground")}>{r}</button>
            ))}
          </span>
          <button type="button" onClick={restart} className="underline decoration-border underline-offset-2 hover:text-foreground">Restart</button>
          <button type="button" onClick={() => navigate("/")} className="underline decoration-border underline-offset-2 hover:text-foreground">Leave</button>
        </div>
      )}
      <header className="grid h-14 flex-shrink-0 grid-cols-[1fr_auto_1fr] items-center px-5 sm:px-8">
        {/* No logo in the corner (GET-1204). The empty cell keeps the dots centred and Sign out right. */}
        <span />
        {step === "brain" ? (
          <ol aria-label="Steps" className="flex items-center gap-1.5">
            {steps.filter((s) => s !== "setup").map((s) => {
              const at = steps.indexOf(s), now = steps.indexOf(step);
              return <li key={s} aria-current={s === step ? "step" : undefined}
                className={cn("h-1 rounded-full transition-all duration-300", s === step ? "w-6 bg-foreground" : at < now ? "w-3 bg-foreground/60" : "w-3 bg-border")} />;
            })}
          </ol>
        ) : <span />}
        {/* A way out for someone who signed up with the wrong address (GET-1194). */}
        {!preview && step !== "setup" ? (
          <button type="button" onClick={() => { void signOut().then(() => navigate("/")); }} title={session?.user?.email ?? undefined}
            className="justify-self-end text-[12.5px] text-muted-foreground transition-colors hover:text-foreground">Sign out</button>
        ) : <span />}
      </header>

      {/* Step 2, the GTM Brain research (GET-1418), takes the whole window below the header. */}
      {step === "brain" ? (
        <main className="flex min-h-0 flex-1 border-t border-hairline">
          <BrainResearch demo={preview} links={preview ? undefined : links} repo={preview ? undefined : repoSource} own={preview ? sim.own : undefined} onContinue={() => markFlag("brain-done", setBrainDone)} />
        </main>
      ) : (
      /* The setting-up screen sits in the middle of the window (GET-1204): pb-14 evens out the header. */
      <DotsContext.Provider value={step === "setup" ? null : <StepDots steps={steps.filter((s) => s !== "setup")} at={step} />}>
      <main className="flex min-h-0 flex-1 items-stretch">
        <div key={step} className="flex min-h-0 w-full">
          {step === "workspace" && <WorkspaceStep run={liveRun} workspace={preview ? { id: "preview", name: "" } : workspace} headers={headers} onSaved={refreshUserData}
            authToken={token} onLinks={keepLinks} onRepo={setRepoSource}
            preview={preview ? (website, own) => setSim((x) => ({ ...x, named: true, website, own })) : undefined} />}
          {step === "google" && (state.gmail && (state.calendar || mailOpen) ? (
            <MailStep creator={state.creator} calendar={state.calendar} preview={preview} workspaceId={String(workspace.id ?? "")} headers={headers}
              inboxes={inboxes} onAddInbox={() => connect(MAIL[0][0])} onDone={() => markFlag("google-done", setGoogleDone)} />
          ) : (
            <Step title="Connect Google" sub="Your email and calendar, so Root knows who you talk to and when." visual={<MailVisual gmail={state.gmail} calendar={state.calendar} />}>
              {!state.creator && !preview && !/\s/.test(String(userData?.user?.name ?? "").trim()) && (
                <YourName headers={headers} initial={String(userData?.user?.name ?? "")} onSaved={refreshUserData} />
              )}
              {/* A row each, each with its own Connect (GET-1350). */}
              <div className="flex flex-col gap-2">
                {[MAIL[0][0], CALENDAR[0][0]].map((id) => (
                  <ConnectRow key={id} id={id} sub={id === MAIL[0][0] ? "Who you write with" : "Who you meet"} setup={needsSetup(id)}
                    connected={id === MAIL[0][0] ? state.gmail : state.calendar} busy={waiting === id} onConnect={() => connect(id)} />
                ))}
              </div>
              {needsSetup(MAIL[0][0]) && <ServerSetupNote what="Gmail and Calendar need this server's Google OAuth client" command="npx @useroothq/cli selfhost keys google" />}
              <p className="mt-4 text-[12px] leading-relaxed text-muted-foreground">
                Read-only. What you read stays yours: teammates see the accounts, not your inbox.
              </p>
              {/* Optional (GET-1504). Skip moves on and skips the email settings too. With only one
                  connected, Continue: Gmail goes on to the email settings; Calendar alone has none. */}
              {state.gmail || state.calendar ? (
                <button type="button" onClick={() => (state.gmail ? setMailOpen(true) : markFlag("google-done", setGoogleDone))} className={cn(primary, "mt-5")}>
                  Continue <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button type="button" onClick={() => markFlag("google-done", setGoogleDone)} className="mt-5 h-9 w-full rounded-[10px] text-[13px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
                  Skip for now
                </button>
              )}
            </Step>
          ))}
          {step === "notes" && (
            <Step title="Add your meeting notes" sub="Calls are where Root learns the most. Connect every notetaker you use." visual={<CallVisual connected={noteProviders} />}>
              <div className="flex flex-col gap-2">
                {NOTES.map(([id]) => noteConnectKind(id) === "key" && !preview ? (
                  <KeyRow key={id} id={id} sub={NOTE_HELP[id] ?? "Meeting notes"} connected={noteProviders.includes(id)}
                    onSave={async (apiKey) => {
                      const err = await saveNoteKey({ call, workspaceId: String(workspace.id ?? ""), provider: id, name: toolName(id), apiKey });
                      if (!err) { reload(); toast.success(`${toolName(id)} connected`); }
                      return err;
                    }} />
                ) : (
                  <ConnectRow key={id} id={id} sub={NOTE_HELP[id] ?? "Meeting notes"} setup={needsSetup(id)} connected={noteProviders.includes(id)} onConnect={() => connect(id)} />
                ))}
              </div>
              {state.notes ? (
                <button type="button" onClick={() => markFlag("notes-done", setNotesDone)} className={cn(primary, "mt-5")}>
                  Continue <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button type="button" onClick={skipNotes} className="mt-5 h-9 w-full rounded-[10px] text-[13px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
                  I don't use one. Skip
                </button>
              )}
            </Step>
          )}
          {step === "agent" && <AgentStep workspaceId={preview ? "" : String(workspace.id ?? "")} headers={headers} preview={!!preview} onDone={() => markFlag("agent-done", setAgentDone)} />}
          {step === "setup" && (
            <SettingUp name={preview ? "Acme" : String(workspace.name ?? "")} domain={cleanDomain(preview ? sim.website : String(workspace.website ?? ""))} headers={headers} preview={preview}
              onDone={() => {
                if (preview) {
                  // Like a real signup: Home, and the Import guide the first time the company brain opens.
                  try { localStorage.removeItem(importGuideKey(userId)); sessionStorage.setItem(IMPORT_GUIDE_FORCE, "1"); sessionStorage.setItem("getstarted.shown", "1"); localStorage.setItem(welcomeArmedKey(userId), "1"); localStorage.removeItem(welcomeSeenKey(userId)); } catch { /* private mode */ }
                  navigate("/");
                  return;
                }
                // Home, not the setup chat or the Get started panel: they just did the setup. The top bar
                // shows the sync; the rest of Get started is a click away there.
                try { sessionStorage.setItem(`root_setup_nudged:${workspace.id}`, "1"); sessionStorage.setItem("getstarted.shown", "1"); } catch { /* private mode */ }
                // The welcome on Home, once (GET-1735): the trial, what it includes, what next, who to reach.
                try { localStorage.setItem(welcomeArmedKey(userId), "1"); } catch { /* private mode */ }
                // The workspace they just made brands itself from its logo on the next load (GET-1232).
                if (BRANDING_ENABLED && liveRun.creator && workspace.id) try { localStorage.setItem(AUTO_FLAG(workspace.id), "1"); } catch { /* private mode */ }
                refreshUserData();
                // The GTM Brain was researched at step 2 (GET-1418), so everyone goes Home.
                navigate("/", { replace: true });
              }} />
          )}
        </div>
      </main>
      </DotsContext.Provider>
      )}

    </div>
  );
}

/** One tool as a row: logo, name, a grey line, and Connected, Waiting, or Connect (GET-1350). */
function ConnectRow({ id, sub, connected, busy = false, setup = false, onConnect }: { id: string; sub: string; connected: boolean; busy?: boolean; setup?: boolean; onConnect: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3">
      <Logo id={id} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{toolName(id)}</span>
        <span className="block truncate text-[12px] text-muted-foreground">{sub}</span>
      </span>
      {connected ? <Connected /> : setup ? (
        <span className="shrink-0 text-[12px] text-muted-foreground" title="This server doesn't have the sign-in app for it yet">Needs server setup</span>
      ) : busy ? (
        <button type="button" onClick={onConnect} title="Open it again"
          className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted-foreground hover:bg-hover">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />Waiting
        </button>
      ) : (
        <button type="button" onClick={onConnect} className={rowButton}>Connect<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" /></button>
      )}
    </div>
  );
}

/** Self-host: what to run on the server before a tool can connect (GET-1737). Skipping is fine. */
function ServerSetupNote({ what, command }: { what: string; command: string }) {
  return (
    <div className="mt-3 rounded-xl border border-hairline bg-muted/40 px-3.5 py-3 text-[12px] leading-relaxed text-muted-foreground">
      {what}. Add it on your server, then come back here (or skip for now and connect later in Settings):
      <code className="mt-1.5 block font-mono text-[11.5px] text-foreground">{command}</code>
    </div>
  );
}

/** A notetaker that connects with an API key: Connect opens a key field in the row itself (GET-1350). */
function KeyRow({ id, sub, connected, onSave }: { id: string; sub: string; connected: boolean; onSave: (apiKey: string) => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyPage = KEY_PAGE[id] ?? null;
  const save = async () => {
    if (!key.trim()) return;
    setSaving(true); setError(null);
    const err = await onSave(key.trim()).catch(() => "Couldn't save it.");
    setSaving(false);
    if (err) setError(err); else { setOpen(false); setKey(""); }
  };
  return (
    <div className="rounded-xl border border-hairline bg-card px-3.5 py-3">
      <div className="flex items-center gap-3">
        <Logo id={id} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{toolName(id)}</span>
          <span className="block truncate text-[12px] text-muted-foreground">{sub}</span>
        </span>
        {connected ? <Connected /> : !open && (
          <button type="button" onClick={() => setOpen(true)} className={rowButton}>Connect</button>
        )}
      </div>
      {open && !connected && (
        <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="flex gap-2">
            <input autoFocus type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => { setKey(e.target.value); setError(null); }}
              placeholder="API key" aria-label={`${toolName(id)} API key`} className={cn(input, "h-9 text-[13px]")} />
            <button type="submit" disabled={!key.trim() || saving} className="inline-flex h-9 flex-none items-center gap-1.5 rounded-[10px] bg-foreground px-3.5 text-[13px] font-medium text-background disabled:opacity-40">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
            </button>
          </div>
          <div className="flex items-center justify-between gap-3 text-[12px]">
            {error ? <span className="text-destructive">{error}</span>
              : keyPage ? <a href={keyPage} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">Get your key<ArrowUpRight className="h-3 w-3" /></a>
              : <span className="text-muted-foreground">In {toolName(id)}: Settings, API</span>}
            <button type="button" onClick={() => { setOpen(false); setError(null); }} className="text-muted-foreground hover:text-foreground">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Connected() {
  return <span className="inline-flex items-center gap-[5px] text-[12px] font-medium text-positive"><Check className="h-[13px] w-[13px]" strokeWidth={2.4} />Connected</span>;
}

const rowButton = "inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium shadow-[0_1px_0_rgba(20,20,18,0.04)] transition-colors hover:bg-hover";

const selectCls = "h-8 max-w-[200px] rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none focus:border-foreground/40";

/** One row of the email and calendar step: what it is on the left, the choice on the right. */
function MailRow({ label, sub, children }: { label: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13.5px] font-medium text-foreground">{label}</div>
        <div className="truncate text-[12px] leading-snug text-muted-foreground">{sub}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

type MailSettings = { account_access: "everyone" | "owners"; message_content: "participants" | "account"; personal_addresses: "private" | "share" | "skip"; history_days: number };

/** "Your email and calendar" (GET-1328): another inbox, and how the workspace reads mail. */
function MailStep({ creator, calendar = true, preview, workspaceId, headers, inboxes, onAddInbox, onDone }: {
  /** Calendar is connected too; without it the step is about email only (GET-1504). */
  calendar?: boolean;
  creator: boolean; preview: boolean; workspaceId: string; headers: Record<string, string>;
  inboxes: string[]; onAddInbox: () => void; onDone: () => void;
}) {
  const [v, setV] = useState<MailSettings>({ account_access: "everyone", message_content: "participants", personal_addresses: "private", history_days: 90 });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (preview || !workspaceId) return;
    // Personal addresses are each person's (GET-1337); the rest is the workspace's, the creator's to set.
    fetch(`${apiUrl}/api/me/mail?workspaceId=${encodeURIComponent(workspaceId)}`, { headers }).then((r) => (r.ok ? r.json() : null))
      .then((m) => { if (m?.personal_addresses) setV((x) => ({ ...x, personal_addresses: m.personal_addresses })); })
      .catch(() => {});
    if (!creator) return;
    fetch(`${apiUrl}/api/workspaces/${workspaceId}/permissions`, { headers }).then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j) setV((x) => ({ ...x, account_access: j.account_access ?? x.account_access, message_content: j.message_content ?? x.message_content,
        history_days: HISTORY_CHOICES.some((h) => h.days === j.history_days && !h.talk) ? j.history_days : 90 })); })
      .catch(() => {});
  }, [creator, preview, workspaceId, headers]);
  const save = async () => {
    if (!preview && workspaceId) {
      setSaving(true);
      const { personal_addresses, ...workspace } = v;
      const [mine, ws] = await Promise.all([
        fetch(`${apiUrl}/api/me/mail`, { method: "PATCH", headers, body: JSON.stringify({ workspaceId, personal_addresses }) }).catch(() => null),
        creator ? fetch(`${apiUrl}/api/workspaces/${workspaceId}/permissions`, { method: "PATCH", headers, body: JSON.stringify(workspace) }).catch(() => null) : Promise.resolve(null),
      ]);
      setSaving(false);
      if (!mine?.ok || (creator && !ws?.ok)) toast.error("Couldn't save these. You can set them later in Settings.");
    }
    onDone();
  };
  const set = (patch: Partial<MailSettings>) => setV((x) => ({ ...x, ...patch }));
  return (
    <Step title={calendar ? "Your email and calendar" : "Your email"} sub={`How Root reads ${calendar ? "them" : "it"}. You can change this later in Settings.`} visual={<MailVisual gmail calendar={calendar} />}>
      <div className="flex flex-col gap-2">
        {inboxes.map((email) => <ToolRow key={email} id={MAIL[0][0]} sub={email} connected />)}
      </div>
      <button type="button" onClick={onAddInbox}
        className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
        <Plus className="h-3.5 w-3.5" />Add another inbox, like your work email
      </button>
      <div className="mt-3 divide-y divide-border/70 rounded-xl border border-border bg-card">
          <MailRow label="Personal addresses" sub="From gmail.com, outlook.com and the like">
            <select aria-label="Personal addresses" className={selectCls} value={v.personal_addresses} onChange={(e) => set({ personal_addresses: e.target.value as MailSettings["personal_addresses"] })}>
              <option value="private">Keep private</option>
              <option value="share">Share</option>
              <option value="skip">Leave them out</option>
            </select>
          </MailRow>
          {creator && <>
          <MailRow label="Accounts" sub="Who sees every account">
            <select aria-label="Accounts" className={selectCls} value={v.account_access} onChange={(e) => set({ account_access: e.target.value as MailSettings["account_access"] })}>
              <option value="everyone">Everyone</option>
              <option value="owners">Owners only</option>
            </select>
          </MailRow>
          <MailRow label="Raw data" sub="Who reads emails and transcripts">
            <select aria-label="Raw data" className={selectCls} value={v.message_content} onChange={(e) => set({ message_content: e.target.value as MailSettings["message_content"] })}>
              <option value="participants">Participants only</option>
              <option value="account">Everyone with access</option>
            </select>
          </MailRow>
          <MailRow label="Historical backfill" sub="How far back we read">
            <select aria-label="Historical backfill" className={selectCls} value={v.history_days}
              onChange={(e) => { const d = Number(e.target.value); const c = HISTORY_CHOICES.find((h) => h.days === d); if (c?.talk) window.open(contactUrl(), "_blank", "noopener"); else set({ history_days: d }); }}>
              {HISTORY_CHOICES.map((h) => <option key={h.days} value={h.days}>{h.talk ? `${h.label} · Talk to us` : h.label}</option>)}
            </select>
          </MailRow>
          </>}
      </div>
      <button type="button" onClick={save} disabled={saving} className={cn(primary, "mt-5")}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Continue <ArrowRight className="h-4 w-4" /></>}
      </button>
    </Step>
  );
}

// The onboarding prompt lives in lib/onboardingPrompt.ts (GET-1735); kept exported here for old imports.
export { ONBOARDING_PROMPT };

type AgentClient = "claude" | "claude-code" | "chatgpt";
/** Each agent's full install page (GET-1678), served by this app from public/install/, so a self-hosted Root links its own. */
const INSTALL_PAGE: Record<AgentClient, string> = { claude: "claude", "claude-code": "claude-code", chatgpt: "chatgpt" };
const AGENTS: [AgentClient, string, string][] = [["claude", "Claude", "claude"], ["claude-code", "Claude Code", "claude"], ["chatgpt", "ChatGPT", "chatgpt"]];

/** How to add Root to each agent, signing in with the Root account (OAuth), no key to copy. */
function agentSteps(client: AgentClient): { label: string; code?: string }[] {
  if (client === "claude" || client === "chatgpt") return mcpClientSetup(client, MCP_URL).steps.slice(0, -1);
  return [
    { label: "In your terminal, add Root to Claude Code:", code: `claude mcp add --transport http root ${MCP_URL}` },
    { label: "Open Claude Code, run /mcp, pick root and choose Authenticate. Sign in to your Root workspace." },
  ];
}

/** The agent's own name for itself at sign-in, as the tab names it (GET-1431). */
export function agentLabel(name: string | null | undefined, fallback: string): string {
  const n = String(name ?? "").toLowerCase();
  if (!n) return fallback;
  if (/claude[\s-]?code/.test(n)) return "Claude Code";
  if (n.includes("claude")) return "Claude";
  if (n.includes("chatgpt") || n.includes("openai")) return "ChatGPT";
  return String(name);
}

/** Connect your agent (GET-1428): pick it and follow two or three steps. The page waits until the
 *  agent has called Root (GET-1431), then shows the onboarding prompt to paste. */
function AgentStep({ workspaceId, headers, preview, onDone }: { workspaceId: string; headers: Record<string, string>; preview: boolean; onDone: () => void }) {
  const [client, setClient] = useState<AgentClient>("claude");
  const [live, setLive] = useState<{ connected: boolean; client: string | null }>({ connected: false, client: null });
  useEffect(() => {
    if (live.connected) return;
    if (preview) { const t = window.setTimeout(() => setLive({ connected: true, client: null }), 4000); return () => window.clearTimeout(t); }
    if (!workspaceId) return;
    let stop = false;
    const look = async () => {
      try {
        const r = await fetch(`${apiUrl}/api/connect/agent-status?workspace_id=${workspaceId}`, { headers });
        const j = r.ok ? await r.json() : null;
        if (!stop && j?.connected) setLive({ connected: true, client: j.client ?? null });
      } catch { /* try again next tick */ }
    };
    void look();
    const id = window.setInterval(look, 3000);
    window.addEventListener("focus", look);
    return () => { stop = true; window.clearInterval(id); window.removeEventListener("focus", look); };
  }, [live.connected, preview, workspaceId, headers]);
  const tab = AGENTS.find(([id]) => id === client)?.[1] ?? "Your agent";
  const name = agentLabel(live.client, tab);
  const copy = async () => { try { await navigator.clipboard.writeText(ONBOARDING_PROMPT); toast("Copied. Paste it into " + name + "."); } catch { toast.error("Couldn't copy"); } };

  if (live.connected) {
    return (
      <Step title={`${name} is connected`} sub="Paste this in a new chat. Your agent runs your first GTM audit, every area scored red, yellow or green, then finishes the setup with you."
        visual={<AgentVisual client={client} prompt={ONBOARDING_PROMPT} connected />}>
        <div className="rounded-xl border border-border bg-card px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-foreground">{ONBOARDING_PROMPT}</div>
        <div className="mt-5 flex items-center gap-2">
          <button type="button" onClick={copy} className={cn(primary, "flex-1")}>Copy onboarding prompt</button>
          <button type="button" onClick={onDone} className="inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3 text-[13px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            Continue <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </Step>
    );
  }
  return (
    <Step title="Connect your agent" sub="Root works inside the AI you already use. Add it once and sign in. Your first GTM audit runs there."
      visual={<AgentVisual client={client} prompt={ONBOARDING_PROMPT} connected={false} />}>
      <div role="tablist" aria-label="Your agent" className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
        {AGENTS.map(([id, label, logo]) => (
          <button key={id} type="button" role="tab" aria-selected={client === id} onClick={() => setClient(id)}
            className={cn("flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-[12px] transition-colors", client === id ? "bg-card font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            <ClientLogo id={logo} size={18} />{label}
          </button>
        ))}
      </div>
      <ol className="mt-5 flex flex-col gap-3.5">
        {agentSteps(client).map((st, i) => (
          <li key={`${client}-${i}`} className="flex gap-3">
            <span className="flex size-5 flex-none items-center justify-center rounded-full bg-muted text-[11.5px] font-medium tabular-nums text-muted-foreground">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-relaxed text-foreground">{st.label}</p>
              {st.code && <CodeSnippet className="mt-1.5" code={st.code} />}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-[12.5px] text-muted-foreground">
        <a href={`/install/${INSTALL_PAGE[client]}.md`} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">Full steps for {tab}</a>
        {" · "}
        <a href="/install.md" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">Another agent (Codex, Copilot Studio, Slack)</a>
      </p>
      <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Waiting for {tab} to connect. This page notices.</p>
      <button type="button" onClick={onDone} className="mt-4 h-9 w-full rounded-[10px] text-[13px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
        Skip for now
      </button>
    </Step>
  );
}

/** A made-up address for each inbox the preview adds: work first, then private ones. */
function previewInbox(n: number) {
  return n === 0 ? "you@acme.com" : n === 1 ? "you@gmail.com" : `you+${n}@gmail.com`;
}

/** The progress dots the frame shows, from the page (GET-1426). */
const DotsContext = createContext<React.ReactNode>(null);

/** One step in the left/right frame (GET-1426): the step left, its picture right. */
function Step({ title, sub, children, visual }: { title: string; sub: string; children: React.ReactNode; visual: React.ReactNode }) {
  const dots = useContext(DotsContext);
  return <WelcomeFrame dots={dots} title={title} sub={sub} visual={visual}>{children}</WelcomeFrame>;
}

/** Name and domain. The logo shows as soon as the domain reads as one. */
function WorkspaceStep({ run, workspace, headers, onSaved, preview, authToken: _authToken, onLinks, onRepo }: {
  run: FirstRun; workspace: { id?: string; name?: string }; headers: Record<string, string>; onSaved: () => void;
  /** Preview: saving only moves on, with the domain typed and what was handed over. */
  preview?: (website: string, own: OwnSources | null) => void;
  /** The session token (kept for the props' shape; the repo read goes through `headers`). */
  authToken: string;
  /** The links pasted (GET-1518), handed to the research at step 2. */
  onLinks: (links: string[]) => void;
  /** The repo picked (GET-1543), handed to the research at step 2 and read there once. */
  onRepo: (repo: RepoSource | null) => void;
}) {
  const { userData } = useAuth();
  const team = activeTeam(userData);
  // Your own full name first (GET-1229): it's how Root tells you apart from the people you email.
  const [person, setPerson] = useState(String(userData?.user?.name ?? "").trim());
  const [domain, setDomain] = useState(run.domain ?? "");
  const clean = cleanDomain(domain);
  const fallbackName = /'s (Team|Workspace)$|^My (Team|Workspace)$/.test(workspace.name ?? "") ? "" : (workspace.name ?? "");
  const [name, setName] = useState(fallbackName || nameFromDomain(run.domain));
  const [busy, setBusy] = useState(false);
  // What they already wrote down (GET-1518): a repo to read (GET-1543: read, never synced) and links.
  const [picked, setPicked] = useState<{ src: RepoSource; files: string[]; line: string } | null>(null);
  const repo = picked?.src.repo ?? null;
  const [linkText, setLinkText] = useState("");
  const pasted = parseLinks(linkText);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!person.trim() || !name.trim() || !clean || !workspace.id) return;
    onLinks(pasted.links);
    onRepo(picked?.src ?? null);
    if (preview) { preview(clean, repo || pasted.links.length ? { repo, links: pasted.links } : null); return; }
    setBusy(true);
    try {
      const me = await fetch(`${apiUrl}/api/users/me`, { method: "PATCH", headers, body: JSON.stringify({ name: person.trim() }) });
      if (!me.ok) throw new Error();
      const ws = await fetch(`${apiUrl}/api/workspaces/${workspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: name.trim(), website: `https://${clean}` }) });
      if (!ws.ok) throw new Error();
      if (team?.id) await fetch(`${apiUrl}/api/teams/${team.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: name.trim() }) }).catch(() => {});
      onSaved();
    } catch { toast.error("Couldn't save that. Try again."); }
    setBusy(false);
  };

  return (
    <Step title="Create your Brain" sub="Your name, then your company's name and its website. Your GTM Brain is researched from it next." visual={<CompanyVisual name={name} domain={clean} />}>
      {/* No "already on Root, join instead" offer (Bennet, 2026-11-18, GET-1426): invites bring teammates in. */}
      <form onSubmit={save} className="flex flex-col gap-5">
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium text-muted-foreground">Your name</span>
          <input autoFocus value={person} onChange={(e) => setPerson(e.target.value)} placeholder="Jane Doe" maxLength={80} autoComplete="name" className={input} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium text-muted-foreground">Company name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme" maxLength={80} className={input} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium text-muted-foreground">Company website</span>
          <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="acme.com" inputMode="url" autoCapitalize="none" spellCheck={false}
            onBlur={() => { if (clean && !name.trim()) setName(nameFromDomain(clean)); }} className={input} />
        </label>
        <WrittenDown picked={picked} onPick={setPicked} linkText={linkText} onLinkText={setLinkText} pasted={pasted}
          readRepo={preview
            ? (src) => new Promise((ok) => setTimeout(() => ok({ files: DEMO_REPO_FILES.map((f) => (src.paths[0] ? `${src.paths[0]}/${f}` : f)), found: DEMO_REPO_FILES.length, paths: src.paths }), 900))
            : async (src) => {
              const r = await fetch(`${apiUrl}/api/brain/setup/repo?workspaceId=${encodeURIComponent(String(workspace.id ?? ""))}`, {
                method: "POST", headers, body: JSON.stringify({ workspaceId: workspace.id, repo: src.repo, token: src.token, paths: src.paths }),
              }).catch(() => null);
              const out = await r?.json().catch(() => ({})) ?? {};
              if (!r?.ok) return { error: out.error || "Couldn't read the repo." };
              return { files: out.files ?? [], found: out.found ?? 0, paths: out.paths ?? src.paths, repo: out.repo };
            }}
          demo={!!preview} />
        <button type="submit" disabled={busy || !person.trim() || !name.trim() || !clean} className={cn(primary, "mt-3")}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Continue <ArrowRight className="h-4 w-4" /></>}
        </button>
      </form>
    </Step>
  );
}

/**
 * "Already have this written down?" (GET-1518), closed until opened: a GitHub repo to read and a few
 * links. The repo is read, never synced (GET-1543): Connect only checks what would be read; the server
 * reads it once when the research starts, and nothing is written to it. Where the Brain lives in git is
 * Settings › Repository, after onboarding. Untouched, step 1 is exactly what it was.
 */
type RepoRead = { files: string[]; found: number; paths: string[]; repo?: string } | { error: string };
function WrittenDown({ picked, onPick, linkText, onLinkText, pasted, readRepo, demo }: {
  picked: { src: RepoSource; files: string[]; line: string } | null;
  onPick: (p: { src: RepoSource; files: string[]; line: string } | null) => void;
  linkText: string; onLinkText: (t: string) => void;
  pasted: { links: string[]; extra: number };
  /** What the repo would give the research: its files, or why it can't be read. Nothing is kept. */
  readRepo: (src: RepoSource) => Promise<RepoRead>;
  demo: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ repo: demo ? DEMO_REPO : "", folders: "", token: "" });
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = cleanRepo(form.repo);
  const connect = async () => {
    if (!name || (!form.token.trim() && !demo)) return;
    setChecking(true); setError(null);
    const src: RepoSource = { repo: name, token: form.token.trim(), branch: null, paths: parseFolders(form.folders) };
    const r = await readRepo(src).catch(() => ({ error: "Couldn't read the repo." }));
    setChecking(false);
    if ("error" in r) { setError(r.error); return; }
    if (!r.files.length) { setError(repoReadLine(r)); return; }
    onPick({ src: { ...src, repo: r.repo ?? name, paths: r.paths }, files: r.files, line: repoReadLine(r) });
    setAdding(false);
  };
  return (
    <div className="-mt-1">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground">
        Already have this written down?<span className="font-normal text-muted-foreground/70">(optional)</span>
        <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-3 animate-in fade-in slide-in-from-top-1 duration-200">
          <p className="text-[12px] leading-relaxed text-muted-foreground">Your ICP, personas or messaging in a repo or a doc. The research starts from them and fills the gaps from the web.</p>
          <div className="rounded-xl border border-hairline bg-card px-3.5 py-3">
            <div className="flex items-center gap-3">
              <span className="flex size-8 flex-none items-center justify-center rounded-lg border border-hairline"><Github className="h-4 w-4" strokeWidth={1.8} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium">{picked?.src.repo ?? "GitHub repo"}</span>
                <span className={cn("block text-[12px] text-muted-foreground", picked ? "leading-snug" : "truncate")}>{picked ? picked.line : "Read once. Nothing is written to it."}</span>
              </span>
              {picked
                ? <button type="button" onClick={() => onPick(null)} className="text-[12px] text-muted-foreground hover:text-foreground">Remove</button>
                : !adding && <button type="button" onClick={() => setAdding(true)} className={rowButton}>Connect</button>}
            </div>
            {adding && !picked && (
              <div className="mt-3 flex flex-col gap-2">
                <input autoFocus value={form.repo} onChange={(e) => { setForm({ ...form, repo: e.target.value }); setError(null); }} placeholder="owner/repo" aria-label="Repository"
                  spellCheck={false} autoCapitalize="none" className={cn(input, "h-9 font-mono text-[12.5px]")} />
                <input value={form.folders} onChange={(e) => { setForm({ ...form, folders: e.target.value }); setError(null); }} placeholder="Folders to read, like docs/gtm (empty: the whole repo)" aria-label="Folders"
                  spellCheck={false} autoCapitalize="none" className={cn(input, "h-9 font-mono text-[12.5px]")} />
                <input type="password" autoComplete="off" spellCheck={false} value={form.token} onChange={(e) => { setForm({ ...form, token: e.target.value }); setError(null); }}
                  placeholder={demo ? "Not needed in the preview" : "github_pat_…"} aria-label="GitHub token" className={cn(input, "h-9 text-[12.5px]")} />
                <div className="flex items-center justify-between gap-3 text-[12px]">
                  {error ? <span className="text-destructive">{error}</span> : (
                    <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">
                      A fine-grained token, Contents: read only<ArrowUpRight className="h-3 w-3" />
                    </a>
                  )}
                  <span className="flex flex-none items-center gap-3">
                    <button type="button" onClick={() => { setAdding(false); setError(null); }} className="text-muted-foreground hover:text-foreground">Cancel</button>
                    <button type="button" onClick={() => void connect()} disabled={!name || (!form.token.trim() && !demo) || checking}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-2.5 text-[12.5px] font-medium text-background disabled:opacity-40">
                      {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Connect"}
                    </button>
                  </span>
                </div>
              </div>
            )}
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-medium text-muted-foreground">Links</span>
            <textarea value={linkText} onChange={(e) => onLinkText(e.target.value)} rows={2} spellCheck={false} autoCapitalize="none"
              placeholder={demo ? "acme.notion.site/ICP" : "Notion, Google Docs, any page. One per line."}
              className={cn(input, "h-auto min-h-[64px] resize-none py-2 text-[13px] leading-relaxed")} />
            {pasted.links.length > 0 && (
              <span className="flex flex-wrap gap-1.5">
                {pasted.links.map((u) => <span key={u} className="rounded-md bg-muted px-1.5 py-0.5 text-[11.5px] text-muted-foreground">{linkLabel(u)}</span>)}
                {pasted.extra > 0 && <span className="px-1 py-0.5 text-[11.5px] text-muted-foreground">{MAX_LINKS} at most, {pasted.extra} left out</span>}
              </span>
            )}
            <span className="text-[11.5px] text-muted-foreground/80">Shared so anyone with the link can view. Private pages can't be read.</span>
          </label>
        </div>
      )}
    </div>
  );
}

/** A teammate who joined skips the workspace step, so their full name is asked here when the
 *  profile has only a first name (GET-1229). Saves when they leave the field. */
function YourName({ headers, initial, onSaved }: { headers: Record<string, string>; initial: string; onSaved: () => void }) {
  const [value, setValue] = useState(initial.trim());
  const save = () => {
    const name = value.trim();
    if (!name || name === initial.trim()) return;
    fetch(`${apiUrl}/api/users/me`, { method: "PATCH", headers, body: JSON.stringify({ name }) })
      .then((r) => { if (r.ok) onSaved(); else toast.error("Couldn't save your name."); })
      .catch(() => toast.error("Couldn't save your name."));
  };
  return (
    <label className="mb-6 flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-muted-foreground">Your full name</span>
      <input value={value} onChange={(e) => setValue(e.target.value)} onBlur={save} placeholder="Jane Doe" maxLength={80} autoComplete="name" className={input} />
    </label>
  );
}


function CompanyTile({ domain, name, logo, size = "lg" }: { domain: string | null; name: string; logo?: string | null; size?: "sm" | "lg" }) {
  const src = logo ?? (domain ? faviconUrl(domain, 128) : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className={cn("flex flex-none items-center justify-center overflow-hidden rounded-xl bg-card font-semibold text-muted-foreground shadow-[inset_0_0_0_1px_hsl(var(--border)/0.7)]",
      size === "lg" ? "h-14 w-14 text-[18px]" : "h-8 w-8 rounded-lg text-[13px]")}>
      {src && !failed
        ? <img src={src} alt="" onError={() => setFailed(true)} className={size === "lg" ? "h-8 w-8 object-contain" : "h-[18px] w-[18px] object-contain"} />
        : (name.trim().charAt(0).toUpperCase() || "?")}
    </span>
  );
}

/** The setting-up screen (GET-1192), like Twenty's: the logo turning, and one step at a time as a title and
 *  a grey line, then Home. 3 seconds a line, 15 seconds at most in all (GET-1195, GET-1204).
 *
 *  The steps run off one start time and one interval, and onDone sits in a ref: the parent re-renders
 *  every few seconds (the checklist poll) with a new inline onDone, and that must not restart a step. */
function SettingUp({ name, domain, headers, onDone, preview = false }: { name: string; domain: string | null; headers: Record<string, string>; onDone: () => void; preview?: boolean }) {
  const lines = useMemo(() => setupLines(domain), [domain]);
  const per = setupStepMs(lines.length);
  const [at, setAt] = useState(0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const savedRef = useRef(preview);
  const posted = useRef(false);

  // Mark the first run done once. The retries keep going after the screen moves on: Home must not
  // wait for a slow save, and the save must not be dropped because Home opened.
  useEffect(() => {
    if (preview) { savedRef.current = true; return; }
    if (posted.current) return;
    posted.current = true;
    const done = (tries = 0): Promise<void> => fetch(`${apiUrl}/api/onboarding/first-run/done`, { method: "POST", headers, body: "{}" })
      .then((r) => { if (!r.ok && tries < 3) return new Promise<void>((ok) => setTimeout(() => ok(done(tries + 1)), 800)); savedRef.current = true; })
      .catch(() => { savedRef.current = true; });
    void done();
  }, [headers, preview]);

  useEffect(() => {
    const start = Date.now();
    const total = per * lines.length;
    let fired = false;
    const tick = () => {
      const t = Date.now() - start;
      setAt(Math.min(lines.length - 1, Math.floor(t / per)));
      // Each line shows for `per`; Home opens after the last one once the save is in, and at
      // SETUP_MAX_MS whatever happens.
      if (!fired && t >= total && (savedRef.current || t >= SETUP_MAX_MS)) { fired = true; clearInterval(id); onDoneRef.current(); }
    };
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [per, lines.length]);

  // A checklist ticking off one line at a time (GET-1428), in the same frame as the steps.
  return (
    <Step title="Setting up Root" sub="A few seconds. The sync keeps running in the background." visual={<SetupVisual name={name} domain={domain} at={at} total={lines.length} />}>
      <ol aria-live="polite" className="flex flex-col gap-3.5">
        {lines.map((l, i) => (
          <li key={l.label} className={cn("flex items-start gap-3 transition-opacity duration-500", i > at && "opacity-35")}>
            <span className="mt-0.5 flex size-5 flex-none items-center justify-center">
              {i < at || (i === at && at === lines.length - 1) ? <Check className="size-4 text-positive" strokeWidth={2.4} />
                : i === at ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <span className="size-1.5 rounded-full bg-border" />}
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] text-foreground">{l.label}</span>
              <span className="block text-[12.5px] text-muted-foreground">{l.detail}</span>
            </span>
          </li>
        ))}
      </ol>
    </Step>
  );
}
