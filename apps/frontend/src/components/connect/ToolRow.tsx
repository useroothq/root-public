// A tool as the setup screens show it (GET-622, GET-1189): its logo in a 28px tile, and a row with its
// name, a grey line, and Connected or a Connect button. Shared by Get started and the first-run pages.
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { toolName } from "@/lib/getStarted";

export const LOGO: Record<string, string> = {
  hubspot: "hubspot.svg", salesforce: "salesforce.svg", attio: "attio.svg", gmail_oauth: "gmail.svg", gmail: "gmail.svg",
  fireflies: "fireflies.svg", granola: "granola.svg", wispr: "wispr.png", fathom: "fathom.svg",
  google_calendar: "google-calendar.svg",
};

/** A tool's logo, in the 28px tile the board uses. */
export function Logo({ id }: { id: string }) {
  const file = LOGO[id];
  return (
    <span className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-hairline bg-card">
      {file
        ? <img src={`/provider-logos/${file}`} alt="" className="h-4 w-4 object-contain" />
        : <span className="text-[12px] font-semibold text-ink-2">{toolName(id).charAt(0)}</span>}
    </span>
  );
}

/** One tool as a row: logo, name, a grey line, and Connected or a Connect button. With no onConnect,
 *  a row not connected yet shows no button: something else on the page connects it (GET-1204). */
export function ToolRow({ id, sub, connected, onConnect, wrap = false }: { id: string; sub: string; connected: boolean; onConnect?: () => void; wrap?: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-hairline bg-card px-3.5 py-3">
      <Logo id={id} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{toolName(id)}</span>
        <span className={cn("block text-[12px] text-muted-foreground", !wrap && "truncate")}>{sub}</span>
      </span>
      {connected ? (
        <span className="inline-flex items-center gap-[5px] text-[12px] font-medium text-positive">
          <Check className="h-[13px] w-[13px]" strokeWidth={2.4} />Connected
        </span>
      ) : onConnect && (
        <button type="button" onClick={onConnect}
          className="inline-flex h-7 items-center rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium shadow-[0_1px_0_rgba(20,20,18,0.04)] transition-colors hover:bg-hover">
          Connect
        </button>
      )}
    </div>
  );
}
