// Home (GET-1361, GET-1362, GET-1648, GET-1760): how to use your GTM Brain. The GTM Brain card (counts and a small graph,
// GET-1411) is gone since GET-1436; the brain itself lives at /brain.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bot, Check, ChevronRight, ClipboardCheck, Copy, MessageSquare, Play, Plug } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { ConnectMcpPanel } from "@/components/connect/ConnectMcpDialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { freshAccessToken } from "@/lib/freshToken";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

async function get<T>(path: string): Promise<T> {
  const token = await freshAccessToken();
  const r = await fetch(`${apiUrl}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!r.ok) throw new Error(String(r.status));
  return r.json() as Promise<T>;
}

// The walkthrough (GET-1648): a link to the video, set per deploy. Unset, the card says it is coming.
const WALKTHROUGH_URL: string = import.meta.env.VITE_WALKTHROUGH_URL ?? "";

// Home (GET-1648): the walkthrough card on top, then setup as one card of numbered steps on a
// guide line. Hairline borders, no shadows, one accent (Connect).
// The steps (GET-1760) follow the agent's own setup: connect, the first GTM audit (its roadmap comes
// with it), then everyday use. The audit step carries the sentence to paste, naming the skill. Reading is a status line
// at the foot of the card, not a step.
export default function HomeLanding() {
  const t = useT();
  const { userData } = useAuth();
  const ws = userData?.workspace?.id ?? "";
  const navigate = useNavigate();
  useTopBarCrumbs([{ label: t("shell.homePage.title") }]);
  const q = encodeURIComponent(ws);

  const reading = useQuery({ queryKey: ["reading", ws], enabled: !!ws,
    queryFn: () => get<{ reading_off?: boolean; runners: { mine: boolean; online: boolean }[] }>(`/api/reading?workspaceId=${q}`) });

  const mineOnline = (reading.data?.runners ?? []).some((r) => r.mine && r.online);
  const readingState = reading.data?.reading_off ? t("shell.homePage.readingOff") : mineOnline ? t("shell.homePage.readingOn") : t("shell.homePage.readingNone");
  const openBtn = (to: string) => (
    <button type="button" onClick={() => navigate(to)}
      className="inline-flex h-7 flex-shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-[12px] font-medium text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground">
      {t("shell.homePage.open")}<ChevronRight className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <div className="flex min-h-full w-full justify-center px-4 pb-16 pt-[8vh] sm:px-8">
      <section className="w-full max-w-[680px]">
        <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">{t("shell.homePage.use")}</h1>

        <Walkthrough />

        <div className="mt-4 overflow-hidden rounded-xl border border-border bg-card">
          <div className="border-b border-hairline px-5 py-4">
            <h2 className="text-[14px] font-semibold text-foreground">{t("shell.homePage.setupTitle")}</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">{t("shell.homePage.setupHint")}</p>
          </div>
          <ol className="px-5 py-2">
            <Step n={1} icon={<Plug />} title={t("shell.homePage.connect")} hint={t("shell.homePage.connectHint")} action={<ConnectAgent />} />
            <Step n={2} icon={<ClipboardCheck />} title={t("shell.homePage.audit")} hint={t("shell.homePage.auditHint")}>
              <PromptLine text={t("shell.homePage.auditPrompt")} />
            </Step>
            <Step n={3} icon={<MessageSquare />} title={t("shell.homePage.work")} hint={t("shell.homePage.workHint")} last />
          </ol>
          <div className="flex items-center gap-3 border-t border-hairline px-5 py-3">
            <span className={mineOnline && !reading.data?.reading_off ? "text-positive" : "text-muted-foreground"}><Bot className="h-[14px] w-[14px]" /></span>
            <span className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">
              <span className="font-medium text-foreground">{t("shell.homePage.reading")}</span> · {readingState}
            </span>
            {openBtn("/settings?section=inference")}
          </div>
        </div>
      </section>
    </div>
  );
}

/** The walkthrough card: a dark thumbnail with a play mark, the title and one line, Watch on the right. */
function Walkthrough() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const has = !!WALKTHROUGH_URL;
  const embed = has ? embedUrl(WALKTHROUGH_URL) : null;
  const watch = () => { if (!has) return; if (embed) setOpen(true); else window.open(WALKTHROUGH_URL, "_blank", "noopener"); };
  return (
    <div className="mt-5 flex items-center gap-4 rounded-xl border border-border bg-card p-3 pr-4">
      <button type="button" onClick={watch} disabled={!has} aria-label={t("shell.homePage.watch")}
        className="group relative hidden h-[76px] w-[128px] flex-shrink-0 overflow-hidden rounded-lg bg-[#0c0c0d] text-left sm:block">
        <span aria-hidden className="absolute -right-6 -top-8 h-24 w-24 rounded-full bg-brand/40 blur-2xl" />
        <span className="absolute left-2.5 top-2 text-[9px] font-medium text-white/60">Root</span>
        <span className="absolute bottom-2 left-2.5 right-8 text-[10.5px] font-medium leading-tight text-white">{t("shell.homePage.walkThumb")}</span>
        <span className="absolute bottom-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-white/15 transition-colors group-hover:bg-white/25">
          <Play className="h-2.5 w-2.5 fill-white text-white" />
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-semibold text-foreground">{t("shell.homePage.walkTitle")}</div>
        <p className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">{t("shell.homePage.walkHint")}</p>
      </div>
      <button type="button" onClick={watch} disabled={!has}
        className="inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[12.5px] font-medium text-foreground transition-colors duration-fast hover:bg-hover disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-card">
        {has ? t("shell.homePage.watch") : t("shell.homePage.watchSoon")}<Play className="h-3.5 w-3.5" />
      </button>
      {embed && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-[880px] overflow-hidden p-0">
            <DialogTitle className="sr-only">{t("shell.homePage.walkTitle")}</DialogTitle>
            <div className="aspect-video w-full bg-black">
              {open && <iframe src={embed} title={t("shell.homePage.walkTitle")} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen className="h-full w-full" />}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** A YouTube or Loom link as its embed URL; anything else opens in a new tab. Pure. */
export function embedUrl(url: string): string | null {
  const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{6,})/.exec(url);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}?autoplay=1`;
  const loom = /loom\.com\/share\/([\w-]+)/.exec(url);
  if (loom) return `https://www.loom.com/embed/${loom[1]}?autoplay=1`;
  return null;
}

/** One numbered step on the guide line: the number (a check once done), title, hint, the action. */
function Step({ n, icon, title, hint, action, children, done = false, last = false }: { n: number; icon: React.ReactNode; title: string; hint: string; action?: React.ReactNode; children?: React.ReactNode; done?: boolean; last?: boolean }) {
  const t = useT();
  return (
    <li className="relative flex gap-3.5 py-3">
      {!last && <span aria-hidden className="absolute bottom-0 left-[13px] top-[42px] w-px bg-border" />}
      <span className={done
        ? "relative mt-0.5 flex h-[27px] w-[27px] flex-shrink-0 items-center justify-center rounded-full bg-positive/10 text-positive"
        : "relative mt-0.5 flex h-[27px] w-[27px] flex-shrink-0 items-center justify-center rounded-full border border-border bg-card text-[12px] font-medium tabular-nums text-ink-2"}>
        {done ? <Check className="h-3.5 w-3.5" aria-label={t("shell.homePage.done")} /> : n}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground">
            <span className="text-muted-foreground [&_svg]:h-[14px] [&_svg]:w-[14px]">{icon}</span>{title}
          </span>
          <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">{hint}</span>
          {children}
        </span>
        {action}
      </div>
    </li>
  );
}

/** The sentence to paste into the agent, with a copy button. */
function PromptLine({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked: the text is still there to select */ }
  };
  return (
    <span className="mt-2 flex items-center gap-2 rounded-md border border-border bg-muted/40 py-1 pl-2.5 pr-1">
      <span className="min-w-0 flex-1 select-all truncate text-[12.5px] text-foreground">{text}</span>
      <button type="button" onClick={copy}
        className="inline-flex h-6 flex-shrink-0 items-center gap-1 rounded px-2 text-[11.5px] font-medium text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground">
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}{copied ? t("shell.homePage.copied") : t("shell.homePage.copy")}
      </button>
    </span>
  );
}

function ConnectAgent() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="h-7 flex-shrink-0 rounded-md bg-brand px-2.5 text-[12px] font-medium text-brand-foreground transition-opacity duration-fast hover:opacity-90">{t("shell.homePage.connectButton")}</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[560px] overflow-hidden p-0">
          <DialogTitle className="sr-only">{t("shell.homePage.connect")}</DialogTitle>
          <ConnectMcpPanel />
        </DialogContent>
      </Dialog>
    </>
  );
}
