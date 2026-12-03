// Book a guided setup, in the top bar's right corner (GET-1421). It was a step of /welcome; the new
// onboarding (GET-1417) keeps the first run to the Brain, tools, audit and agent, and the call is
// one click away on every page instead. A cal.com link opens embedded in a dialog; any other
// contact link opens in a new tab. Hovering it says what the call is, like the Star button (GET-1748).
import * as React from "react";
import { CalendarDays } from "lucide-react";
import { contactUrl } from "@/config/contact";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/i18n";

const button = "inline-flex h-7 w-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-0 text-[12.5px] font-medium text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground sm:w-auto sm:px-2.5";

/** True when the contact link is a cal.com page, which can be embedded. */
function isCalLink(url: string): boolean {
  return /(^|\.)cal\.com\//.test(url.replace(/^https?:\/\//, ""));
}

/** The cal.com embed address for a booking link. */
function calEmbedUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}embed=true&layout=month_view`;
}

export function BookSetupButton() {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const url = contactUrl();
  const label = t("shell.bookSetup");
  const inner = (
    <>
      <CalendarDays className="h-3.5 w-3.5 sm:hidden" strokeWidth={1.9} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </>
  );

  const withTip = (trigger: React.ReactElement) => (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[240px] text-center">{t("shell.bookSetupHint")}</TooltipContent>
    </Tooltip>
  );

  if (!isCalLink(url)) {
    return withTip(<a href={url} target="_blank" rel="noopener noreferrer" aria-label={label} className={button}>{inner}</a>);
  }
  return (
    <>
      {withTip(<button type="button" aria-label={label} onClick={() => setOpen(true)} className={button}>{inner}</button>)}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[780px] p-3">
          <DialogTitle className="sr-only">{label}</DialogTitle>
          {open && <iframe title={label} src={calEmbedUrl(url)} className="h-[600px] w-full rounded-xl border border-border bg-card" />}
        </DialogContent>
      </Dialog>
    </>
  );
}
