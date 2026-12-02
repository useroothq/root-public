// The /welcome steps' frame (GET-1426): Pancake's shape in Root's quiet design. One card, the step
// on the left (progress, a big title, one line, the fields) and on the right a still picture of what
// that step gives you. Pictures only: nothing on the right is a control, and none of it is real data.
import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { ClientLogo } from "@/components/connect/shared";
import { Logo } from "@/components/connect/ToolRow";
import { faviconUrl } from "@/lib/externalImages";
import { cn } from "@/lib/utils";

/** The progress dots: done, here, to come. */
export function StepDots({ steps, at }: { steps: string[]; at: string }) {
  const now = steps.indexOf(at);
  return (
    <ol aria-label="Steps" className="flex items-center gap-1.5">
      {steps.map((s, i) => (
        <li key={s} aria-current={s === at ? "step" : undefined}
          className={cn("h-1.5 rounded-full transition-all duration-300", s === at ? "w-5 bg-foreground" : i < now ? "w-1.5 bg-foreground/50" : "w-1.5 bg-border")} />
      ))}
    </ol>
  );
}

/** The frame: the step on the left, its picture on the right (from md up). */
export function WelcomeFrame({ dots, title, sub, children, visual, footer }: {
  dots: React.ReactNode; title: string; sub: string; children: React.ReactNode; visual: React.ReactNode; footer?: React.ReactNode;
}) {
  return (
    // Fits the window (GET-1428): the card fills what is left under the header, and only the step's own
    // column scrolls on a short screen.
    <div className="mx-auto flex min-h-0 w-full max-w-[1200px] flex-1 px-4 pb-5 pt-1 sm:px-6">
      <div className="grid min-h-0 w-full overflow-hidden rounded-[20px] border border-hairline bg-card shadow-[0_1px_2px_rgba(20,20,18,0.04)] md:grid-cols-2">
        <section className="flex min-h-0 flex-col overflow-y-auto px-6 py-6 sm:px-12">
          {dots}
          <div className="my-auto w-full max-w-[440px] py-6 animate-in fade-in slide-in-from-bottom-1 duration-300">
            <h1 className="text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] text-foreground">{title}</h1>
            <p className="mt-2.5 text-[14.5px] leading-relaxed text-muted-foreground">{sub}</p>
            <div className="mt-6">{children}</div>
          </div>
          {footer}
        </section>
        <aside aria-hidden className="hidden items-center justify-center border-l border-hairline bg-muted/40 p-10 md:flex">
          <div className="w-full max-w-[420px] animate-in fade-in duration-500">{visual}</div>
        </aside>
      </div>
    </div>
  );
}

const panel = "rounded-2xl border border-hairline bg-card shadow-[0_12px_32px_-18px_rgba(20,20,18,0.22)]";
const label = "text-[11.5px] text-muted-foreground";

/** Workspace: the company as it is typed, and the brain files it becomes next. */
export function CompanyVisual({ name, domain }: { name: string; domain: string | null }) {
  const src = domain ? faviconUrl(domain, 128) : null;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <div className="flex flex-col gap-3">
      <div className={cn(panel, "flex items-center gap-4 px-5 py-5")}>
        <span className="flex size-14 flex-none items-center justify-center overflow-hidden rounded-xl bg-muted/60 text-[20px] font-semibold text-muted-foreground">
          {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} className="size-8 object-contain" /> : (name.trim().charAt(0).toUpperCase() || "?")}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[18px] font-semibold tracking-[-0.01em] text-foreground">{name.trim() || "Your company"}</span>
          <span className="block truncate text-[13px] text-muted-foreground">{domain ?? "yourcompany.com"}</span>
        </span>
      </div>
      <div className={cn(panel, "px-5 py-4")}>
        <p className={label}>Your GTM Brain</p>
        <ul className="mt-2 flex flex-col">
          {["BRAIN.md", "COMPANY.md", "VALUE-PROP.md", "MARKET.md", "icp/", "personas/", "competitors/"].map((f, i) => (
            <li key={f} className="flex items-center gap-2 py-1 font-mono text-[12.5px] text-ink-2" style={{ opacity: 1 - i * 0.1 }}>
              <span className="size-1.5 rounded-full bg-foreground/25" />{f}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Google: who you write with and who you meet, read into accounts. */
export function MailVisual({ gmail, calendar }: { gmail: boolean; calendar: boolean }) {
  const rows: [string, string, string][] = [["D", "Dana Whitlow", "Re: pricing for next quarter"], ["M", "Marco Ruiz", "Security review notes"], ["P", "Priya Nair", "Intro to your RevOps lead"]];
  return (
    <div className="flex flex-col gap-3">
      <div className={cn(panel, "px-5 py-4")}>
        <div className="flex items-center gap-2"><Logo id="gmail_oauth" /><span className="text-[13px] font-medium text-foreground">Gmail</span><Tick on={gmail} /></div>
        <ul className="mt-3 flex flex-col gap-2.5">
          {rows.map(([i, who, what]) => (
            <li key={who} className="flex items-center gap-3">
              <span className="flex size-7 flex-none items-center justify-center rounded-full bg-muted text-[11.5px] font-medium text-muted-foreground">{i}</span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-[13px] text-foreground">{who}</span>
                <span className="block truncate text-[12px] text-muted-foreground">{what}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className={cn(panel, "px-5 py-4")}>
        <div className="flex items-center gap-2"><Logo id="google_calendar" /><span className="text-[13px] font-medium text-foreground">Calendar</span><Tick on={calendar} /></div>
        <ul className="mt-3 flex flex-col gap-2">
          {[["Thu 10:00", "Pricing call"], ["Fri 14:30", "Security review"]].map(([when, what]) => (
            <li key={what} className="flex items-center gap-3 text-[13px]">
              <span className="w-[72px] flex-none tabular-nums text-muted-foreground">{when}</span>
              <span className="truncate text-foreground">{what}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Meeting notes: a call, and what Root keeps from it. */
export function CallVisual({ connected }: { connected: string[] }) {
  const tools = ["fireflies", "granola", "fathom", "wispr"];
  return (
    <div className={cn(panel, "px-5 py-5")}>
      <div className="flex items-center gap-1.5">
        {tools.map((t) => <span key={t} className={cn("transition-opacity", connected.length && !connected.includes(t) && "opacity-40")}><Logo id={t} /></span>)}
      </div>
      <p className="mt-4 text-[15px] font-semibold tracking-[-0.01em] text-foreground">Pricing call</p>
      <p className="text-[12.5px] text-muted-foreground">32 min · 3 people</p>
      <ul className="mt-4 flex flex-col gap-3">
        {[["Objection", "Too expensive next to what they use now"], ["Competitor", "Named twice"], ["Next step", "Security review by Friday"]].map(([k, v]) => (
          <li key={k} className="flex flex-col gap-0.5 border-l-2 border-border pl-3">
            <span className={label}>{k}</span>
            <span className="text-[13px] text-foreground">{v}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The AI subscription: the runner starting on the person's own Codex or Claude. */
export function RunnerVisual({ agent, connected }: { agent: "codex" | "claude"; connected: boolean }) {
  return (
    <div className="overflow-hidden rounded-2xl bg-[#151514] shadow-[0_12px_32px_-18px_rgba(20,20,18,0.45)]">
      <div className="flex gap-1.5 px-4 py-3">{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-white/15" />)}</div>
      <pre className="whitespace-pre-wrap px-5 pb-5 font-mono text-[12.5px] leading-relaxed text-white/80">
        <span className="text-white/40">$ </span>npx @useroothq/cli runner install --agent {agent}{"\n"}
        <span className="text-emerald-400">✓</span> Signed in{"\n"}
        <span className="text-emerald-400">✓</span> Runner installed{"\n"}
        {connected ? <><span className="text-emerald-400">✓</span> Reading on your {agent === "codex" ? "Codex" : "Claude"} plan</> : <span className="text-white/40">Waiting for the runner…</span>}
      </pre>
    </div>
  );
}

function Tick({ on }: { on: boolean }) {
  return on ? <Check className="ml-auto size-4 text-positive" strokeWidth={2.4} /> : <span className="ml-auto size-2 rounded-full bg-border" />;
}

const AGENT_NAME: Record<string, string> = { claude: "Claude", "claude-code": "Claude Code", chatgpt: "ChatGPT", cursor: "Cursor" };

/** Connect your agent: the onboarding prompt pasted in, and the agent picking it up (GET-1428). */
export function AgentVisual({ client, prompt, connected }: { client: string; prompt: string; connected: boolean }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    setShown(0);
    if (!connected) return;
    const id = window.setInterval(() => setShown((n) => (n >= 4 ? n : n + 1)), 1100);
    return () => window.clearInterval(id);
  }, [client, connected]);
  if (!connected) {
    // Before the agent has called in: its logo, waiting (GET-1431).
    return (
      <div className={cn(panel, "flex flex-col items-center gap-4 px-6 py-10 text-center")}>
        <div className="flex items-center gap-3">
          <ClientLogo id={client === "claude-code" ? "claude" : client} size={28} />
          <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-pulse rounded-full bg-muted-foreground/50" style={{ animationDelay: `${i * 150}ms` }} />)}</span>
          <img src="/root-logo.svg" alt="" className="size-7" />
        </div>
        <p className="text-[13px] text-muted-foreground">Waiting for {AGENT_NAME[client] ?? "your agent"}</p>
      </div>
    );
  }
  const replies = ["Connected to Root.", "Read your GTM Brain: company, ICP, personas, competitors.", "Three accounts need you this week. Want the first one?"];
  return (
    <div className="flex flex-col gap-4">
      <div className="ml-10 rounded-2xl bg-card px-4 py-3 text-[13px] leading-relaxed text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border)/0.8)]">{prompt}</div>
      <div className="flex items-center gap-2">
        <ClientLogo id={client === "claude-code" ? "claude" : client} size={18} />
        <span className="text-[13px] font-medium text-foreground">{AGENT_NAME[client] ?? "Your agent"}</span>
      </div>
      <ul className="-mt-1 flex flex-col gap-2 pl-[26px]">
        {replies.slice(0, Math.max(0, shown - 1)).map((r) => (
          <li key={r} className="text-[13px] leading-relaxed text-ink-2 animate-in fade-in duration-500">{r}</li>
        ))}
        {shown < 4 && <li className="flex gap-1 py-1">{[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-pulse rounded-full bg-muted-foreground/50" style={{ animationDelay: `${i * 150}ms` }} />)}</li>}
      </ul>
    </div>
  );
}

/** Setting up: the same checklist, as the brain the person now has. */
export function SetupVisual({ name, domain, at, total }: { name: string; domain: string | null; at: number; total: number }) {
  return (
    <div className="flex flex-col gap-3">
      <CompanyVisual name={name} domain={domain} />
      <div className={cn(panel, "flex items-center gap-3 px-5 py-3.5 text-[13px]")}>
        {at >= total - 1 ? <Check className="size-4 text-positive" strokeWidth={2.4} /> : <Loader2 className="size-4 animate-spin text-muted-foreground" />}
        <span className="text-foreground">{at >= total - 1 ? "Ready" : "Setting up"}</span>
        <span className="ml-auto tabular-nums text-muted-foreground">{Math.min(at + 1, total)} of {total}</span>
      </div>
    </div>
  );
}
