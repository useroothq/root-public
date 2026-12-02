// Column widths a person dragged on a table (GET-1187). Pure and alias-free so node --test can pin it.

export type ColumnWidths = Record<string, number>;
export const MIN_COLUMN = 48, MAX_COLUMN = 1200;

export const isColumnWidths = (v: unknown): v is ColumnWidths =>
  !!v && typeof v === "object" && !Array.isArray(v) &&
  Object.values(v as Record<string, unknown>).every((n) => typeof n === "number" && Number.isFinite(n) && n > 0);

/** The column's right edge was dragged dx px from where it started. */
export function resizeColumn(base: ColumnWidths, key: string, dx: number): ColumnWidths {
  const start = base[key] ?? 160;
  return { ...base, [key]: Math.round(Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, start + dx))) };
}

/** The table's width once its columns are fixed: the columns plus the checkbox and "+" cells. */
export function tableWidth(keys: string[], widths: ColumnWidths, extra = 0): number {
  return keys.reduce((n, k) => n + (widths[k] ?? 160), extra);
}
