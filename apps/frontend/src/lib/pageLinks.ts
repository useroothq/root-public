// A page's address (GET-1379). Pages lived in Artifacts, which the app no longer hosts (GET-1766):
// the API still hands out these addresses, and the app sends them to Home. A Play's outputs use
// them until Plays get their own place to show a page.
// Pure, so node --test runs it (tests/pageLinks.test.ts).

/** A page an agent or a workflow wrote (a row in `documents`). */
export const pageHref = (id: string, suffix = "") => `/artifacts/pages/${encodeURIComponent(id)}${suffix}`;

/** A Wiki file (the context library). */
export const fileHref = (id: string) => `/artifacts?tab=pages&file=${encodeURIComponent(id)}`;
