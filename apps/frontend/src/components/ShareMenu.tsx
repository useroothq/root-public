import { UserAvatar } from "@/components/ui/character-avatar";
import { useState, useEffect, useCallback } from "react";
import { Check, ChevronRight, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type Member = { user_id: string; name: string | null; email: string | null; avatar: string | null; shared: boolean };


// Share an account/person with a teammate — a small popover that lists the team and
// toggles a share per person. Shared records land on the teammate's "Shared with me".
export default function ShareMenu({ entityId, entityKind, entityName, row = false, label }: {
  entityId: string;
  entityKind: "company" | "person";
  entityName?: string;
  /** A row in the record's "…" menu that opens the team list in place (GET-1775), not a button with a popover. */
  row?: boolean;
  label?: string;
}) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const q = `?workspaceId=${workspaceId}`;
  const [open, setOpen] = useState(false);
  const [team, setTeam] = useState<Member[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    if (!entityId || !workspaceId || !token) return;
    setLoading(true);
    fetch(`${apiUrl}/api/shares${q}&entityId=${encodeURIComponent(entityId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(d => setTeam(d?.team ?? []))
      .finally(() => setLoading(false));
  }, [entityId, workspaceId, token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (open) load(); }, [open, load]);

  const toggle = async (m: Member) => {
    const nowShared = !m.shared;
    setTeam(t => t.map(x => x.user_id === m.user_id ? { ...x, shared: nowShared } : x));   // optimistic
    try {
      if (nowShared) {
        await fetch(`${apiUrl}/api/shares${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ entityId, entityKind, entityName, userId: m.user_id }),
        });
      } else {
        await fetch(`${apiUrl}/api/shares${q}&entityId=${encodeURIComponent(entityId)}&userId=${m.user_id}`, {
          method: "DELETE", headers: { Authorization: `Bearer ${token}` },
        });
      }
    } catch {
      setTeam(t => t.map(x => x.user_id === m.user_id ? { ...x, shared: !nowShared } : x));   // revert
    }
  };

  const sharedCount = team.filter(m => m.shared).length;
  const t = useT();

  const list = (
    <>
      {loading && team.length === 0 && <div className="px-2.5 py-3 text-[12px] text-muted-foreground/50">{t("common.loading")}</div>}
      {!loading && team.length === 0 && <div className="px-2.5 py-3 text-[12px] text-muted-foreground/50">{t("logs.components.noTeammates")}</div>}
      {team.map(m => (
        <button key={m.user_id} onClick={() => toggle(m)}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/50">
          <UserAvatar id={m.user_id} email={m.email} name={m.name} src={m.avatar} size={24} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-foreground">{m.name || m.email || t("logs.components.teammate")}</span>
            {m.name && m.email && <span className="block truncate text-[11.5px] text-muted-foreground/55">{m.email}</span>}
          </span>
          {m.shared && <Check className="h-4 w-4 flex-shrink-0 text-emerald-600" />}
        </button>
      ))}
    </>
  );

  if (row) {
    return (
      <div>
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-foreground hover:bg-hover">
          <Users className="size-3.5 text-muted-foreground" />
          <span className="flex-1">{label ?? t("logs.components.share")}</span>
          {sharedCount > 0 && <span className="tabular-nums text-[12px] text-muted-foreground">{sharedCount}</span>}
          <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")} />
        </button>
        {open && <div className="mt-1 border-t border-hairline pt-1">{list}</div>}
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        title={t("logs.components.shareWithTeammate")}
        aria-label={t("logs.components.share")}
        className="inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-medium text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground"
      >
        {t("logs.components.share")}
        {sharedCount > 0 && <span className="font-normal tabular-nums text-muted-foreground">{sharedCount}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-9 z-40 w-72 rounded-xl border border-border bg-background p-1.5 shadow-xl">
            <div className="px-2.5 py-2 text-[11px] font-medium text-muted-foreground/60">{t("logs.components.shareWithTeammate")}</div>
            {list}
          </div>
        </>
      )}
    </div>
  );
}
