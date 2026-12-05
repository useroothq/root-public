// Pure helpers for deal search in Cmd-K and active deal summaries, filtering and sorting on the
// Accounts list. Kept free of React/DOM imports so unit tests can import it directly.

export type DealStatus = "At risk" | "Open" | "Won" | "None";
export const DEAL_STATUS_OPTIONS: DealStatus[] = ["Open", "At risk", "Won", "None"];

export type AccountSortKey = "activity" | "open_value" | "open_deals" | "at_risk" | "name";

export interface PaletteDealLike {
  id: string;
  company_id: string;
  company_name?: string | null;
  company_domain?: string | null;
  name?: string | null;
  stage?: string | null;
  status: "open" | "won" | "lost";
  value?: number | null;
  last_activity_at?: string | null;
}

/**
 * Filter and rank real CRM deals for Cmd-K. Skips implied "account" deals because the company
 * itself is already listed in the Companies group right above. Open deals rank first, then most
 * recently worked.
 */
export function filterPaletteDeals<T extends PaletteDealLike>(deals: T[], query: string, limit = 6): T[] {
  const lq = query.trim().toLowerCase();
  if (!lq) return [];
  return deals
    .filter((d) => d.id && d.id !== "account")
    .filter((d) => `${d.name ?? ""} ${d.company_name ?? ""} ${d.company_domain ?? ""} ${d.stage ?? ""}`.toLowerCase().includes(lq))
    .sort((a, b) =>
      Number(b.status === "open") - Number(a.status === "open")
      || String(b.last_activity_at ?? "").localeCompare(String(a.last_activity_at ?? ""))
      || Number(b.value ?? 0) - Number(a.value ?? 0),
    )
    .slice(0, limit);
}

export interface OpenDealSummaryItem {
  dealId: string;
  companyId: string;
  name: string;
  stageLabel: string;
  stageColor: string;
  value: number | null;
  implied?: boolean;
  verdict?: { headline?: { text?: string } | null } | null;
  healthScore?: number | null;
}

export interface WonDealSummaryItem {
  companyId: string;
  value: number | null;
}

export interface AccountDealSummary {
  openCount: number;
  openValue: number;
  wonCount: number;
  wonValue: number;
  atRisk: boolean;
  riskReason: string | null;
  dealStatus: DealStatus;
  primaryDeal: {
    dealId: string;
    name: string;
    stageLabel: string;
    stageColor: string;
    value: number | null;
    implied: boolean;
  } | null;
}

const AT_RISK_HEALTH_THRESHOLD = 45;

export function isDealAtRisk(deal: Pick<OpenDealSummaryItem, "verdict" | "healthScore">): boolean {
  if (deal.verdict) return true;
  if (deal.healthScore != null && !Number.isNaN(Number(deal.healthScore)) && Number(deal.healthScore) < AT_RISK_HEALTH_THRESHOLD) {
    return true;
  }
  return false;
}

/**
 * Roll up open and won deals per company for the Accounts list. Expects `openDeals` already sorted
 * most-recently-worked first so the first open deal seen for an account becomes its primary deal.
 */
export function summarizeAccountDeals(
  openDeals: OpenDealSummaryItem[],
  wonDeals: WonDealSummaryItem[],
): Map<string, AccountDealSummary> {
  const byCompany = new Map<string, AccountDealSummary>();
  const ensure = (companyId: string): AccountDealSummary => {
    let cur = byCompany.get(companyId);
    if (!cur) {
      cur = {
        openCount: 0,
        openValue: 0,
        wonCount: 0,
        wonValue: 0,
        atRisk: false,
        riskReason: null,
        dealStatus: "None",
        primaryDeal: null,
      };
      byCompany.set(companyId, cur);
    }
    return cur;
  };

  for (const d of openDeals) {
    const cur = ensure(d.companyId);
    cur.openCount += 1;
    cur.openValue += d.value ?? 0;
    const risky = isDealAtRisk(d);
    if (risky) {
      cur.atRisk = true;
      if (!cur.riskReason) {
        cur.riskReason = d.verdict?.headline?.text ?? (d.healthScore != null ? `Health ${Math.round(d.healthScore)}` : null);
      }
    }
    if (!cur.primaryDeal) {
      cur.primaryDeal = {
        dealId: d.dealId,
        name: d.name,
        stageLabel: d.stageLabel,
        stageColor: d.stageColor,
        value: d.value,
        implied: !!d.implied,
      };
    }
  }

  for (const d of wonDeals) {
    const cur = ensure(d.companyId);
    cur.wonCount += 1;
    cur.wonValue += d.value ?? 0;
  }

  for (const cur of byCompany.values()) {
    if (cur.openCount > 0) {
      cur.dealStatus = cur.atRisk ? "At risk" : "Open";
    } else if (cur.wonCount > 0) {
      cur.dealStatus = "Won";
    } else {
      cur.dealStatus = "None";
    }
  }

  return byCompany;
}

export interface SortableAccount {
  id: string;
  name?: string | null;
  domain?: string | null;
  lastActivityAt?: string | null;
}

export function sortAccountRows<T extends SortableAccount>(
  rows: T[],
  sortKey: AccountSortKey,
  summaryByCompany: Map<string, AccountDealSummary>,
): T[] {
  const byActivity = (a: T, b: T) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "");
  const labelOf = (r: T) => (r.name?.trim() || r.domain?.trim() || "").toLowerCase();
  const copy = rows.slice();

  switch (sortKey) {
    case "open_value":
      return copy.sort((a, b) => {
        const sa = summaryByCompany.get(a.id);
        const sb = summaryByCompany.get(b.id);
        return (sb?.openValue ?? 0) - (sa?.openValue ?? 0)
          || (sb?.openCount ?? 0) - (sa?.openCount ?? 0)
          || byActivity(a, b);
      });
    case "open_deals":
      return copy.sort((a, b) => {
        const sa = summaryByCompany.get(a.id);
        const sb = summaryByCompany.get(b.id);
        return (sb?.openCount ?? 0) - (sa?.openCount ?? 0)
          || (sb?.openValue ?? 0) - (sa?.openValue ?? 0)
          || byActivity(a, b);
      });
    case "at_risk":
      return copy.sort((a, b) => {
        const sa = summaryByCompany.get(a.id);
        const sb = summaryByCompany.get(b.id);
        return Number(!!sb?.atRisk) - Number(!!sa?.atRisk)
          || Number((sb?.openCount ?? 0) > 0) - Number((sa?.openCount ?? 0) > 0)
          || (sb?.openValue ?? 0) - (sa?.openValue ?? 0)
          || byActivity(a, b);
      });
    case "name":
      return copy.sort((a, b) => labelOf(a).localeCompare(labelOf(b)) || byActivity(a, b));
    case "activity":
    default:
      return copy.sort(byActivity);
  }
}
