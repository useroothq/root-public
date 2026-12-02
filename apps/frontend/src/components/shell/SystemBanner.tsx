// Real failures, said plainly (standard 14, GET-618, interface refresh). One strip under the
// top bar when something outside the page is wrong and the user can act on it:
//   - the CRM is disconnected (it was syncing, and the connection is gone): nothing new arrives;
//   - the CRM sync is stale (auto-sync on, last sync over 24 hours ago): records may be old.
// Shows the most serious one only. A warning can be hidden for the session; a disconnection
// can't, because everything downstream of it is quietly wrong until it's fixed.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useCrm } from "@/hooks/useCrm";
import { when } from "@/lib/format";
import { toolLogo } from "@/lib/toolLogo";
import { ListTile } from "@/components/ui/list";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const STALE_MS = 24 * 3_600_000;

export function Banner({ tone, children, action, onDismiss, lead }: {
  tone: "risk" | "warning" | "neutral";
  children: React.ReactNode;
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
  /** A leading mark, e.g. the CRM's logo in the palette's 24px tile (GET-658, round 2). */
  lead?: React.ReactNode;
}) {
  const t = useT();
  return (
    <div
      role={tone === "risk" ? "alert" : "status"}
      className={cn(
        // Quiet strip (GET-1630): no coloured band. A small dot carries the tone, the text stays in
        // body ink; only a real failure (risk) keeps a faint wash so it cannot be missed.
        "flex h-10 items-center gap-2.5 border-b border-hairline px-4 text-[12.5px]",
        tone === "risk" && "bg-risk/[0.05]",
      )}
    >
      {lead ?? (tone !== "neutral" && <span aria-hidden className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", tone === "risk" ? "bg-risk" : "bg-warning-dot")} />)}
      <span className="min-w-0 flex-1 leading-snug text-ink-2">{children}</span>
      {action && (
        <button
          onClick={action.onClick}
          className="h-7 flex-shrink-0 rounded-md px-2.5 text-[12.5px] font-medium text-foreground transition-colors duration-fast hover:bg-hover"
        >
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button onClick={onDismiss} aria-label={t("shell.dismiss")} className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground/60 transition-colors duration-fast hover:bg-black/[0.05] hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

const DISMISS_KEY = "root.banner.stale.dismissed";

export function SystemBanner() {
  const navigate = useNavigate();
  const t = useT();
  const { userData, session } = useAuth();
  const ws = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const crm = useCrm();
  const [hidden, setHidden] = useState(() => {
    try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
  });

  const sync = useQuery({
    queryKey: ["crm-sync-banner", ws, crm.provider],
    enabled: !!ws && !!crm.provider,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const r = await fetch(`${apiUrl}/api/crm/sync-config?workspaceId=${ws}&provider=${crm.provider}`, {
        headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
      });
      if (!r.ok) return null;
      const d = await r.json();
      return (d?.config ?? null) as { auto_sync?: boolean; last_synced_at?: string | null } | null;
    },
  });

  const toSources = () => navigate("/settings?section=company-sources");
  const logo = toolLogo(crm.provider);
  const lead = logo ? <ListTile><img src={logo} alt="" className="h-3.5 w-3.5 object-contain" /></ListTile> : undefined;
  const config = sync.data;
  if (!crm.provider || !config) return null;

  if (!crm.connected) {
    return (
      <Banner tone="risk" lead={lead} action={{ label: t("shell.banner.reconnect", { crm: crm.label }), onClick: toSources }}>
        {t("shell.banner.disconnected", { crm: crm.label })}
      </Banner>
    );
  }

  const last = config.last_synced_at ? Date.parse(config.last_synced_at) : NaN;
  if (config.auto_sync && !Number.isNaN(last) && Date.now() - last > STALE_MS && !hidden) {
    return (
      <Banner
        tone="warning"
        lead={lead}
        action={{ label: t("shell.banner.checkConnection"), onClick: toSources }}
        onDismiss={() => { setHidden(true); try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* ignore */ } }}
      >
        {t("shell.banner.stale", { crm: crm.label, when: when(last) })}
      </Banner>
    );
  }
  return null;
}
