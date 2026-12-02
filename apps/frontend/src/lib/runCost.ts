// What one run cost, as the Runs tab says it (GET-1544): its usage in dollars (the model calls, at
// list price) and its data credits (searches, people, emails). A test charges no data credits, and
// says so, so a test that cost nothing on the credits meter doesn't look like broken billing. Pure.

export type RunCost = { credits?: number; data_credits?: number; test?: boolean };

const usd = (n: number) => (n >= 0.01 ? `$${n.toFixed(2)}` : "<$0.01");

/** "$0.17 · 12 credits", "$0.04 · test, no credits charged", or null when it cost nothing. */
export function runCostText(r: RunCost): string | null {
  const parts: string[] = [];
  if (typeof r.credits === "number" && r.credits > 0) parts.push(usd(r.credits));
  const data = Number(r.data_credits) || 0;
  if (data > 0) parts.push(`${data.toLocaleString()} credit${data === 1 ? "" : "s"}`);
  else if (r.test) parts.push("test, no credits charged");
  return parts.length ? parts.join(" · ") : null;
}

/** What a run made: the page it wrote, else what its last step did. Pure. */
export function runOutputText(r: { document_title?: string | null; summary?: string | null }): string | null {
  return r.document_title || r.summary || null;
}
