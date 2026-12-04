// Where a deal opens (GET-1008). Every deal opens as its own page, on every plan and on self-host
// (GET-1722: the deal page is open source). Pure, so tests/dealPages.test.ts pins it.

/** The deal page's address: its own, under Deals in Company Brain (2026-11-05). An account's implied
 *  deal ("account") is addressed by the account's id. */
export const dealPagePath = (companyId: string, dealId: string) => `/deals/${dealId === "account" ? companyId : dealId}`;
