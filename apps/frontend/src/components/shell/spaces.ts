// The sidebar's two spaces (GET-1082, GET-1137). The top row is not page links: each tab is its own
// sidebar. Home is the person's own day; Company Brain is what the company shares. The URL decides
// which one shows, so a link, a reload and Back all land in the right one. Every path not listed here
// is Home's.
//
// Accounts and Contacts sit in both. Their lists carry ?space=company in Company Brain, which is all
// that tells the two apart until accounts are split into personal and company.
// Settings is the third tab (GET-1154): its sidebar is the settings groups.
export type SpaceId = "home" | "graph" | "settings";

const GRAPH_PREFIXES = ["/dashboards", "/graph", "/wiki", "/knowledge", "/pipeline", "/customers", "/objects", "/deals"];

const within = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + "/");

export const COMPANY_PARAM = "space=company";

/** Home's lists show one person's view: no ICP, tiers or deals. Company Brain's keep them. */
export const isPersonalList = (search: string) => new URLSearchParams(search).get("space") !== "company";

export function spaceOf(pathname: string, search = ""): SpaceId {
  if (within(pathname, "/settings")) return "settings";
  if (new URLSearchParams(search).get("space") === "company") return "graph";
  return GRAPH_PREFIXES.some((p) => within(pathname, p)) ? "graph" : "home";
}
