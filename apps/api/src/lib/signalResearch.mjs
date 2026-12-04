// Who a stakeholder signal named (GET-944, the first signal play). A call says "our CEO has the
// final say"; the play needs a name, a title and where it came from before it can ask the person
// already in the conversation to bring them in. The graph rarely has that person yet, so this asks
// the web: one Exa search for the role at the company, then one small model call that picks the
// person out of the results, or says nobody fits. The search runs on EXA_API_KEY; without it there is no research and the play goes on without a name.
//
// Registered on the Deal signals drafter by hosted/index.mjs (registerSignalResearch). Without the
// key it answers null and the play drafts from the graph alone, as it did before research existed.

const EXA_URL = 'https://api.exa.ai/search';
export const RESEARCH_FEATURE = 'signal-research';

const ROLE_WORDS = { decision_maker: 'decision maker', economic_buyer: 'budget holder' };

// The titles a call names a decision maker by. Only the title leaves for the search engine, never
// the call's own words: "the CEO has the final say on budget" searches "CEO at Acme".
const TITLE_RE = /\b(ceo|cfo|coo|cto|cro|cmo|cio|founder|co-founder|president|owner|managing director|general manager|(?:vp|vice president|head|director) of [a-z]+)\b/i;

/** The search for one firing: the title the call named, else the role, at the company. Pure. */
export function researchQuery(firing) {
  const t = firing?.trigger ?? {};
  const title = String(t.text ?? '').match(TITLE_RE)?.[1] ?? String(t.quote ?? '').match(TITLE_RE)?.[1] ?? null;
  const role = title ? (title.length <= 3 ? title.toUpperCase() : title.toLowerCase()) : ROLE_WORDS[t.role] || 'decision maker';
  const company = [firing?.accountName, t.domain ? `(${t.domain})` : null].filter(Boolean).join(' ');
  return `${role} at ${company}`.slice(0, 300);
}

/** The model's turn: the signal, then the search results, numbered. Pure. */
export function pickRequest(firing, results) {
  const t = firing?.trigger ?? {};
  return [
    `Company: ${firing?.accountName ?? 'unknown'}${t.domain ? ` (${t.domain})` : ''}`,
    `What was said on the call: ${t.text ?? ''}${t.quote ? ` ("${t.quote}")` : ''}`,
    '',
    'Search results:',
    ...results.map((r, i) => `[${i + 1}] ${r.title ?? ''} ${r.url}\n${String(r.text ?? '').slice(0, 1200)}`),
  ].join('\n');
}

export const PICK_SYSTEM = `You identify one person at a company from web search results.
The sales call named a role (for example "the CEO has the final say"). Find who holds that role at THIS company today.
Answer with JSON only: {"name": string|null, "title": string|null, "source": number|null, "confidence": "high"|"medium"|"low"}.
"source" is the number of the result that says so. Use null for the name when no result clearly names the person at this company, when results are about a different company with a similar name, or when they disagree. Never guess.`;

/** The model's answer, read strictly: a name with a source and at least medium confidence, or null. Pure. */
export function parsePick(text, results) {
  let j;
  try { j = JSON.parse(String(text ?? '').replace(/^```(?:json)?|```$/gm, '').trim()); } catch { return null; }
  const name = typeof j?.name === 'string' ? j.name.trim() : '';
  const src = Number.isInteger(j?.source) ? results[j.source - 1] : null;
  // A full name: a first name alone would match half the contacts on the account.
  if (name.split(/\s+/).length < 2 || !src || !['high', 'medium'].includes(j?.confidence)) return null;
  return {
    name: name.slice(0, 120),
    title: typeof j.title === 'string' && j.title.trim() ? j.title.trim().slice(0, 120) : null,
    source_url: src.url, source_title: src.title ? String(src.title).slice(0, 200) : null,
    confidence: j.confidence,
  };
}

async function exaSearch(query, { apiKey, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(EXA_URL, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, type: 'auto', numResults: 5, contents: { text: { maxCharacters: 1500 } } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`exa ${res.status}`);
  const body = await res.json();
  return (body?.results ?? []).filter((r) => r?.url).slice(0, 5);
}

/**
 * The research hook: (supabase, workspaceId, { firing }) -> { name, title, source_url, source_title, confidence } | null.
 * `over` injects the search, the model and the metering for tests.
 */
export function makeSignalResearch(over = {}) {
  return async function signalResearch(supabase, workspaceId, { firing }) {
    const apiKey = over.apiKey ?? process.env.EXA_API_KEY;
    if (!apiKey || !firing?.accountName) return null;
    const results = await (over.search ?? exaSearch)(researchQuery(firing), { apiKey });
    if (!results.length) return null;
    const llm = over.llm ?? await import('./llm.mjs');
    const { trackLlmUsage } = over.usage ?? await import('./llmUsage.mjs');
    const resp = await llm.createMessage({
      meter: false, workspaceId,
      feature: RESEARCH_FEATURE, tier: 'extraction', max_tokens: 300,
      system: PICK_SYSTEM, messages: [{ role: 'user', content: pickRequest(firing, results) }],
    });
    trackLlmUsage(supabase, { workspaceId, userId: null, feature: RESEARCH_FEATURE, model: resp.model, usage: resp.usage });
    return parsePick(llm.messageText(resp), results);
  };
}
