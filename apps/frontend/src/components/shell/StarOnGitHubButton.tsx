// Star Root on GitHub, in the top bar beside Book a call, on a self-hosted Root only (GET-1743).
// Someone running Root on their own server is who a star comes from; Cloud never shows it.
// A star and the GitHub logo, no text (GET-1748).
import { Github, Star } from "lucide-react";
import { usePlan } from "@/hooks/usePlan";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/i18n";

const ROOT_REPO_URL = "https://github.com/useroothq/root-public";

const button = "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2 text-[12.5px] font-medium text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground";

export function StarOnGitHubButton() {
  const t = useT();
  const { selfHosted } = usePlan();
  if (!selfHosted) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a href={ROOT_REPO_URL} target="_blank" rel="noopener noreferrer" aria-label={t("shell.starOnGitHub")} className={button}>
          <Star className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden />
          <Github className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden />
        </a>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[240px] text-center">{t("shell.starHint")}</TooltipContent>
    </Tooltip>
  );
}
