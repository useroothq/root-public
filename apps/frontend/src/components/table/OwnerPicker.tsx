// The Account owner cell (GET-1174): click it to pick who owns the account from the workspace's
// members, instead of opening the account. Picking assigns them (POST /api/companies/:id/owner),
// which holds over whoever's tools brought the account in.
import { UserAvatar } from "@/components/ui/character-avatar";
import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { useWorkspaceMembers } from "@/components/ui/member-avatar";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function OwnerPicker({ accountId, current, onChanged, children }: {
  accountId: string; current: string | null; onChanged: (owner: { id: string; name: string } | null) => void; children: ReactNode;
}) {
  const tr = useT();
  const { call } = useApi();
  const members = useWorkspaceMembers();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const t = q.trim().toLowerCase();
  const shown = members.filter((m) => !t || m.name.toLowerCase().includes(t));
  const assign = async (m: { id: string; name: string }) => {
    if (m.name === current) { setOpen(false); return; }
    setBusy(true);
    try {
      await call(`/api/companies/${accountId}/owner`, { method: "POST", body: JSON.stringify({ user_id: m.id }) });
      onChanged(m);
      toast(tr("records.pickers.ownsNow", { name: m.name }));
      setOpen(false); setQ("");
    } catch { toast.error(tr("records.pickers.couldNotChangeOwner")); } finally { setBusy(false); }
  };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button type="button" onClick={(e) => e.stopPropagation()} title={tr("records.pickers.changeOwner")}
          className="flex h-full w-full min-w-0 items-center text-left">{children}</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-1.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        {members.length > 5 && (
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("records.pickers.searchPeople")}
            className="mb-1 h-8 w-full border-b border-hairline bg-transparent px-1.5 text-[13px] outline-none placeholder:text-muted-foreground/60" />
        )}
        {shown.map((m) => (
          <button key={m.id} type="button" disabled={busy} onClick={() => void assign(m)}
            className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover", m.name === current && "font-medium")}>
            <UserAvatar id={m.id} name={m.name} src={m.avatar} size={18} />
            <span className="truncate">{m.name}</span>
            {m.name === current && <Check className="ml-auto h-3.5 w-3.5 flex-shrink-0" />}
          </button>
        ))}
        {!shown.length && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">{members.length ? tr("records.pickers.nobodyMatches") : tr("records.pickers.loading")}</p>}
      </PopoverContent>
    </Popover>
  );
}
