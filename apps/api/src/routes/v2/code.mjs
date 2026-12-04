// Code Mode over the API (GET-1636).
//
//   GET  /v2/code/api?q=...   the typed read API, as TypeScript, filtered by q
//   POST /v2/code/execute     { code } -> { ok, result | error, logs, calls, ms }
//
// The script runs in a QuickJS sandbox (lib/codeMode/sandbox.mjs). Each `api.<name>()` it makes
// goes back through this API's own /v2 route over loopback, with the caller's key, so the key's
// scope, the plan gates and the op meter all apply exactly as they would to a tool call. A script
// that makes 30 calls is 31 ops: the execute, then each call.

import { Router } from 'express';
import { runScript } from '../../lib/codeMode/sandbox.mjs';
import { findApi, buildRequest, declarations } from '../../lib/codeMode/catalog.mjs';
import { registerReadOnlyPostPath } from '../../middleware/apiKey.mjs';

// A script only reads (the catalog has no writes, GET-1652), so a read-only key may run one, like
// /v2/context or /v2/sql. Each call inside it is checked again on its own route.
registerReadOnlyPostPath('/v2/code/execute');

const MAX_CODE_BYTES = 20_000;

const selfUrl = () => (process.env.CODE_MODE_API_URL || `http://127.0.0.1:${process.env.PORT ?? 3000}`).replace(/\/+$/, '');

/** The headers a loopback call carries: the caller's key and the labels the request log reads. */
export function forwardHeaders(req, name) {
  const h = { 'content-type': 'application/json', 'X-Root-Tool': toolLabel(name) };
  if (req.headers.authorization) h.authorization = req.headers.authorization;
  if (req.headers['x-api-key']) h['x-api-key'] = req.headers['x-api-key'];
  for (const k of ['x-root-client', 'x-root-agent', 'user-agent']) if (req.headers[k]) h[k] = req.headers[k];
  return h;
}

// The request log keeps a tool label only when it is snake_case (apiRequestLog's TOOL_NAME), so
// `execute:pipelineOutlook` was dropped for the bare route. `execute_pipeline_outlook` is kept.
const toolLabel = (name) => `execute_${name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`.slice(0, 64);

/** A host `call` for the sandbox that goes through the real /v2 routes. */
export function loopbackCaller(req, { fetchImpl = fetch, baseUrl = selfUrl() } = {}) {
  return async (name, args, { signal } = {}) => {
    const entry = findApi(name);
    if (!entry) throw new Error(`${name} is not in the read API`);
    const r = buildRequest(entry, args);
    const url = new URL(baseUrl + r.path);
    for (const [k, v] of Object.entries(r.query ?? {})) url.searchParams.set(k, v);
    const res = await fetchImpl(url, {
      method: r.method,
      headers: forwardHeaders(req, name),
      ...(signal ? { signal } : {}),
      ...(r.method === 'POST' ? { body: JSON.stringify(r.body ?? {}) } : {}),
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 2000) }; }
    if (!res.ok) {
      // A catchable error the script can branch on: e.status (the HTTP status) and e.code.
      const why = json?.error ?? json?.message ?? `HTTP ${res.status}`;
      const detail = typeof json?.detail === 'string' ? json.detail : json?.detail ? JSON.stringify(json.detail) : '';
      const err = new Error(`${name}: ${typeof why === 'string' ? why : JSON.stringify(why)}${detail ? ` (${detail})` : ''}`);
      err.status = res.status;
      err.code = typeof json?.error === 'string' ? json.error : `http_${res.status}`;
      throw err;
    }
    return json;
  };
}

export function makeCodeV2Router({ fetchImpl, baseUrl, run = runScript } = {}) {
  const router = Router();

  router.get('/api', (req, res) => {
    res.json({ declarations: declarations(req.query.q) });
  });

  router.post('/execute', async (req, res) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || !code.trim()) return res.status(400).json({ error: 'code_required', message: 'Send { code }: the body of an async function that returns its answer.' });
    if (Buffer.byteLength(code) > MAX_CODE_BYTES) return res.status(413).json({ error: 'code_too_large', limit: MAX_CODE_BYTES, message: `The script is over ${MAX_CODE_BYTES} bytes. Keep it short: let the api calls do the reading.` });
    const call = loopbackCaller(req, { fetchImpl, baseUrl });
    const out = await run(code, { call });
    // 200 either way: a script that threw is an answer the agent reads and fixes, not a transport error.
    res.json(out);
  });

  return router;
}

export const codeV2Router = makeCodeV2Router();
