// /deals/:dealId — one deal, on its own page under Deals (GET-262; its own address since
// 2026-11-05). The page still reads through the deal's account, so /deals/:dealId first asks where
// the deal lives. An account's id there is its implied deal ("account"). The old address,
// /accounts/:id/deals/:dealId, forwards here.
import { useEffect } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dealPagePath } from "@/lib/dealPages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** The old address, /accounts/:id/deals/:dealId, forwards to the deal's own. */
export function DealRedirect() {
  const { id, dealId } = useParams<{ id: string; dealId: string }>();
  const location = useLocation();
  return <Navigate to={dealPagePath(id ?? "", dealId ?? "")} replace state={location.state} />;
}

/** Where a deal lives: its account, and its id on that account. */
function useDealHome(dealId: string | undefined) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const wsId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  return useQuery<{ company_id: string; deal_id: string }>({
    queryKey: ["deal-home", wsId, dealId],
    enabled: !!token && !!wsId && !!dealId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetch(`${apiUrl}/api/companies/deal-home/${encodeURIComponent(dealId ?? "")}?workspaceId=${wsId}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`deal_home_${r.status}`);
      return r.json();
    },
  });
}
import { useTabs } from "@/contexts/TabsContext";
import { useAccountDeal } from "@/components/deals/AccountDeals";
import DealDetailView from "@/components/deals/DealDetailView";

export default function Deal() {
  const { dealId: routeId } = useParams<{ dealId: string }>();
  const home = useDealHome(routeId);
  if (home.isError) {
    return <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground/70">This deal isn't here, or you can't see it.</div>;
  }
  if (!home.data) return <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground/60">Loading deal…</div>;
  return <DealOn id={home.data.company_id} dealId={home.data.deal_id} />;
}

function DealOn({ id, dealId }: { id: string; dealId: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { openTab } = useTabs();
  const { data, isPending, isError } = useAccountDeal(id, dealId);

  // Name the workspace tab after the deal, the way the account page names its tab.
  const tabName = data?.deal?.name ?? null;
  useEffect(() => {
    if (tabName) openTab(location.pathname, tabName);
  }, [tabName, location.pathname, openTab]);

  if (isPending) return <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground/60">Loading deal…</div>;
  if (isError || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-[13px] text-muted-foreground/70">
        <span>This deal isn't on this account, or you can't see it.</span>
        {id && <button onClick={() => navigate(`/companies/${id}`)} className="text-sky-600 dark:text-sky-400 hover:underline">Back to the account</button>}
      </div>
    );
  }
  return (
    <DealDetailView
      dd={data}
      onOpenAccount={() => navigate(`/companies/${data.account.id}`)}
      onOpenPerson={(pid) => navigate(`/contacts/${pid}`)}
    />
  );
}
