// The Wiki list's column widths (GET-1185). Name fills what is left; every other column has a
// width each person can drag, remembered as a pref. Pure and alias-free so node --test can pin it.

export const WIKI_COLUMNS = ["updates", "permissions", "creator", "created", "updated"] as const;
export type WikiColumn = (typeof WIKI_COLUMNS)[number];
export type WikiWidths = Record<WikiColumn, number>;

export const WIKI_WIDTHS_PREF = "wiki.columns";
export const DEFAULT_WIKI_WIDTHS: WikiWidths = { updates: 220, permissions: 200, creator: 160, created: 100, updated: 80 };
export const MIN_COL = 64, MAX_COL = 640, MIN_NAME = 200;

export const isWikiWidths = (v: unknown): v is Partial<WikiWidths> =>
  !!v && typeof v === "object" && !Array.isArray(v) &&
  Object.entries(v as Record<string, unknown>).every(([k, n]) => (WIKI_COLUMNS as readonly string[]).includes(k) && typeof n === "number" && Number.isFinite(n));

const clamp = (n: number) => Math.round(Math.min(MAX_COL, Math.max(MIN_COL, n)));

/** Saved widths over the defaults, each kept in range. */
export function wikiWidths(saved: Partial<WikiWidths> | null | undefined): WikiWidths {
  const out = { ...DEFAULT_WIKI_WIDTHS };
  for (const c of WIKI_COLUMNS) if (typeof saved?.[c] === "number") out[c] = clamp(saved[c]!);
  return out;
}

/** The divider on a column's left edge was dragged dx px: the edge follows the pointer, so the
 *  column gives up dx and Name takes it. */
export function dragColumn(widths: WikiWidths, col: WikiColumn, startWidth: number, dx: number): WikiWidths {
  return { ...widths, [col]: clamp(startWidth - dx) };
}

/** grid-template-columns for wide screens: Name, the five columns, then the on/off switch. */
export function wikiTemplate(w: WikiWidths): string {
  return `minmax(${MIN_NAME}px,1fr) ${WIKI_COLUMNS.map((c) => `${w[c]}px`).join(" ")} 44px`;
}
