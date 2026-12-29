// Home (GET-1361, GET-1648, GET-1868): the walkthrough, then connecting your agent inline: pick Claude,
// ChatGPT, Grokbot or any MCP client and follow its steps, ending on the first message, which starts the
// onboarding in the agent (GTM Brain, audit, roadmap; GET-1865). The brain itself lives at /brain.
import { useState } from "react";
import { Play, Settings2 } from "lucide-react";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { HomeAbout } from "@/components/home/HomeAbout";
import { HomeOverviewMain } from "@/components/home/HomeOverviewMain";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useT } from "@/i18n";

// The walkthrough (GET-1648): a link to the video, set per deploy. Unset, the card says it is coming.
const WALKTHROUGH_URL: string = import.meta.env.VITE_WALKTHROUGH_URL ?? "";

export default function HomeLanding() {
  const t = useT();
  useTopBarCrumbs([{ label: t("shell.homePage.title") }]);

  return (
    <div className="h-full min-h-0 w-full overflow-y-auto bg-background">
      <div className="repo-home mx-auto flex h-full min-h-0 w-full max-w-[1060px] gap-6 px-5 py-5">
        <HomeOverviewMain tools={
          <Dialog>
            <DialogTrigger className="inline-flex h-8 items-center gap-2 rounded-md border border-border bg-card px-3 text-[13px] lg:hidden">
              <Settings2 className="size-4" /> Workspace
            </DialogTrigger>
            <DialogContent className="max-h-[85dvh] max-w-[540px] overflow-y-auto">
              <DialogTitle>Workspace</DialogTitle>
              <WorkspaceDetails />
            </DialogContent>
          </Dialog>
        } />
        <div className="hidden min-h-0 w-[268px] shrink-0 overflow-y-auto overscroll-contain lg:block">
          <WorkspaceDetails />
        </div>
      </div>
    </div>
  );
}

function WorkspaceDetails() {
  return (
    <div className="space-y-4">
      <HomeAbout />
      {WALKTHROUGH_URL && <Walkthrough />}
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
