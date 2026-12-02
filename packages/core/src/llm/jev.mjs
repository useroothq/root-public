// Jev, TypeSafe AI's "System One" model (GET-1546): typed questions in, a choice with probabilities
// and a confidence out, in 70-500 ms, for a fraction of a cent. It writes no text, so it is for
// decisions software branches on (fit or not, which reason), never for prose. Root picks it for
// those jobs itself; an agent never names it.
//
// API: POST https://api.typesafe.ai/v1/systemone, `Authorization: Bearer <TYPESAFE_API_KEY>`, body
// { model, state, questions: { <name>: { type: 'choice', instructions, criteria: { <choice>: <what it means> } } } },
// answer { model, answers: { <name>: { type, choice, confidence, probabilities } }, usage: { input_tokens, output_tokens } }.

export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
export const JEV_MODEL = 'jev-latest';
/** Input price, USD per token ($0.042 per million). Output is free. */
export const JEV_INPUT_USD = 0.042 / 1_000_000;

/** Is Jev set up on this server? */
export const jevKey = (env = process.env) => (env?.TYPESAFE_API_KEY ? String(env.TYPESAFE_API_KEY) : null);

/**
 * One Jev call. -> { model, answers, usage, cost_usd }. Throws on an HTTP error or an answer without
 * `answers`, so a caller can fall back to a model that writes.
 */
export async function jev({ state, questions, model = JEV_MODEL }, { key, fetch = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  const resp = await fetch(JEV_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, state, questions }),
    ...(typeof AbortSignal?.timeout === 'function' ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!resp.ok) throw Object.assign(new Error(`jev ${resp.status}: ${String(body?.detail ?? text).slice(0, 160)}`), { status: resp.status });
  if (!body?.answers || typeof body.answers !== 'object') throw new Error('jev: no answers');
  const input = Number(body.usage?.input_tokens) || 0;
  return { model: body.model ?? model, answers: body.answers, usage: { input_tokens: input, output_tokens: Number(body.usage?.output_tokens) || 0 }, cost_usd: input * JEV_INPUT_USD };
}
