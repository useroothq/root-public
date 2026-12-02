// The rail's row language, shared by the app sidebar and the settings rail (GET-658, polish round 2).
//
// Drawn from the ⌘K palette, row by row: the label in solid warm ink at 13px regular, the icon a step
// quieter in one shared grey (no opacity, so nothing reads muddy on the grey ground), small light group labels ("Views"), and the selected row a flat soft band with no ring,
// no shadow and no bolding, the way the palette marks the highlighted result.

/** Row frame: the palette's inset, rounded row. Add the padding for open/collapsed yourself. */
export const railRow = "group flex w-full items-center rounded-lg transition-colors duration-fast";
/** Idle hover band, on the warm grey frame. The values live in index.css (--rail-hover, light and
 *  dark) so workspace branding can tint them (GET-1231). */
export const railIdle = "hover:bg-[var(--rail-hover)]";
/** The selected row: one flat band, like the palette's highlighted result. A workspace accent
 *  tints it (--rail-active). */
export const railActive = "bg-[var(--rail-active)]";
/** Icons sit a step under the label. */
export const railIcon = "text-[hsl(var(--rail-icon))]";
export const railIconActive = "text-foreground";
/** Labels read in full ink; the selected one is the same weight, just on its band. */
export const railLabel = "text-[hsl(var(--rail-ink))] group-hover:text-foreground";
export const railLabelActive = "text-foreground";
/** "Views", "Workspace", "Account": the palette's group label. */
/** Readable, not a caption (GET-1630): body size, regular weight, the icon grey. */
export const railGroupLabel = "text-[12px] text-[hsl(var(--rail-icon))]";
/** Shared icon stroke, the palette's. */
export const RAIL_STROKE = 1.75;
/** One icon colour for every place (GET-1329, the premium pass): the rail reads as one quiet column,
 *  the way the best tools draw it, and colour is kept for what means something (status, signals).
 *  Was a colour per row (GET-658). Kept as a map so a place can still opt in. */
export const RAIL_TINT: Record<string, string> = {};
/** The tint for a page, by its path: the sidebar row it belongs to (longest prefix wins), so the
 *  page's top-bar icon wears the same colour as its row. null where the row has none. */
export function railTintFor(pathname: string): string | null {
  const key = Object.keys(RAIL_TINT)
    .filter((k) => pathname === k || pathname.startsWith(k + "/"))
    .sort((a, b) => b.length - a.length)[0];
  return key ? RAIL_TINT[key] : null;
}
