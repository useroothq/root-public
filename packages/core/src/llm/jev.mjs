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
export const JEV_OPENROUTER_URL = 'https://openrouter.ai/api/alpha/decisions';
export const JEV_OPENROUTER_MODEL = 'typesafe/jev-1.13';
export const JEV_OPENROUTER_PRIVACY = Object.freeze({ zdr: true, data_collection: 'deny' });
/** Input price, USD per token ($0.042 per million). Output is free. */
export const JEV_INPUT_USD = 0.042 / 1_000_000;

/**
 * Resolve which real Jev door is configured (no fake scores).
 * Prefers direct TypeSafe (`TYPESAFE_API_KEY`), then OpenRouter Decisions API (`OPENROUTER_API_KEY`, matching Edda).
 */
export function jevConfig(env = process.env) {
  const ts = env?.TYPESAFE_API_KEY ? String(env.TYPESAFE_API_KEY).trim() : '';
  if (ts) return { provider: 'typesafe', key: ts, url: JEV_URL, model: JEV_MODEL };
  const or = env?.OPENROUTER_API_KEY ? String(env.OPENROUTER_API_KEY).trim() : '';
  if (or) return { provider: 'openrouter', key: or, url: JEV_OPENROUTER_URL, model: JEV_OPENROUTER_MODEL };
  return null;
}

/** Is Jev set up on this server (direct TypeSafe or OpenRouter)? */
export const jevKey = (env = process.env) => jevConfig(env)?.key ?? null;

/**
 * One real Jev call (TypeSafe direct or OpenRouter Decisions API with ZDR).
 * -> { model, answers, usage, cost_usd }. Throws on an HTTP error or missing `answers`.
 */
export async function jev(
  { state, questions, model },
  { key, provider = null, env = process.env, fetch = globalThis.fetch, timeoutMs = 15_000 } = {},
) {
  const resolved = key ? null : jevConfig(env);
  const useKey = key ?? resolved?.key ?? null;
  if (!useKey) throw new Error('jev: no API key configured (set OPENROUTER_API_KEY or TYPESAFE_API_KEY)');

  const viaOpenRouter =
    provider === 'openrouter' ||
    (!provider && (resolved?.provider === 'openrouter' || String(useKey).startsWith('sk-or-')));

  const url = viaOpenRouter ? JEV_OPENROUTER_URL : JEV_URL;
  const chosenModel = model ?? (viaOpenRouter ? JEV_OPENROUTER_MODEL : JEV_MODEL);
  const payload = viaOpenRouter
    ? {
        model: chosenModel,
        state: typeof state === 'string' ? state : JSON.stringify(state),
        questions,
        provider: { ...JEV_OPENROUTER_PRIVACY },
      }
    : { model: chosenModel, state, questions };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${useKey}`,
      'content-type': 'application/json',
      ...(viaOpenRouter ? { 'x-title': 'root:linear-reality-sync' } : {}),
    },
    body: JSON.stringify(payload),
    ...(typeof AbortSignal?.timeout === 'function' ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!resp.ok || body?.error) {
    const detail = body?.error?.message ?? body?.detail ?? text;
    throw Object.assign(new Error(`jev ${resp.status}: ${String(detail).slice(0, 160)}`), { status: resp.status });
  }
  if (!body?.answers || typeof body.answers !== 'object') throw new Error('jev: no answers');
  const input = Number(body.usage?.input_tokens) || 0;
  const output = Number(body.usage?.output_tokens) || 0;
  const reportedCost = Number(body.usage?.cost);
  return {
    model: body.model ?? chosenModel,
    answers: body.answers,
    usage: { input_tokens: input, output_tokens: output },
    cost_usd: Number.isFinite(reportedCost) ? reportedCost : input * JEV_INPUT_USD,
  };
}
