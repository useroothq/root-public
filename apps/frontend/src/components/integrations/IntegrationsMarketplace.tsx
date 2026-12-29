// The Integrations marketplace (GET-1934): one page of every tool. A search box, the Recommended
// board (what every deal needs, GET-1933), the tools already connected, then every tool by section
// in two columns of rows. Presentational only: Integrations.tsx owns the data and the connect flows.
import * as React from "react";
import { Check, Lock, Plus, Search } from "lucide-react";
import { IntegrationLogo, type AvailableProvider } from "@/components/mind/entities";
import { sectionHintCls, sectionTitleCls } from "@/components/settings/SettingsKit";
import { cn } from "@/lib/utils";
import { marketLine, marketplaceSections, recommendedTools } from "./marketplaceModel";
import type { TileState } from "./AddIntegrationDialog";

type Tool = AvailableProvider & { coming_soon?: boolean };

export function IntegrationsMarketplace({ tools, isConnected, tileState, onAdd, connected, connectedCount, top }: {
  /** Every tool this viewer is offered, coming-soon cards included. */
  tools: Tool[];
  isConnected: (p: Tool) => boolean;
  tileState: (p: Tool) => TileState;
  /** Open this tool's connect step. */
  onAdd: (p: Tool) => void;
  /** The connected tools' cards (a SourceGrid), shown under Recommended. */
  connected: React.ReactNode;
  connectedCount: number;
  /** Anything that must sit above the board (the Integration Engine setup card). */
  top?: React.ReactNode;
}) {
  const [q, setQ] = React.useState("");
  const sentinel = React.useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = React.useState(false);
  React.useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const searching = q.trim().length > 0;
  const sections = React.useMemo(() => marketplaceSections(tools, q), [tools, q]);
  const recommended = React.useMemo(() => recommendedTools(tools), [tools]);
  // The board's art: the recommended tools, then the CRM and Slack they sit beside.
  const art = React.useMemo(() => [...recommended, ...["hubspot", "slack"].map((n) => tools.find((p) => p.name === n)).filter((p): p is Tool => !!p)], [recommended, tools]);
  const row = (p: Tool, dense = false) => (
    <MarketRow key={p.name} tool={p} dense={dense} connected={isConnected(p)} state={tileState(p)} onAdd={() => onAdd(p)} />
  );

  return (
    <div className="flex flex-col">
      {/* The search stays at the top while the page scrolls (GET-1934); a hairline shows once it floats. */}
      <div ref={sentinel} aria-hidden className="h-0" />
      <div className={cn("sticky top-0 z-20 -mx-4 bg-background px-4 py-3 transition-shadow duration-fast sm:-mx-10 sm:px-10",
        stuck && "shadow-[0_1px_0_hsl(var(--border)/0.7)]")}>
        <label className="flex h-10 items-center gap-2.5 rounded-full border border-hairline bg-muted/50 px-4 text-muted-foreground transition-colors duration-fast focus-within:border-border focus-within:bg-card">
          <Search className="size-4 shrink-0" strokeWidth={1.7} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search integrations"
            aria-label="Search integrations"
            className="w-full min-w-0 border-0 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground" />
        </label>
      </div>

      {top && <div className="mt-3">{top}</div>}

      {!searching && recommended.length > 0 && (
        <FeatureBoard id="market-recommended" className="mt-3" eyebrow="Recommended" title="Start with what every deal needs"
          blurb="Your calendar and email show who met and when. A note-taker gives Root what the buyer actually said." art={art}>
          {recommended.map((p) => row(p, true))}
        </FeatureBoard>
      )}

      {!searching && connectedCount > 0 && (
        <section className="mt-11" aria-labelledby="market-connected">
          <h2 id="market-connected" className={sectionTitleCls}>Connected</h2>
          <p className={sectionHintCls}>What Root reads today, and how far each history read has got.</p>
          <div className="mt-4">{connected}</div>
        </section>
      )}

      {sections.map((s) => (
        <section key={s.key} className="mt-11" aria-labelledby={`market-${s.key}`}>
          <h2 id={`market-${s.key}`} className={sectionTitleCls}>{s.title}</h2>
          <p className={sectionHintCls}>{s.blurb}</p>
          <div className="mt-3 grid gap-x-8 gap-y-0.5 sm:grid-cols-2">{s.tools.map((p) => row(p))}</div>
        </section>
      ))}

      {searching && sections.length === 0 && (
        <p className="mt-10 text-center text-[13px] text-muted-foreground">No integration matches “{q.trim()}”.</p>
      )}
    </div>
  );
}

// Where the logos float on the board's art panel, as % of the panel: [left, top, size px, tilt deg].
const FLOAT: [number, number, number, number][] = [
  [41, 38, 88, 0],                                   // the centre, the first recommended tool
  [8, 14, 64, -6], [44, 7, 60, 4], [76, 12, 64, -3], // top row
  [6, 60, 60, 5], [24, 34, 52, -4], [74, 60, 60, -5], [62, 40, 48, 6], // around it
];

/** A board after the Integrations page's Recommended one (GET-1934): logos floating on the brand
 *  wash at the left, a title, a line and rows at the right. */
export function FeatureBoard({ id, eyebrow, title, blurb, art: logos, children, className }: {
  id: string; eyebrow: string; title: string; blurb: string;
  /** The logos on the art panel, the first one big in the middle. */
  art: { name: string; display_name: string; logo_url?: string | null }[];
  children: React.ReactNode; className?: string;
}) {
  const art = logos.slice(0, FLOAT.length);
  return (
    <section aria-labelledby={id}
      className={cn("grid overflow-hidden rounded-[20px] border border-hairline bg-card shadow-[0_1px_2px_rgba(20,20,18,0.03)] md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]", className)}>
      <div aria-hidden
        className="relative min-h-[220px] overflow-hidden bg-[radial-gradient(120%_90%_at_20%_10%,hsl(var(--brand)/0.16),transparent_60%),radial-gradient(90%_80%_at_90%_100%,hsl(var(--brand)/0.10),transparent_65%)] bg-muted/40 md:min-h-[320px]">
        {art.map((p, i) => {
          const [left, top, size, tilt] = FLOAT[i];
          return (
            <span key={p.name}
              className={cn("absolute flex items-center justify-center rounded-[18px] bg-card shadow-[0_8px_24px_-8px_rgba(20,20,18,0.18),0_1px_2px_rgba(20,20,18,0.06)]",
                i === 0 && "ring-2 ring-[hsl(var(--brand)/0.55)] ring-offset-4 ring-offset-transparent")}
              style={{ left: `${left}%`, top: `${top}%`, width: size, height: size, transform: `rotate(${tilt}deg)` }}>
              <IntegrationLogo url={p.logo_url ?? undefined} name={p.display_name} size={Math.round(size * 0.5)} />
            </span>
          );
        })}
      </div>
      <div className="flex flex-col px-5 py-6 sm:px-7">
        <span className="text-[12px] font-medium text-muted-foreground">{eyebrow}</span>
        <h2 id={id} className="mt-1 text-[21px] font-semibold leading-tight tracking-[-0.015em] text-foreground">{title}</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{blurb}</p>
        <div className="-mx-2 mt-4 flex flex-col gap-0.5">{children}</div>
      </div>
    </section>
  );
}

function MarketRow({ tool, connected, state, onAdd, dense }: {
  tool: Tool; connected: boolean; state: TileState; onAdd: () => void; dense?: boolean;
}) {
  const soon = state === "soon";
  return (
    <CatalogRow logoUrl={tool.logo_url} name={tool.display_name} line={soon ? "Coming soon" : marketLine(tool)}
      onAdd={onAdd} dense={dense} connected={connected} soon={soon} locked={state === "locked"}
      label={soon ? `${tool.display_name}, coming soon` : connected ? `Add another ${tool.display_name} account` : `Connect ${tool.display_name}`} />
  );
}

/** One row of a catalogue (GET-1934): logo, name, one line, a + on the right. Integrations and
 *  Webhooks both list what you can add with it. */
export function CatalogRow({ logoUrl, name, line, onAdd, label, dense, connected, soon, locked, busy }: {
  logoUrl?: string | null; name: string; line: string; onAdd: () => void; label: string;
  dense?: boolean; connected?: boolean; soon?: boolean; locked?: boolean; busy?: boolean;
}) {
  return (
    <button type="button" onClick={onAdd} disabled={soon || busy} aria-label={label}
      className={cn(
        "group flex w-full min-w-0 items-center gap-3.5 rounded-xl px-2 text-left transition-colors duration-fast",
        dense ? "py-2" : "py-3",
        soon ? "cursor-default" : "hover:bg-hover focus-visible:bg-hover",
        busy && "opacity-60",
      )}>
      <span className={cn("flex shrink-0 items-center justify-center", soon && "opacity-60")}>
        <IntegrationLogo url={logoUrl ?? undefined} name={name} size={dense ? 30 : 38} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("truncate font-medium text-foreground", dense ? "text-[13px]" : "text-[14px]")}>{name}</span>
          {connected && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[hsl(var(--positive)/0.1)] px-1.5 py-px text-[11px] font-medium text-positive">
              <Check className="size-3" strokeWidth={2.2} />Connected
            </span>
          )}
        </span>
        <span className={cn("truncate text-muted-foreground", dense ? "text-[12px]" : "text-[12.5px]")}>{line}</span>
      </span>
      <span aria-hidden className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors duration-fast",
        !soon && "group-hover:bg-card group-hover:text-foreground group-hover:shadow-[0_0_0_1px_hsl(var(--border))]",
      )}>
        {soon ? null : locked ? <Lock className="size-[14px]" strokeWidth={1.8} /> : <Plus className="size-[17px]" strokeWidth={1.7} />}
      </span>
    </button>
  );
}
