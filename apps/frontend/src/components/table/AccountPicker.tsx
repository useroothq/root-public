// The Account cell on Contacts (GET-1174): click it to search the workspace's accounts and put the
// person at one, open the account they are at, or take them off it.
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, Search, X } from "lucide-react";
import { EntityAvatar } from "@/components/EntityAvatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export interface PickedAccount { id: string; name: string; domain: string | null }

export function AccountPicker({ current, onPick, onOpen, children }: {
  current: PickedAccount | null; onPick: (a: PickedAccount | null) => Promise<void>; onOpen?: (id: string) => void; children: ReactNode;
}) {
  const tr = useT();
  const { ws, call } = useApi();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [i, setI] = useState(0);
  const t = q.trim();
  const results = useQuery({ queryKey: ["account-picker", ws, t], enabled: open && !!ws && t.length > 0, staleTime: 20_000,
    queryFn: () => call<{ results: { id: string; name: string; sub: string | null; domain?: string | null }[] }>(`/api/memory/unfiled/search?kind=company&q=${encodeURIComponent(t)}`)
      .then((r) => r.results) });
  // The account they are at stays in the results, ticked: hiding it read as "no account matches".
  const hits = (t ? results.data ?? [] : []).slice(0, 8);
  const pick = async (a: PickedAccount | null) => {
    setBusy(true);
    try { await onPick(a); setOpen(false); setQ(""); } finally { setBusy(false); }
  };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button type="button" onClick={(e) => e.stopPropagation()} className="flex h-full w-full min-w-0 items-center text-left">{children}</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <label className="flex h-8 items-center gap-2 border-b border-hairline px-1.5 pb-1">
          <Search className="h-3.5 w-3.5 text-muted-foreground" />
          <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} placeholder={tr("records.pickers.searchAccounts")}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(i - 1, 0)); }
              else if (e.key === "Enter" && hits[i] && hits[i].id !== current?.id) void pick({ id: hits[i].id, name: hits[i].name, domain: hits[i].domain ?? hits[i].sub ?? null });
            }}
            className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/60" />
        </label>
        <div className="max-h-64 overflow-y-auto pt-1">
          {!t && current && (
            <div className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px]">
              <EntityAvatar kind="company" name={current.name} domain={current.domain} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" />
              <span className="truncate">{current.name}</span>
              <span className="flex-1" />
              {onOpen && <button type="button" onClick={() => { setOpen(false); onOpen(current.id); }} title={tr("records.pickers.openNamed", { name: current.name })}
                className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><ArrowUpRight className="h-3.5 w-3.5" /></button>}
              <button type="button" disabled={busy} onClick={() => void pick(null)} title={tr("records.pickers.takeOff")}
                className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
            </div>
          )}
          {!t && !current && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">{tr("records.pickers.typeNameOrDomain")}</p>}
          {hits.map((h, k) => (
            <button key={h.id} type="button" disabled={busy} onMouseEnter={() => setI(k)}
              onClick={() => { if (h.id === current?.id) { setOpen(false); return; } void pick({ id: h.id, name: h.name, domain: h.domain ?? h.sub ?? null }); }}
              className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]", k === i && "bg-hover")}>
              <EntityAvatar kind="company" name={h.name} domain={h.domain ?? h.sub} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" />
              <span className="truncate">{h.name}</span>
              {h.id === current?.id ? <Check className="ml-auto h-3.5 w-3.5 flex-shrink-0 text-foreground" />
                : h.sub && h.sub !== h.name && <span className="ml-auto truncate pl-2 text-[11.5px] text-muted-foreground">{h.sub}</span>}
            </button>
          ))}
          {t && results.isSuccess && !hits.length && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">{tr("records.pickers.noAccountMatches")}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
