// The billing state, the daily usage and the invoices (GET-1447), shared by Billing, Usage, the
// sidebar balances, Home and the trial banner. One query key each, so they never disagree.
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { billingApi, type BillingState, type Invoice, type TopupKind, type UsageDay } from "@/lib/billingApi";
import { freshAccessToken } from "@/lib/freshToken";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

function useOpts() {
  const { session, userData } = useAuth();
  return { token: session?.access_token ?? "", workspaceId: userData?.workspace?.id ?? "" };
}

/** GET /api/billing/state. Null while loading, on error, or where nothing is billed (self-host). */
export function useBillingState(enabled = true) {
  const { token, workspaceId } = useOpts();
  return useQuery<BillingState | null>({
    queryKey: ["billing-state", workspaceId],
    queryFn: () => billingApi.state({ apiUrl, token, workspaceId }).catch(() => null),
    enabled: enabled && !!token,
    staleTime: 60_000,
  });
}

/** GET /api/usage/daily?days=N. */
export function useUsageDaily(days = 30, enabled = true) {
  const { token, workspaceId } = useOpts();
  return useQuery<UsageDay[]>({
    queryKey: ["usage-daily", workspaceId, days],
    queryFn: () => billingApi.daily({ apiUrl, token, workspaceId }, days).then((d) => d.days ?? []),
    enabled: enabled && !!token,
    staleTime: 60_000,
  });
}

/** GET /api/billing/invoices, read live from Stripe. Empty on failure: the page still renders. */
export function useInvoices(enabled = true) {
  const { token, workspaceId } = useOpts();
  return useQuery<Invoice[]>({
    queryKey: ["billing-invoices", workspaceId],
    queryFn: () => billingApi.invoices({ apiUrl, token, workspaceId }).then((d) => d.invoices ?? []).catch(() => []),
    enabled: enabled && !!token,
    staleTime: 5 * 60_000,
  });
}

/** Checkout for a top-up, a level change or the Stripe portal. Each returns a URL to go to. */
export function useBillingActions() {
  const { workspaceId } = useOpts();
  const opts = async () => ({ apiUrl, token: (await freshAccessToken()) ?? "", workspaceId });
  return {
    topup: async (kind: TopupKind, amount: number) => (await billingApi.topup(await opts(), kind, amount)).url,
    changeLevel: async (levelId: string) => (await billingApi.changeLevel(await opts(), levelId)).url,
    portal: async () => (await billingApi.portal(await opts())).url,
  };
}
