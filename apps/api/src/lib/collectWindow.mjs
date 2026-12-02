// A page window over a source filtered in JS (moved from routes/v2/insights.mjs, GET-1302).

/**
 * Walk a filtered, ordered source page by page and return the window [offset, offset+limit) of
 * the rows `keep` accepts, plus whether more follow. The keep filter runs in JS (who said it is
 * not a column), so the window is computed after it. `fetchPage(from, to)` → rows. Pure, for the tests.
 */
export async function collectWindow(fetchPage, keep, { offset, limit, pageSize = 500, maxRows = 20000 }) {
  const want = offset + limit + 1;
  const kept = [];
  for (let from = 0; from < maxRows && kept.length < want; from += pageSize) {
    const rows = (await fetchPage(from, from + pageSize - 1)) ?? [];
    for (const r of rows) if (keep(r)) kept.push(r);
    if (rows.length < pageSize) break;
  }
  return { rows: kept.slice(offset, offset + limit), has_more: kept.length > offset + limit };
}
