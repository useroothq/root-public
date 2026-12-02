// Whether a deal opens as its own page (GET-1008). Deal pages live in src/cloud/: in the
// open-source build (no src/cloud/), an account
// still lists its deals with their stage and value, but a deal never opens. The server's deal
// endpoints are unchanged; this only decides what the app links to.
//
// Pure, so the rule is pinned by tests/dealPages.test.ts. Components ask hooks/useDealPages.

/** Deal pages exist when this build carries them (cloud.dealPages), on every plan. On infra the API
 *  plan is the platform's own plan, and its deals open as pages like Root's (2026-11-05). */
export function dealPagesOn({ cloudDealPages }: { cloudDealPages: boolean | undefined; plan?: unknown }): boolean {
  return cloudDealPages === true;
}

/** The deal page's address: its own, under Deals in Company Brain (2026-11-05). An account's implied
 *  deal ("account") is addressed by the account's id. */
export const dealPagePath = (companyId: string, dealId: string) => `/deals/${dealId === "account" ? companyId : dealId}`;

/** Where a deal row on its own account goes: its page, or nowhere (a plain row). */
export function dealRowHref(on: boolean, companyId: string, dealId: string): string | null {
  return on ? dealPagePath(companyId, dealId) : null;
}

/** Where a deal named anywhere else goes: its page, or the account it sits on. */
export function dealOrAccountPath(on: boolean, companyId: string, dealId: string): string {
  return on ? dealPagePath(companyId, dealId) : `/companies/${companyId}`;
}
