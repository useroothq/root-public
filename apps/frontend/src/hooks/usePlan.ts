/**
 * The current team's plan, and what it can see.
 *
 * One fetch of /api/usage, cached at module level, shared by every caller — the
 * sidebar, the route guards and the billing page all ask the same question and
 * there is no reason to ask the server three times on a cold load.
 *
 * Hiding a nav item is a COURTESY, not a security boundary. The server enforces
 * (plans.mjs + access.mjs); this only decides what's worth showing.
 */

import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { getPlan, hasFeature, includesTeam, normalizePlanId, type PlanFeatures, type PlanId, type Plan } from '@/config/plans';

const apiUrl = import.meta.env.VITE_API_URL ?? '';

interface UsageResponse {
  plan: string;
  planName: string;
  selfHosted?: boolean;
}

// Keyed by workspace: the plan belongs to the team that owns the workspace you're in, which is
// not your own team when you're a member of another company's workspace (GET-241).
let cache: Promise<UsageResponse | null> | null = null;
let cacheWorkspace = '';

// The last resolved plan id, remembered across page loads. Without this the first
// paint uses the default (full app) until /api/usage returns, so an API-plan user
// briefly sees the Growth layout flash before it collapses to the control plane.
// Seeding the initial state from here removes that flash on every load after the first.
const LAST_PLAN_KEY = 'root.lastPlan';
function readLastPlan(): string | null {
  try { return localStorage.getItem(LAST_PLAN_KEY); } catch { return null; }
}
function rememberPlan(plan?: string) {
  try { if (plan) localStorage.setItem(LAST_PLAN_KEY, plan); } catch { /* ignore */ }
}

function load(token: string, workspaceId: string): Promise<UsageResponse | null> {
  if (!cache || cacheWorkspace !== workspaceId) {
    cacheWorkspace = workspaceId;
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    cache = fetch(`${apiUrl}/api/usage${qs}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then(res => { rememberPlan(res?.plan); return res; })
      .catch(() => null);
  }
  return cache;
}

/** Drop the cache after a plan change (upgrade, or an operator flipping someone to Custom). */
export function invalidatePlan() {
  cache = null;
}

/**
 * What to DO about a feature, which is a different question from whether the plan has it.
 *
 *   open   — the plan has it, or we don't know yet.
 *   locked — a plan they could buy has it. Show it, grey it, sell it.
 *   hidden — nobody could buy it here. On self-host Threads / Tasks / Skills / Activities
 *            are not for sale at any price, so a greyed tab pointing at an upgrade page
 *            is a dead end that misrepresents the product. Those stay gone.
 *
 * This is why the gate is three-state and not `can`: "you don't have it" splits into
 * "buy it" and "not here", and the two want opposite UI.
 */
export type FeatureAccess = 'open' | 'locked' | 'hidden';

export interface UsePlanResult {
  planId: PlanId;
  plan: Plan;
  /** True until the first response lands. Gate on this before hiding anything, or
   *  the sidebar flickers items away from a Custom customer on every cold load. */
  loading: boolean;
  /** Self-host has no plans at all — everything is on. */
  selfHosted: boolean;
  can: (feature: keyof PlanFeatures) => boolean;
  /** `can`, but it also tells you whether to hide or to sell. See FeatureAccess. */
  access: (feature: keyof PlanFeatures) => FeatureAccess;
  /** On Free (GET-1869): the Inbox, Companies, People and the data model show the Team panel.
   *  False while loading and on self-host, so nothing is paywalled by a slow answer. */
  onFree: boolean;
}

export function usePlan(): UsePlanResult {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? '';
  const workspaceId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? '';

  // Seed from the remembered plan so the first paint already matches (no flash).
  const [data, setData] = useState<UsageResponse | null>(() => {
    const p = readLastPlan();
    return p ? ({ plan: p, planName: p } as UsageResponse) : null;
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!token) { setLoading(false); return; }
    let alive = true;
    load(token, workspaceId).then(res => {
      if (!alive) return;
      setData(res);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [token, workspaceId]);

  // /api/me is the authority on this and it has already loaded by the time anything
  // asks. Trusting only /api/usage would mean a failed fetch silently demotes a
  // self-hoster to Free and hides half their product from them.
  const selfHosted =
    (userData as { self_hosted?: boolean } | null)?.self_hosted === true ||
    data?.selfHosted === true;

  // Self-host is the whole product (GET-1722: everything is open source), unmetered,
  // because it runs on the operator's own model keys. Only billing stays Cloud's, and
  // the billing rows hide themselves on self-host (settingsNav).
  // Preview override — courtesy only, never a security boundary. Visit any page with
  // ?viewAs=api to see the app AS the API plan (persists); ?viewAs= clears it. Lets an
  // admin on a full plan sanity-check the control-plane layout without changing billing.
  // The server still enforces the real plan on every API call.
  let viewAs = '';
  try {
    const p = new URLSearchParams(window.location.search).get('viewAs');
    if (p !== null) { p ? localStorage.setItem('root.viewAsPlan', p) : localStorage.removeItem('root.viewAsPlan'); }
    viewAs = localStorage.getItem('root.viewAsPlan') || '';
  } catch { /* ignore */ }
  // Self-host keeps the layout it had (the old 'api' id, level 1 since GET-1445); it is never metered.
  const resolvedPlanId = selfHosted ? normalizePlanId('api') : normalizePlanId(data?.plan);
  const planId = (viewAs && viewAs === normalizePlanId(viewAs)) ? normalizePlanId(viewAs) : resolvedPlanId;
  const plan = getPlan(planId);

  return {
    planId,
    plan,
    loading,
    selfHosted,
    onFree: !loading && !selfHosted && !!data && !includesTeam(planId),
    can: (feature) => selfHosted || hasFeature(planId, feature),
    access: (feature) => {
      // Before the first /api/usage response, everything is open — the same rule `can`
      // uses. Locking first and unlocking later is the same flicker as hiding first,
      // except a Custom customer watches their own product get paywalled on the way.
      if (loading) return 'open';
      // Self-host has the whole product (GET-1722) and never says 'locked': there is no plan to move to.
      if (selfHosted) return 'open';
      return hasFeature(planId, feature) ? 'open' : 'locked';
    },
  };
}
