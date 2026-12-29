// The OpenAI-compatible adapter — QM's Harness idea, realized.
//
// Runs the SAME agent tool-loop against any OpenAI-compatible /chat/completions endpoint,
// which is nearly every open and local model: OpenRouter, Together, Fireworks, Groq, or a
// local Ollama / vLLM / LM Studio server. One adapter unlocks the whole open ecosystem; a
// new model is just a registry line (see lib/model.mjs).
//
// Implemented over fetch so it needs no new dependency and works for any compatible server.
// The Anthropic path in playgroundAgent stays the default and is untouched (its extended-
// thinking + prompt-caching semantics don't map here); this runs ONLY when the resolved
// model's provider is 'openai-compatible'. It yields the exact same event protocol as the
// Anthropic streamer, so the route, the UI, and the routine/motion callers don't change.
//
// Parity with the Anthropic path as of 2026-09-11: prompt caching (below), evidence sources,
// row counts, resolved subjects, and reasoning traces for models that stream them. The two
// claimed limits — "no citations, no thinking" — were both this adapter not wiring things that
// were already built, not anything a model could or couldn't do. extractSources is a pure
// function of the tool output; it never cared which model asked.
//
// What genuinely still differs: no extended-thinking BUDGET control (there is no equivalent
// knob), and a model that does not emit reasoning simply yields none.
//
// Prompt caching IS supported here as of 2026-09-11 — see cacheableSystem below. It was the
// single biggest thing missing: measured on the Anthropic path, re-reading our ~23k prefix
// costs $0.30/MTok cached, which is LESS than most open models charge for plain input. An
// uncached open model was being compared against a cached frontier one and losing ground it
// never needed to lose.


// ─── Prompt caching, across a provider zoo ──────────────────────────────────
//
// The prefix worth caching is the same one the Anthropic path caches: the system prompt plus
// the tool schemas, ~23k tokens that are byte-identical on every call of every conversation.
// Paying full input price for it each turn is the most expensive habit this adapter had.
//
// Providers disagree about how to ask:
//   Anthropic (via OpenRouter) needs an explicit `cache_control` breakpoint.
//   OpenAI, DeepSeek, Qwen and GLM cache the prefix AUTOMATICALLY — no marker, no opt-in.
//   Local servers (Ollama, vLLM) reuse their own KV cache and ignore the field.
//
// So the breakpoint is sent always. For the providers that want it, it turns caching on; for
// the ones that don't, an unknown field on a content part is ignored. One shape, no per-vendor
// branching, and nothing to keep in sync when a provider changes its mind.
//
// It goes on the SYSTEM message specifically because `trimToFit` below drops history when the
// window is tight — that would move a breakpoint placed further down and invalidate the cache
// on exactly the long conversations where it pays most. The system block never moves.
function cacheableSystem(text) {
  return [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
}

/**
 * Normalize whatever the provider says about caching into the shape trackLlmUsage reads, so
 * an open model's spend is comparable with Claude's instead of silently looking cheaper than
 * it is. Three dialects in the wild:
 *   Anthropic-style:  cache_creation_input_tokens / cache_read_input_tokens
 *   OpenAI-style:     prompt_tokens_details.cached_tokens  (reads only — writes are free)
 *   OpenRouter:       cache_discount, which we record but cannot split into read vs write
 */
function normalizeUsage(usage) {
  const prompt = usage?.prompt_tokens ?? 0;
  const cachedRead =
    usage?.cache_read_input_tokens ??
    usage?.prompt_tokens_details?.cached_tokens ??
    0;
  const cacheWrite = usage?.cache_creation_input_tokens ?? usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
  return {
    // `input_tokens` must be what was actually billed at full rate, or the cached portion
    // gets counted twice — once as input and once as a cache read.
    input_tokens:  Math.max(0, prompt - cachedRead - cacheWrite),
    output_tokens: usage?.completion_tokens ?? 0,
    cache_read_input_tokens:     cachedRead,
    cache_creation_input_tokens: cacheWrite,
    // What the router says it actually cost. computeCost prefers this over our rate table,
    // because the party that billed the call knows the price better than we do.
    ...(Number.isFinite(Number(usage?.cost)) ? { cost: Number(usage.cost) } : {}),
  };
}

// Sources, row counts and the resolved subject are derived from the TOOL OUTPUT — they are
// pure functions of what the graph returned, and have nothing to do with which model asked.
// This adapter hardcoded `sources: []` and `rows: 0` purely because nobody wired them, and
// that one omission is what made "open models have no citations" look like a model limitation.
// It never was. Same functions the Anthropic path uses, so a citation means the same thing on
// both and cannot drift into two definitions.
import { extractSources, countRows, subjectFromOutput, inlineMarker, toolResultJson } from './playgroundAgent.mjs';

function toOpenAITools(tools) {
  return tools.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

// Minimal SSE line reader over a fetch body stream.
async function* sseData(resp) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
}

/**
 * Run the agent turns against an OpenAI-compatible model. Same events as streamAgentTurn.
 * `runTool(name, input)` executes a tool (the caller wires it to executeTool). `onUsage`
 * receives normalized { input_tokens, output_tokens } so spend tracking is unchanged.
 */
// ── Running out of steps (GET-238) ──────────────────────────────────────────────
//
// A turn gets MAX_TURNS tool rounds. A meeting prep on a group call spent all ten reading and
// never reached the document, and the rescue below never fired: it only ran when the model had
// written NOTHING, and a model that narrates ("Let me pull their records…") between rounds has
// always written something. The chat showed "Completed in 52 sec" over a page of narration.
//
// Two things now. The LAST round tells the model it is the last, so it hands over what it has
// (a document through its present_* tool, or the answer). And running out of rounds triggers
// the closing pass whether or not there is narration, because narration is not an answer.
export const LAST_STEP_NOTE = [
  '',
  '--- LAST STEP ---',
  'This is your final step: you cannot call another tool to read or search after this one.',
  'Hand over the result now from what you already have. If you were building a document, call',
  'present_document (or present_brief) with it now, marking gaps plainly. Otherwise write the answer.',
].join('\n');

export const OUT_OF_STEPS_PROMPT =
  'You have used every step. Stop researching and answer now, using only what you have already gathered. '
  + 'If you were building a document (a brief, a meeting prep, a plan, a report), write it out in full here in markdown, '
  + 'with its headings, and say in one line at the top that it was not filed to Pages. '
  + 'If something is missing, say what you do know and name the gap — do not ask to look further, and do not describe what you were about to do.';

function normalizeResponsesUsage(usage) {
  const rawIn = Number(usage?.input_tokens ?? 0);
  const cachedRead = Number(usage?.input_tokens_details?.cached_tokens ?? 0);
  const cacheWrite = Number(usage?.input_tokens_details?.cache_write_tokens ?? 0);
  return {
    input_tokens: Math.max(0, rawIn - cachedRead - cacheWrite),
    output_tokens: Number(usage?.output_tokens ?? 0),
    cache_read_input_tokens: cachedRead,
    cache_creation_input_tokens: cacheWrite,
  };
}

/**
 * Run agent turns against OpenAI's /v1/responses API (required for GPT-6+ reasoning models with
 * function tools, GET-1944). Stateless (`store: false`), same yielded events & onUsage shape as
 * runOpenAICompatTurns.
 */
export async function* runOpenAIResponsesTurns({ model, system, tools, seedMessages, maxTurns, maxTokens, runTool, onUsage, fetchFn = fetch }) {
  const turnLimit  = () => (typeof maxTurns === 'function' ? maxTurns() : maxTurns);
  const tokenLimit = () => (typeof maxTokens === 'function' ? maxTokens() : maxTokens);
  const apiKey = model.apiKeyEnv ? process.env[model.apiKeyEnv] : null;
  const url = `${String(model.baseURL).replace(/\/$/, '')}/responses`;
  const respTools = (tools ?? []).map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description ?? '',
    parameters: t.input_schema ?? { type: 'object', properties: {} },
    strict: false,
  }));

  const CONTEXT = Number(model.context) || 200_000;
  const OUT_FLOOR = 512;
  const MARGIN = 2048;
  const estTokens = (o) => Math.ceil(JSON.stringify(o).length / 4);
  const toolsEst = estTokens(respTools) + estTokens(system);

  const input = (seedMessages ?? []).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
  }));

  let finalText = '';
  const toolCalls = [];
  let finished = false;
  let proposedDraft = false;

  const trimToFit = () => {
    while (CONTEXT - estTokens(input) - toolsEst - MARGIN < OUT_FLOOR) {
      const i = input.findIndex((m) => m && !m.type && (m.role === 'user' || m.role === 'assistant'));
      if (i < 0) break;
      input.splice(i, 1);
    }
  };

  const callResponses = async ({ instructions, includeTools, outTokens }) => {
    const resp = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: model.modelId,
        store: false,
        include: ['reasoning.encrypted_content'],
        instructions,
        input,
        ...(includeTools && respTools.length ? { tools: respTools } : {}),
        max_output_tokens: outTokens,
      }),
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '');
      throw new Error(`model call failed: ${resp.status} ${t.slice(0, 200)}`);
    }
    return resp.json();
  };

  for (let turn = 0; turn < turnLimit(); turn++) {
    const lastStep = turn === turnLimit() - 1;
    trimToFit();
    const outTokens = Math.max(OUT_FLOOR, Math.min(tokenLimit(), CONTEXT - estTokens(input) - toolsEst - MARGIN));
    const j = await callResponses({
      instructions: lastStep ? system + LAST_STEP_NOTE : system,
      includeTools: true,
      outTokens,
    });
    if (j?.usage && onUsage) onUsage(normalizeResponsesUsage(j.usage), j.id ?? null);

    const items = Array.isArray(j?.output) ? j.output : [];
    const fnCalls = [];
    for (const item of items) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part?.type === 'output_text' && part.text) {
            finalText += part.text;
            yield { type: 'text', text: part.text };
          }
        }
      } else if (item?.type === 'function_call' && item.name) {
        fnCalls.push(item);
      }
    }

    if (!fnCalls.length) {
      if (j?.status !== 'incomplete') finished = true;
      break;
    }

    const ask = fnCalls.find((c) => c.name === 'ask_user');
    if (ask) {
      const inp = safeParse(ask.arguments);
      yield { type: 'ask', question: String(inp.question ?? '').trim(), options: Array.isArray(inp.options) ? inp.options.slice(0, 4) : [], multi: inp.multi === true };
      yield { type: 'done', content: finalText, toolCalls, awaitingUser: true };
      return;
    }

    // Carry output items into the stateless next turn; only keep reasoning items that include
    // encrypted_content so store:false never fails trying to resolve an unpersisted rs_ id.
    for (const item of items) {
      if (item?.type === 'reasoning' && !item.encrypted_content) continue;
      input.push(item);
    }

    for (const c of fnCalls) yield { type: 'tool_start', name: c.name, input: safeParse(c.arguments) };

    const settled = await Promise.all(fnCalls.map(async (c) => {
      const startedAt = Date.now();
      let output, status = 'ok', error;
      try {
        output = await runTool(c.name, safeParse(c.arguments));
        if (output && typeof output === 'object' && output.error) { status = 'error'; error = output.error; }
      } catch (e) {
        status = 'error';
        error = e.message || String(e);
        output = { error: 'tool_threw', message: error };
      }
      return { c, output, status, error, duration_ms: Date.now() - startedAt };
    }));

    const toolCap = CONTEXT < 60_000 ? 8_000 : 24_000;
    for (const { c, output, status, error, duration_ms } of settled) {
      if (status === 'ok' && String(c.name).startsWith('propose_')) proposedDraft = true;
      const sources = status === 'ok' ? extractSources(c.name, output) : [];
      const rows = status === 'ok' ? countRows(output) : 0;
      const subject = status === 'ok' ? subjectFromOutput(output) : null;
      toolCalls.push({ name: c.name, input: safeParse(c.arguments), output, duration_ms, status, error, sources, rows, subject });
      yield { type: 'tool_end', name: c.name, status, duration_ms, sources, rows, error, subject };

      const marker = status === 'ok' ? inlineMarker(c.name) : null;
      if (marker) {
        if (finalText && !finalText.endsWith('\n\n')) finalText += '\n\n';
        finalText += `[[${marker}:${toolCalls.length - 1}]]\n\n`;
      }
      input.push({ type: 'function_call_output', call_id: c.call_id, output: toolResultJson(output, toolCap) });
    }
    if (finalText && !finalText.endsWith('\n\n')) { finalText += '\n\n'; yield { type: 'text', text: '\n\n' }; }
  }

  const handedOver = toolCalls.some((t) => t.status === 'ok' && ['present_document', 'present_brief', 'present_answer'].includes(t.name));
  if (!finalText || (!finished && !handedOver && !proposedDraft)) {
    try {
      input.push({ role: 'user', content: OUT_OF_STEPS_PROMPT });
      if (finalText && !finalText.endsWith('\n\n')) { finalText += '\n\n'; yield { type: 'text', text: '\n\n' }; }
      const outTokens = Math.max(OUT_FLOOR, Math.min(tokenLimit(), CONTEXT - estTokens(input) - toolsEst - MARGIN));
      const j = await callResponses({ instructions: system, includeTools: false, outTokens });
      if (j?.usage && onUsage) onUsage(normalizeResponsesUsage(j.usage), j.id ?? null);
      for (const item of Array.isArray(j?.output) ? j.output : []) {
        if (item?.type === 'message' && Array.isArray(item.content)) {
          for (const part of item.content) {
            if (part?.type === 'output_text' && part.text) {
              finalText += part.text;
              yield { type: 'text', text: part.text };
            }
          }
        }
      }
    } catch (e) {
      console.warn('[harness] responses closing turn failed:', e?.message);
    }
  }

  if (!finalText) {
    const presented = toolCalls.find((t) => t.status === 'ok' && ['present_document', 'present_brief', 'present_answer'].includes(t.name));
    finalText = presented
      ? `${presented.output?.title || 'It'} is ready — open beside this message.`
      : "I couldn't compose an answer for that — try rephrasing the question or asking about a specific person, company, or list.";
    yield { type: 'text', text: finalText };
  }
  yield { type: 'done', content: finalText, toolCalls };
}

export async function* runOpenAICompatTurns({ model, system, tools, seedMessages, maxTurns, maxTokens, runTool, onUsage }) {
  // Direct OpenAI GPT-5+/6+/o-series reasoning models require /v1/responses for function tool calls (GET-1944).
  const isOpenAiDirectBase = (() => {
    try { return /(^|\.)openai\.com$/i.test(new URL(String(model?.baseURL || '')).hostname); } catch { return false; }
  })();
  if (isOpenAiDirectBase && /^(gpt-[5-9]|gpt-1\d|o[1-9])(?:[.-]|$)/i.test(String(model?.modelId || ''))) {
    yield* runOpenAIResponsesTurns({ model, system, tools, seedMessages, maxTurns, maxTokens, runTool, onUsage });
    return;
  }
  // Both budgets may be raised mid-turn (a heavy skill loaded on step one buys the steps it
  // needs), so they are read on every pass rather than captured once.
  const turnLimit  = () => (typeof maxTurns === 'function' ? maxTurns() : maxTurns);
  const tokenLimit = () => (typeof maxTokens === 'function' ? maxTokens() : maxTokens);
  const apiKey = model.apiKeyEnv ? process.env[model.apiKeyEnv] : null;
  const url = `${String(model.baseURL).replace(/\/$/, '')}/chat/completions`;
  const oaiTools = toOpenAITools(tools);

  // Open models are weaker at tool discipline than Claude: they'll narrate an email in the
  // reply instead of CALLING propose_email (so no draft card appears), and they over-ask.
  // A firm addendum pulls them toward the structured behavior the UI depends on; the rescue
  // below is the backstop for when they still slip.
  const OPEN_ADDENDUM = [
    '',
    '--- TOOL DISCIPLINE (critical, read twice) ---',
    'You act by EMITTING TOOL CALLS, never by describing them in prose.',
    '- To draft an email you MUST call propose_email (focus, subject, body). To draft a LinkedIn message you MUST call propose_linkedin_message. NEVER write the email or message body in your reply — it only reaches the operator through the tool, which puts it in an approval card. After the tool call, reply with ONE short sentence, and do NOT repeat the draft.',
    '- If there is one obvious person or company to act on, just act. Do NOT ask the operator to pick between a company and its contact unless it is truly ambiguous.',
  ].join('\n');
  const systemFull = system + OPEN_ADDENDUM;

  const messages = [{ role: 'system', content: systemFull }, ...seedMessages.map(m => ({ role: m.role, content: m.content }))];
  let proposedDraft = false;   // did any propose_* tool actually run this turn?

  // Open models have small context windows (a 32k Qwen vs Claude's 200k), and our agent
  // ships a big system prompt + tool schemas (~17k before any conversation). A fixed
  // max_tokens would push input+output past the window → a 400 from the endpoint. So we
  // size the OUTPUT to whatever room is left each turn, and if the PROMPT itself is too
  // big we drop the oldest history until an answer fits. ~4 chars/token is a rough but
  // safe estimate; MARGIN covers its error plus chat-template overhead.
  const CONTEXT   = Number(model.context) || 32768;
  const OUT_FLOOR = 512;
  const MARGIN    = 1024;
  const estTokens = (o) => Math.ceil(JSON.stringify(o).length / 4);
  const toolsEst  = estTokens(oaiTools);
  const inputEst  = () => estTokens(messages) + toolsEst;
  const trimToFit = () => {
    // Drop the oldest droppable message (plain history text — never the system prompt, and
    // never a tool_call/tool-result pair, which must stay together and live at the tail).
    while (CONTEXT - inputEst() - MARGIN < OUT_FLOOR) {
      const i = messages.findIndex((m, idx) => idx > 0 && m.role !== 'tool' && !m.tool_calls);
      if (i < 1) break; // nothing safe left to drop — send what we have (endpoint may still 413)
      messages.splice(i, 1);
    }
  };

  let finalText = '';
  const toolCalls = [];

  // Not every OpenAI-compatible server accepts an ARRAY for the system role. OpenAI,
  // OpenRouter and the hosted providers do; an older local Ollama or vLLM build may reject
  // it outright. Rather than gate on a URL — which is a guess that goes stale — send the
  // cacheable form, and if the endpoint refuses the request, fall back to a plain string for
  // the rest of the run. Caching is an optimisation; it must never be the reason a turn fails.
  const isOpenAiDirect = (() => {
    try { return /(^|\.)openai\.com$/i.test(new URL(url).hostname); } catch { return false; }
  })();
  const isOpenAiReasoning = isOpenAiDirect && /^(gpt-[5-9]|gpt-1\d|o[1-9])(?:[.-]|$)/i.test(String(model.modelId || ''));
  const tokenCapParam = (n) => (isOpenAiReasoning ? { max_completion_tokens: n } : { max_tokens: n });
  let cacheSupported = !isOpenAiDirect;
  let lastStep = false;
  const systemMessage = () => {
    const text = lastStep ? systemFull + LAST_STEP_NOTE : systemFull;
    return cacheSupported ? cacheableSystem(text) : text;
  };
  // Set when the loop ends on its own terms (an answer, an ask). Left false when it simply
  // ran out of rounds — that is the case the closing pass exists for.
  let finished = false;

  for (let turn = 0; turn < turnLimit(); turn++) {
    lastStep = turn === turnLimit() - 1;
    trimToFit();
    const outTokens = Math.max(OUT_FLOOR, Math.min(tokenLimit(), CONTEXT - inputEst() - MARGIN));

    const call = () => {
      messages[0] = { role: 'system', content: systemMessage() };
      return fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model: model.modelId, messages, tools: oaiTools, tool_choice: 'auto',
          ...tokenCapParam(outTokens),
          stream: true, stream_options: { include_usage: true },
        }),
      });
    };

    let resp = await call();
    if (resp.status === 400 && cacheSupported) {
      // The one recoverable shape error: this endpoint wants a string system prompt.
      const detail = await resp.text().catch(() => '');
      console.warn(`[HARNESS_CACHE] ${model.modelId} rejected a structured system block — dropping prompt caching for this run. ${detail.slice(0, 160)}`);
      cacheSupported = false;
      resp = await call();
    }
    if (!resp.ok || !resp.body) {
      const t = await resp.text().catch(() => '');
      throw new Error(`model call failed: ${resp.status} ${t.slice(0, 200)}`);
    }

    let content = '';
    let finishReason = null, usage = null, respId = null;
    const toolAcc = new Map();   // index → { id, name, args }

    for await (const data of sseData(resp)) {
      if (data === '[DONE]') break;
      let json; try { json = JSON.parse(data); } catch { continue; }
      if (json.id) respId = json.id;
      if (json.usage) usage = json.usage;
      const choice = json.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta || {};
      // Reasoning models (GLM, DeepSeek, Kimi thinking variants) stream their reasoning on a
      // separate delta field through OpenRouter. Emitting it as the same `thinking` event the
      // Anthropic path yields means the trace panel fills in for them too — the second half of
      // what supposedly made open models unusable here.
      const reasoning = delta.reasoning ?? delta.reasoning_content ?? null;
      if (reasoning) yield { type: 'thinking', text: reasoning };
      if (delta.content) { content += delta.content; finalText += delta.content; yield { type: 'text', text: delta.content }; }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0;
        const cur = toolAcc.get(i) || { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        toolAcc.set(i, cur);
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    if (usage && onUsage) {
      const u = normalizeUsage(usage);
      if (u.cache_read_input_tokens) {
        // Worth a line: independent testing found several models return ZERO cached tokens
        // through OpenRouter even when the provider supports caching. Silence here means the
        // discount is not arriving, and the only way to know is to look.
        console.log(`[HARNESS_CACHE] ${model.modelId} read ${u.cache_read_input_tokens} cached tokens`);
      }
      onUsage(u, respId);
    }

    const toolList = [...toolAcc.values()].filter(t => t.name);
    // A TOOL CALL CUT OFF MID-ARGUMENT IS A FAILED TURN, NOT A FINISHED ONE.
    //
    // `finish_reason: 'length'` while the model was writing a tool call means max_tokens ran
    // out inside the JSON. The loop used to fall through the test below and break as if the
    // model had chosen to stop, so a report whose `present_document` call was one token too
    // long ended as two sentences of narration and no document — with nothing logged and no
    // error anywhere (GET-416, the first real revenue report run).
    if (finishReason === 'length' && toolList.length) {
      const names = toolList.map(t => t.name).join(', ');
      console.warn(`[HARNESS] ${model.modelId} hit max_tokens (${tokenLimit()}) while writing ${names} — the call is truncated and cannot be run`);
      yield { type: 'error', error: 'output_truncated', message: `The model ran out of output budget while writing ${names}. Raise maxTokens for this run.` };
      yield { type: 'done', content: finalText, toolCalls, truncated: true };
      return;
    }
    if (!toolList.length || finishReason !== 'tool_calls') { finished = true; break; }

    // ask_user is a hand-off, not a tool we run — mirror the Anthropic path and stop here.
    const ask = toolList.find(t => t.name === 'ask_user');
    if (ask) {
      const inp = safeParse(ask.args);
      yield { type: 'ask', question: String(inp.question ?? '').trim(), options: Array.isArray(inp.options) ? inp.options.slice(0, 4) : [], multi: inp.multi === true };
      yield { type: 'done', content: finalText, toolCalls, awaitingUser: true };
      return;
    }

    messages.push({
      role: 'assistant', content: content || null,
      tool_calls: toolList.map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.args } })),
    });

    for (const t of toolList) yield { type: 'tool_start', name: t.name, input: safeParse(t.args) };

    const settled = await Promise.all(toolList.map(async (t) => {
      const startedAt = Date.now();
      let output, status = 'ok', error;
      try {
        output = await runTool(t.name, safeParse(t.args));
        if (output && typeof output === 'object' && output.error) { status = 'error'; error = output.error; }
      } catch (e) { status = 'error'; error = e.message || String(e); output = { error: 'tool_threw', message: error }; }
      return { t, output, status, error, duration_ms: Date.now() - startedAt };
    }));

    // Cap each tool result so a few big ones can't fill a small window (24k chars ~ 6k
    // tokens). Tighter on small-context models, where the system prompt already eats a third.
    const toolCap = CONTEXT < 60_000 ? 8_000 : 24_000;
    for (const { t, output, status, error, duration_ms } of settled) {
      if (status === 'ok' && String(t.name).startsWith('propose_')) proposedDraft = true;
      const sources = status === 'ok' ? extractSources(t.name, output) : [];
      const rows    = status === 'ok' ? countRows(output) : 0;
      const subject = status === 'ok' ? subjectFromOutput(output) : null;
      toolCalls.push({ name: t.name, input: safeParse(t.args), output, duration_ms, status, error, sources, rows, subject });
      yield { type: 'tool_end', name: t.name, status, duration_ms, sources, rows, error, subject };

      // A widget renders WHERE THE AGENT REACHED FOR IT, and this marker is the only record of
      // that position — the answer's text and its tool calls are stored in separate columns.
      // Appended to the text, never yielded: the live stream would print "[[widget:3]]"
      // mid-sentence, and the client swaps in the persisted message when the turn ends.
      //
      // THE OPEN MODELS RUN HERE. The Anthropic loop carries its own copy of this, and while
      // this one was missing, every widget from GLM, DeepSeek or a local model fell to the foot
      // of the message no matter where the model called for it — which reads as a prompt
      // problem and is not one.
      const marker = status === 'ok' ? inlineMarker(t.name) : null;
      if (marker) {
        if (finalText && !finalText.endsWith('\n\n')) finalText += '\n\n';
        finalText += `[[${marker}:${toolCalls.length - 1}]]\n\n`;
      }
      // The SAME serializer the Anthropic runners use. Rolling its own JSON.stringify here
      // is how this path missed the cite tokens entirely — GLM was asked to cite by copying
      // a token, found none in its tool results, and correctly cited nothing.
      messages.push({ role: 'tool', tool_call_id: t.id, content: toolResultJson(output, toolCap) });
    }

    if (finalText && !finalText.endsWith('\n\n')) { finalText += '\n\n'; yield { type: 'text', text: '\n\n' }; }
  }

  // DRAFT RESCUE — the backstop for weak tool discipline. If the model wrote an email as
  // prose but never called propose_email, there's no pending_action, so no approval card
  // renders (the exact "it just shows in the chat" bug). Force ONE propose_email call so the
  // draft lands in the card. Best-effort: gated to an email-shaped reply (has a Subject line),
  // needs the endpoint to honor forced tool_choice, and any failure just leaves the text as-is.
  if (!proposedDraft && /(^|\n)\s*subject\s*:/i.test(finalText) && finalText.length > 120) {
    try {
      const forced = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model: model.modelId,
          messages: [
            ...messages,
            { role: 'assistant', content: finalText },
            { role: 'user', content: 'That email only reaches the operator if it goes through the propose_email tool (which puts it in an approval card they can send). Call propose_email now: focus = the person this email is for (their name or email from the conversation), a real subject, and the full body you just wrote. Output ONLY the tool call.' },
          ],
          tools: oaiTools,
          tool_choice: { type: 'function', function: { name: 'propose_email' } },
          ...tokenCapParam(2048),
          stream: false,
        }),
      });
      const j = forced.ok ? await forced.json() : null;
      const call = j?.choices?.[0]?.message?.tool_calls?.[0];
      if (call?.function?.name === 'propose_email') {
        const input = safeParse(call.function.arguments);
        yield { type: 'tool_start', name: 'propose_email', input };
        const startedAt = Date.now();
        let output, status = 'ok', error;
        try {
          output = await runTool('propose_email', input);
          if (output && typeof output === 'object' && output.error) { status = 'error'; error = output.error; }
        } catch (e) { status = 'error'; error = e.message || String(e); output = { error: 'tool_threw', message: error }; }
        const duration_ms = Date.now() - startedAt;
        // A proposed draft cites nothing — it IS the output, not a read of the record.
        toolCalls.push({ name: 'propose_email', input, output, duration_ms, status, error, sources: [], rows: 0 });
        yield { type: 'tool_end', name: 'propose_email', status, duration_ms, sources: [], rows: 0, error };
        if (status === 'ok') {
          // Replace the pasted email with a one-line note; the draft now lives in the card.
          // (The prose already streamed live, but this is what persists + shows on reload.)
          finalText = `Drafted an email for ${input?.focus || 'that contact'} — it's ready for you to review and send in the card below.`;
        }
      }
    } catch (err) {
      console.warn('[harness] draft rescue failed:', err?.message);
    }
  }

  // Out of turns without an answer — the same rescue the Anthropic path has. The model spent its
  // budget reading the graph: it HAS the context, it just never reached the answer. Take the
  // tools away so it cannot gather again, and make it write. Fires on running out of rounds
  // even when there is text, because between-round narration is not an answer (GET-238) —
  // unless a document was already handed over, which IS the answer.
  const handedOver = toolCalls.some(t => t.status === 'ok' && ['present_document', 'present_brief', 'present_answer'].includes(t.name));
  if (!finalText || (!finished && !handedOver && !proposedDraft)) {
    try {
      messages.push({ role: 'user', content: OUT_OF_STEPS_PROMPT });
      if (finalText && !finalText.endsWith('\n\n')) { finalText += '\n\n'; yield { type: 'text', text: '\n\n' }; }
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model: model.modelId, messages,   // no `tools` — it cannot gather, so it must write
          ...tokenCapParam(Math.max(OUT_FLOOR, Math.min(tokenLimit(), CONTEXT - inputEst() - MARGIN))),
          stream: true, stream_options: { include_usage: true },
        }),
      });
      if (resp.ok && resp.body) {
        for await (const data of sseData(resp)) {
          if (data === '[DONE]') break;
          let json; try { json = JSON.parse(data); } catch { continue; }
          if (json.usage && onUsage) onUsage(normalizeUsage(json.usage), json.id);
          const t = json.choices?.[0]?.delta?.content;
          if (t) { finalText += t; yield { type: 'text', text: t }; }
        }
      }
    } catch (e) {
      console.warn('[harness] closing turn failed:', e?.message);
    }
  }

  if (!finalText) {
    // A DOCUMENT IS AN ANSWER. Saying "I couldn't compose an answer" with a finished brief
    // or plan open beside the message is the product calling its own work a failure — and the
    // operator is looking straight at it.
    const presented = toolCalls.find(
      t => t.status === 'ok' && ['present_document', 'present_brief', 'present_answer'].includes(t.name),
    );
    finalText = presented
      ? `${presented.output?.title || 'It'} is ready — open beside this message.`
      : "I couldn't compose an answer for that — try rephrasing the question or asking about a specific person, company, or list.";
    yield { type: 'text', text: finalText };
  }
  yield { type: 'done', content: finalText, toolCalls };
}
