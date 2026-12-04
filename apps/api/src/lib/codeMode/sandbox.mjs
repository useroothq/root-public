// Code Mode's sandbox (GET-1636): run an agent's script in QuickJS, in process.
//
// QuickJS is a separate JS engine compiled to WebAssembly. The script gets no Node, no fetch, no
// timers, no modules: only `api.<name>(args)` (the catalog) and `console.log`. Each api call is a
// promise the host settles, so `Promise.all` fans out for real. Limits: wall-clock time (also
// while waiting on a call), memory, stack, number of api calls, calls in flight at once, and the
// size of what comes back.
//
// `call(name, args, { signal })` is injected: the route passes one that goes through the real /v2
// routes with the caller's key, so scope and metering are the API's own. This file knows nothing
// about HTTP. `signal` aborts when the script is over, so a call still in flight stops too.
//
// Reliability (GET-1652), what agents' real scripts hit:
// - Every run gets its OWN WebAssembly module (about 1-3 ms). A stack overflow leaves QuickJS's
//   runtime teardown failing an internal assertion; in one shared module about a dozen of those
//   broke every later script in the process ("QuickJSUnwrapError"). A fresh module per run also
//   means nothing at all is shared between two callers' scripts.
// - At most 8 api calls in flight: `Promise.all` over 100 ids would otherwise open 100 loopback
//   requests at once, each one a full key check and read. The rest wait their turn (inside the
//   time limit).
// - The answer is plain data: a Map becomes an object, a Set an array, a BigInt a number (or a
//   string past 2^53), so a grouped answer is never silently `{}`. A function or a circular
//   answer is an error that says what to return instead.
// - Errors name the line (counted from the top of the script); an api error carries `status`
//   and `code`; TypeScript annotations an agent writes by habit are stripped, not refused.

import * as nodeModule from 'node:module';
import { newQuickJSWASMModule, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import { CATALOG } from './catalog.mjs';

const DEFAULTS = {
  timeoutMs: 20_000,
  maxCalls: 100,
  maxConcurrent: 8,
  maxResultBytes: 60_000,
  memoryBytes: 64 * 1024 * 1024,
  maxLogLines: 50,
  maxLogLineChars: 2000,
  // QuickJS's own stack cap. 1 MB let a recursion after an `await` overflow V8's native stack
  // first (the jobs run from a different depth), which threw out of the engine. 256 KB still
  // allows about 1,400 nested calls and trips QuickJS's catchable "stack overflow" first.
  stackBytes: 256 * 1024,
};

// The script is the body of this function; HEAD is one line, so script line N is engine line N + 1.
const HEAD = '(async () => {\n';
const wrap = (code) => `${HEAD}${code}\n})().then(__ns_answer)`;

const prelude = (names) => `
(() => {
  const call = globalThis.__call; delete globalThis.__call;
  const log = globalThis.__log; delete globalThis.__log;
  // Plain data: what JSON can't carry would otherwise vanish (a Map is {} to JSON.stringify).
  const toData = (x) => {
    if (typeof x === 'bigint') return Number.isSafeInteger(Number(x)) ? Number(x) : String(x);
    if (x instanceof Map) return Object.fromEntries([...x].map(([k, v]) => [typeof k === 'string' ? k : String(k), v]));
    if (x instanceof Set) return [...x];
    return x;
  };
  const show = (v) => {
    if (typeof v === 'string') return v;
    if (v === undefined) return 'undefined';
    if (typeof v === 'function') return '[Function' + (v.name ? ': ' + v.name : '') + ']';
    if (typeof v === 'symbol') return v.toString();
    if (v instanceof Error) return v.name + ': ' + v.message;
    const seen = new WeakSet();
    try {
      const s = JSON.stringify(v, (k, x) => {
        x = toData(x);
        if (x && typeof x === 'object') { if (seen.has(x)) return '[Circular]'; seen.add(x); }
        return x;
      });
      return s === undefined ? String(v) : s;
    } catch { return String(v); }
  };
  const answer = (v) => {
    if (typeof v === 'function') throw new TypeError('the script returned a function: return data (an object, array, string or number)');
    if (typeof v === 'symbol') throw new TypeError('the script returned a symbol: return data (an object, array, string or number)');
    try {
      return JSON.stringify(v === undefined ? null : v, (k, x) => toData(x)) ?? 'null';
    } catch (e) {
      if (/circular/i.test(String(e && e.message))) throw new TypeError('the answer has a circular reference: return plain data, e.g. pick the fields you need');
      throw e;
    }
  };
  Object.defineProperty(globalThis, '__ns_answer', { value: answer });
  globalThis.console = { log: (...a) => log(a.map(show).join(' ')) };
  globalThis.console.error = globalThis.console.warn = globalThis.console.info = globalThis.console.debug = globalThis.console.log;
  const api = {};
  for (const n of ${JSON.stringify(names)}) {
    api[n] = (args) => call(n, JSON.stringify(args ?? {})).then((s) => JSON.parse(s));
  }
  globalThis.api = Object.freeze(api);
})();
`;

/** Node's own type stripper (22.13+), when there is one. Positions are kept, so lines still match. */
function stripTypes(src) {
  const strip = nodeModule.stripTypeScriptTypes;
  if (typeof strip !== 'function') return null;
  try { return strip(src, { mode: 'strip' }); } catch { return null; }
}
const looksTypeScript = (code) => /(\b(const|let|var)\s+\w+\s*:\s*\w)|\)\s*:\s*\w+\s*[{=]|\bas\s+(any|unknown|string|number|const|[A-Z]\w*)\b|^\s*(interface|type|enum)\s+\w+/m.test(code);

/**
 * Run `code` as the body of an async function. Resolves (never rejects) with
 * { ok, result?, error?, truncated?, bytes?, logs, calls, ms }.
 */
export async function runScript(code, { call, names = CATALOG.map((e) => e.name), ...opts } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const started = Date.now();
  const deadline = started + o.timeoutMs;
  const logs = [];
  let dropped = 0;
  const allowed = new Set(names);
  const stop = new AbortController();
  let calls = 0;
  let done = false;
  const deferreds = [];
  const codeLines = String(code).split('\n');

  // At most maxConcurrent host calls at once; the rest queue (and stop queueing once the run is over).
  let active = 0;
  const waiting = [];
  const acquire = () => (active < o.maxConcurrent ? (active++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
  const release = () => { const next = waiting.shift(); if (next) next(); else active--; };

  const QuickJS = await newQuickJSWASMModule();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(o.memoryBytes);
  runtime.setMaxStackSize(o.stackBytes);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  const vm = runtime.newContext();

  // Anything that throws out of the engine on the host side (it can: a native stack overflow, an
  // engine assertion) ends this run with that error. Before GET-1652 a throw from pump(), which runs
  // inside a host promise callback, was an unhandled rejection that took the whole API down.
  let fail;
  const fatal = new Promise((resolve) => { fail = (e) => resolve({ fatal: e }); });
  const pump = () => {
    if (done || !vm.alive) return;
    try {
      const r = runtime.executePendingJobs();
      if (r?.error) r.error.dispose();
    } catch (e) { fail(e); }
  };

  const finish = (out) => {
    done = true;
    if (dropped) logs.push(`[${dropped} more console lines dropped: the limit is ${o.maxLogLines}]`);
    return { ...out, logs, calls, ms: Date.now() - started };
  };

  const describe = (err) => {
    const msg = typeof err === 'object' && err
      ? `${err.name ? `${err.name}: ` : ''}${err.message ?? JSON.stringify(err)}`
      : String(err);
    if (/interrupted/i.test(msg) || Date.now() >= deadline) return `time limit: the script ran past ${o.timeoutMs} ms`;
    if (/out of memory/i.test(msg)) return `memory limit: the script used more than ${Math.round(o.memoryBytes / 1024 / 1024)} MB (${msg})`;
    return msg + where(err);
  };
  // The script line an error points at: from lineNumber (a syntax error) or the first script frame.
  const where = (err) => {
    if (!err || typeof err !== 'object') return '';
    let n = Number(err.lineNumber);
    if (!Number.isFinite(n)) {
      const m = /script\.js:(\d+)/.exec(String(err.stack ?? ''));
      n = m ? Number(m[1]) : NaN;
    }
    const line = n - 1;
    if (!(line >= 1 && line <= codeLines.length)) return '';
    const src = codeLines[line - 1].trim().slice(0, 120);
    return ` (line ${line}${src ? `: ${src}` : ''})`;
  };

  try {
    const logFn = vm.newFunction('__log', (h) => {
      if (logs.length < o.maxLogLines) logs.push(vm.getString(h).slice(0, o.maxLogLineChars));
      else dropped++;
    });
    vm.setProp(vm.global, '__log', logFn);
    logFn.dispose();

    const callFn = vm.newFunction('__call', (nameH, argsH) => {
      const name = vm.getString(nameH);
      const argsJson = vm.getString(argsH);
      const deferred = vm.newPromise();
      deferreds.push(deferred);
      const reject = (err) => {
        if (done || !vm.alive) return;
        try {
          const e = vm.newError(String(err?.message ?? err));
          if (Number.isFinite(err?.status)) { const n = vm.newNumber(err.status); vm.setProp(e, 'status', n); n.dispose(); }
          if (typeof err?.code === 'string') { const c = vm.newString(err.code); vm.setProp(e, 'code', c); c.dispose(); }
          deferred.reject(e);
          e.dispose();
        } catch (e) { fail(e); return; }
        pump();
      };
      const refuse = (message, code) => queueMicrotask(() => reject(Object.assign(new Error(message), { code })));
      if (!allowed.has(name)) { refuse(`${name} is not in the read API`, 'not_in_api'); return deferred.handle; }
      if (calls >= o.maxCalls) { refuse(`too many api calls: the limit is ${o.maxCalls} per script`, 'too_many_calls'); return deferred.handle; }
      calls++;
      let args;
      try { args = JSON.parse(argsJson); } catch { args = {}; }
      acquire()
        .then(() => {
          if (done) throw new Error('the script is over');
          return call(name, args, { signal: stop.signal });
        })
        .finally(release)
        .then((value) => {
          if (done || !vm.alive) return;
          const s = vm.newString(JSON.stringify(value ?? null));
          deferred.resolve(s);
          s.dispose();
          pump();
        }, reject)
        .catch(fail);
      return deferred.handle;
    });
    vm.setProp(vm.global, '__call', callFn);
    callFn.dispose();

    vm.unwrapResult(vm.evalCode(prelude(names))).dispose();

    let evaluated = vm.evalCode(wrap(code), 'script.js');
    if (evaluated.error) {
      // Nothing ran: a parse error is reported before the body starts. Try it again without types.
      const err = vm.dump(evaluated.error);
      evaluated.error.dispose();
      const stripped = err?.name === 'SyntaxError' ? stripTypes(wrap(code)) : null;
      evaluated = stripped && stripped !== wrap(code) ? vm.evalCode(stripped, 'script.js') : null;
      if (!evaluated || evaluated.error) {
        if (evaluated?.error) evaluated.error.dispose();
        const hint = looksTypeScript(code) ? '. Scripts are JavaScript: drop the type annotations.' : '';
        return finish({ ok: false, error: describe(err) + hint });
      }
    }
    const promiseHandle = evaluated.value;
    const settled = vm.resolvePromise(promiseHandle);
    promiseHandle.dispose();
    pump();

    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), Math.max(0, deadline - Date.now()));
    });
    const outcome = await Promise.race([settled, timeout, fatal]);
    clearTimeout(timer);

    if (outcome.fatal) return finish({ ok: false, error: describe(outcome.fatal) });
    if (outcome.timedOut) return finish({ ok: false, error: `time limit: the script ran past ${o.timeoutMs} ms` });
    if (outcome.error) {
      const err = vm.dump(outcome.error);
      outcome.error.dispose();
      return finish({ ok: false, error: describe(err) });
    }
    const json = vm.getString(outcome.value);
    outcome.value.dispose();
    const bytes = Buffer.byteLength(json);
    if (bytes > o.maxResultBytes) {
      // Cut on a byte boundary, then drop a character the cut split.
      const cut = Buffer.from(json).subarray(0, o.maxResultBytes).toString('utf8').replace(/�+$/, '');
      return finish({ ok: true, truncated: true, bytes, result: cut });
    }
    return finish({ ok: true, result: JSON.parse(json) });
  } catch (e) {
    return finish({ ok: false, error: describe(e) });
  } finally {
    done = true;
    stop.abort();
    for (const d of deferreds) { try { if (d.alive) d.dispose(); } catch { /* already settled */ } }
    // After a stack overflow QuickJS's teardown can fail an internal assertion; this module is
    // this run's alone and is dropped either way, so that costs nothing.
    try { vm.dispose(); } catch { /* a pending promise can hold handles; the runtime goes anyway */ }
    try { runtime.dispose(); } catch { /* same */ }
  }
}
