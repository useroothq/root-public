// The Root client: one method per documented /v2 operation, typed from the OpenAPI spec
// (src/schema.ts, generated). No runtime dependencies and no Node-only APIs: it needs a global
// fetch, AbortController and URL (Node 18+, Deno, Bun, browsers, edge runtimes) or a fetch passed in.
//
// Reliability (GET-1651):
//   - Every failure is a RootError: an API answer (status, code, detail), and also a timeout
//     (status 0, code `timeout`), a network failure (status 0, `network_error`), a redirect on a
//     write (`redirect`) and a 2xx answer that is not JSON (`invalid_response`, e.g. an HTML page
//     from a proxy or a base URL that points at the web app). A caller's own AbortSignal rejects
//     with its abort reason, as fetch does.
//   - Retries (maxRetries, default 2) with exponential backoff and jitter, honouring Retry-After:
//     429 always (the API refused it before running it); 408, 502, 503, 504, timeouts and network
//     failures only when the call is safe to repeat: GET, the read-only POSTs (context, query, sql),
//     and record when every observation carries an external_id (the API drops repeats).
//   - The timeout covers the whole call, the body included, not just the headers.
import type { components, operations } from './schema.js';

export const SDK_VERSION = '0.1.0';
export const DEFAULT_BASE_URL = 'https://api.useroothq.com';

type Schemas = components['schemas'];
type Op = keyof operations;
type QueryOf<K extends Op> = operations[K]['parameters'] extends { query?: infer Q } ? NonNullable<Q> : never;
type BodyOf<K extends Op> = operations[K] extends { requestBody: { content: { 'application/json': infer B } } } ? B : never;
type ResultOf<K extends Op> = operations[K]['responses'] extends { 200: { content: { 'application/json': infer R } } } ? R : never;

// The shapes callers reach for, by plain names.
export type Account = Schemas['Account'];
export type AccountList = Schemas['AccountList'];
export type AccountRecord = Schemas['AccountRecord'];
export type Ambiguous = Schemas['Ambiguous'];
export type Attention = Schemas['Attention'];
export type AttentionItem = Schemas['AttentionItem'];
export type Brain = Schemas['Brain'];
export type Claim = Schemas['Claim'];
export type Context = Schemas['Context'];
export type ContextIntent = Schemas['ContextIntent'];
export type ContextRequest = Schemas['ContextRequest'];
export type Deal = Schemas['Deal'];
export type DealDetail = Schemas['DealDetail'];
export type DealList = Schemas['DealList'];
export type Fact = Schemas['Fact'];
export type InboxItem = Schemas['InboxItem'];
export type Observation = Schemas['Observation'];
export type Person = Schemas['Person'];
export type PersonDetail = Schemas['PersonDetail'];
export type PersonList = Schemas['PersonList'];
export type Pulse = Schemas['Pulse'];
export type QueryRequest = Schemas['QueryRequest'];
export type RecordRequest = Schemas['RecordRequest'];
export type RecordResult = Schemas['RecordResult'];
export type Stage = Schemas['Stage'];
export type Task = Schemas['Task'];
export type Whoami = Schemas['Whoami'];
export type SqlRequest = Schemas['SqlRequest'];
export type SqlResult = Schemas['SqlResult'];
/** The `error` codes POST /v2/sql answers with when it refuses or fails a query. */
export type SqlErrorCode = Schemas['SqlErrorBody']['error'];
export type WorkspaceStatus = Schemas['WorkspaceStatus'];

export type ListAccountsParams = QueryOf<'listAccounts'>;
export type GetAccountParams = QueryOf<'getAccount'>;
export type AccountOutlookParams = QueryOf<'accountOutlook'>;
export type PipelineOutlookParams = QueryOf<'pipelineOutlook'>;
export type ListPeopleParams = QueryOf<'listPeople'>;
export type ListDealsParams = QueryOf<'listDeals'>;
export type AttentionParams = QueryOf<'attention'>;
export type InboxParams = QueryOf<'inbox'>;
export type ListConversationsParams = QueryOf<'listConversations'>;
export type SearchConversationsParams = QueryOf<'searchConversations'>;
export type ConversationSourceParams = QueryOf<'conversationSource'>;
export type PulseParams = QueryOf<'pulse'>;
export type TasksParams = QueryOf<'tasks'>;
export type BrainSearchParams = QueryOf<'brainSearch'>;
export type BrainFileParams = QueryOf<'brainFile'>;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface RootOptions {
  /** A Root API key (`pk_…`). Defaults to the ROOT_API_KEY environment variable. */
  apiKey?: string;
  /**
   * Defaults to https://api.useroothq.com, or ROOT_API_URL. A self-hosted origin works the
   * same, with or without a path prefix (`https://ns.example/api` behind a proxy).
   */
  baseUrl?: string;
  /** A fetch implementation; defaults to the global one. */
  fetch?: FetchLike;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  /** Abort a call after this many milliseconds, body included (default 60 000; 0 = never). Per attempt. */
  timeoutMs?: number;
  /** Retries after the first attempt, for the failures it is safe to retry (default 2; 0 = never). */
  maxRetries?: number;
  /** The longest wait before a retry, Retry-After included (default 60 000 ms). A longer Retry-After is not waited for. */
  maxRetryDelayMs?: number;
}

/** Options for one call. */
export interface RequestOptions {
  query?: QueryInput;
  body?: unknown;
  /** Cancel the call. It rejects with the signal's reason and is not retried. */
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  /** Safe to send twice? Defaults to true for GET/HEAD/PUT/DELETE, false otherwise. */
  idempotent?: boolean;
  headers?: Record<string, string>;
}

/**
 * Every failure: an API answer that is not 2xx, and also a call that never got one.
 * `status` is the HTTP status, or 0 when there was no answer (`code` `timeout` or `network_error`).
 * `code` is the API's stable error code (`entity_not_found`, `unknown_query_param`, `rate_limited`,
 * `sql_rejected`, …) or the SDK's own (`timeout`, `network_error`, `redirect`, `invalid_response`).
 */
export class RootError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: string | null;
  readonly body: unknown;
  /** Seconds the API asked us to wait (Retry-After), when it said. */
  readonly retryAfter: number | null;

  constructor(status: number, body: unknown, statusText = '', extra: { code?: string; detail?: string; retryAfter?: number | null; cause?: unknown } = {}) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const code = extra.code ?? (typeof b.error === 'string' ? b.error : null);
    const detail = extra.detail ?? (typeof b.detail === 'string' ? b.detail : typeof b.message === 'string' ? b.message : null);
    const what = status ? `Root API error ${status}` : 'Root request failed';
    super(`${what}: ${code || statusText || 'request failed'}${detail ? `: ${detail}` : ''}`, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = 'RootError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.body = body;
    this.retryAfter = extra.retryAfter ?? null;
  }
}

type Scalar = string | number | boolean | Date;
type QueryInput = Record<string, Scalar | ReadonlyArray<Scalar | null | undefined> | null | undefined>;

const RETRY_ALWAYS = new Set([429]);
const RETRY_IF_IDEMPOTENT = new Set([408, 502, 503, 504]);
// POSTs that only read or compute: safe to send twice.
const READ_ONLY_POSTS = new Set(['/v2/context', '/v2/query', '/v2/sql']);

const scalar = (v: Scalar): string => (v instanceof Date ? v.toISOString() : String(v));

/** Retry-After in seconds (delta-seconds or an HTTP date), or null. */
function parseRetryAfter(h: string | null, now = Date.now()): number | null {
  if (!h) return null;
  const n = Number(h.trim());
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, (t - now) / 1000) : null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal!.reason); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The base URL, checked: http(s), no query or fragment, no trailing slash. */
function checkBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch {
    throw new Error(`Root: baseUrl ${JSON.stringify(raw)} is not a URL. Include the scheme, e.g. https://api.useroothq.com`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`Root: baseUrl must be http(s), got ${u.protocol}`);
  if (u.search || u.hash) throw new Error('Root: baseUrl must not carry a query string or fragment.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function env(name: string): string | undefined {
  const v = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
  return v && v.trim() ? v.trim() : undefined;
}

/** Narrow a getAccount / context answer: true when a name matched several records. */
export function isAmbiguous(x: unknown): x is Ambiguous {
  return !!x && typeof x === 'object' && (x as { status?: unknown }).status === 'ambiguous';
}

export class Root {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxRetryDelayMs: number;

  constructor(options: RootOptions = {}) {
    const apiKey = (options.apiKey ?? env('ROOT_API_KEY'))?.trim();
    if (!apiKey) throw new Error('Root: no API key. Pass { apiKey } or set ROOT_API_KEY.');
    const f = options.fetch ?? (typeof globalThis.fetch === 'function' ? (globalThis.fetch.bind(globalThis) as FetchLike) : undefined);
    if (!f) throw new Error('Root: no fetch available. Use Node 18+ or pass { fetch }.');
    this.apiKey = apiKey;
    this.baseUrl = checkBaseUrl(options.baseUrl ?? env('ROOT_API_URL') ?? DEFAULT_BASE_URL);
    this.fetchImpl = f;
    this.headers = options.headers ?? {};
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
  }

  /** Any /v2 route, for what the typed methods do not cover yet. Returns the parsed JSON (null for an empty answer). */
  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    method = method.toUpperCase();
    const url = new URL(this.baseUrl + (path.startsWith('/') ? path : `/${path}`));
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        const items = (v as ReadonlyArray<Scalar | null | undefined>).filter((x): x is Scalar => x !== undefined && x !== null);
        if (items.length) url.searchParams.set(k, items.map(scalar).join(','));
      } else {
        url.searchParams.set(k, scalar(v as Scalar));
      }
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.headers,
      ...opts.headers,
      Authorization: `Bearer ${this.apiKey}`,
      // `sdk` is the source the API's op log files these calls under; contract 2 is the current list shape.
      'X-Root-Client': 'sdk',
      'X-Root-Contract': '2',
      'X-Root-Agent': `root-sdk-ts/${SDK_VERSION}`,
    };
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const readOnly = method === 'GET' || method === 'HEAD';
    const idempotent = opts.idempotent ?? (readOnly || method === 'PUT' || method === 'DELETE' || READ_ONLY_POSTS.has(url.pathname.slice(url.pathname.indexOf('/v2/'))));
    const maxRetries = Math.max(0, opts.maxRetries ?? this.maxRetries);
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;

    for (let attempt = 0; ; attempt++) {
      let err: RootError;
      try {
        return await this.once<T>(method, url.toString(), headers, body, readOnly, timeoutMs, opts.signal);
      } catch (e) {
        if (!(e instanceof RootError)) throw e;   // the caller's own abort
        err = e;
      }
      const retryable = RETRY_ALWAYS.has(err.status)
        || (idempotent && (RETRY_IF_IDEMPOTENT.has(err.status) || err.code === 'timeout' || err.code === 'network_error'));
      if (!retryable || attempt >= maxRetries) throw err;
      const backoff = Math.min(8_000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2);
      const wait = err.retryAfter != null ? err.retryAfter * 1000 : backoff;
      if (wait > this.maxRetryDelayMs) throw err;
      await sleep(wait, opts.signal);
    }
  }

  private async once<T>(method: string, url: string, headers: Record<string, string>, body: string | undefined, followRedirects: boolean, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw signal.reason;
    const ctl = new AbortController();
    let timedOut = false;
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs) : null;
    const onAbort = () => ctl.abort(signal!.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    // A write is never sent on across a redirect: fetch would turn a POST into a GET on a 301/302
    // and drop its body. Reads follow redirects (http to https, a moved host).
    const init: RequestInit = { method, headers, body, signal: ctl.signal, redirect: followRedirects ? 'follow' : 'manual' };
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(url, init);
      text = await res.text();
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (timedOut) throw new RootError(0, null, '', { code: 'timeout', detail: `no complete answer within ${timeoutMs} ms`, cause: e });
      throw new RootError(0, null, '', { code: 'network_error', detail: (e as Error)?.message ?? String(e), cause: e });
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      const to = res.headers.get('location');
      throw new RootError(res.status, null, res.statusText, {
        code: 'redirect',
        detail: `the API answered ${method} with a redirect${to ? ` to ${to}` : ''}; a write is not re-sent across a redirect. Set baseUrl to the final address (https?).`,
      });
    }
    let data: unknown = null;
    let parsed = true;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; parsed = false; }
    }
    if (!res.ok) throw new RootError(res.status, data, res.statusText, { retryAfter: parseRetryAfter(res.headers.get('retry-after')) });
    if (!parsed) {
      const type = res.headers.get('content-type') ?? 'no content type';
      throw new RootError(res.status, data, res.statusText, {
        code: 'invalid_response',
        detail: `expected JSON, got ${type}: ${text.slice(0, 120)}. Is baseUrl the API (not the web app)?`,
      });
    }
    return data as T;
  }

  /**
   * Every item of a list, page by page: `for await (const a of ns.paginate('listAccounts', { include: 'all' }))`.
   * Advances by what each page held (the API may cap `limit`), and stops at `has_more: false` or an empty page.
   */
  async *paginate<K extends PageOp>(op: K, params?: Omit<PageParams<K>, 'offset'> & { offset?: number }): AsyncGenerator<PageItem<K>, void, undefined> {
    let offset = params?.offset ?? 0;
    const key = PAGE_KEYS[op];
    for (;;) {
      const page = (await (this[op] as (p: object) => Promise<Record<string, unknown>>)({ ...params, offset })) ?? {};
      const items = (page[key] ?? []) as PageItem<K>[];
      for (const item of items) yield item;
      if (!page.has_more || items.length === 0) return;
      offset += items.length;
    }
  }

  private get<K extends Op>(path: string, query?: object, opts?: CallOptions): Promise<ResultOf<K>> {
    return this.request<ResultOf<K>>('GET', path, { ...opts, query: query as QueryInput | undefined });
  }

  private post<K extends Op>(path: string, body: BodyOf<K>, opts?: CallOptions): Promise<ResultOf<K>> {
    return this.request<ResultOf<K>>('POST', path, { ...opts, body });
  }

  // ── Identity ──────────────────────────────────────────────────────────────────────────────
  /** Who this key acts as: workspace, person, scope, GTM roles, setup and usage left. */
  whoami() { return this.get<'whoami'>('/v2/workspace/whoami'); }
  /** What is set up, and the next steps. */
  workspaceStatus() { return this.get<'workspaceStatus'>('/v2/workspace/status'); }

  // ── Accounts and people ───────────────────────────────────────────────────────────────────
  /** List accounts. `last_activity_before: '30d'` finds the quiet ones. */
  listAccounts(params?: ListAccountsParams) { return this.get<'listAccounts'>('/v2/accounts', params); }
  /** One full account record. `id`: entity UUID, email, domain, LinkedIn URL or name (check isAmbiguous). */
  getAccount(id: string, params?: GetAccountParams) { return this.get<'getAccount'>(`/v2/accounts/${enc(id)}`, params); }
  /** One account's deal health and chance to close. */
  accountOutlook(id: string, params?: AccountOutlookParams) { return this.get<'accountOutlook'>(`/v2/accounts/${enc(id)}/outlook`, params); }
  /** Open deals ranked by how likely they are to close within N days. */
  pipelineOutlook(params?: PipelineOutlookParams) { return this.get<'pipelineOutlook'>('/v2/accounts/outlook', params); }
  /** List people. */
  listPeople(params?: ListPeopleParams) { return this.get<'listPeople'>('/v2/people', params); }
  /** One person, by entity UUID, email or LinkedIn URL. */
  getPerson(id: string) { return this.get<'getPerson'>(`/v2/people/${enc(id)}`); }

  // ── Deals ─────────────────────────────────────────────────────────────────────────────────
  /** List deals (read-only: deals are created and moved in the CRM). */
  listDeals(params?: ListDealsParams) { return this.get<'listDeals'>('/v2/deals', params); }
  /** One deal in full, by deal UUID or `implied:<account id>`. */
  getDeal(id: string) { return this.get<'getDeal'>(`/v2/deals/${enc(id)}`); }

  // ── Context ───────────────────────────────────────────────────────────────────────────────
  /** Engineered context for one focus and one task. Call it before a meeting or a draft. */
  context(body: ContextRequest) { return this.post<'context'>('/v2/context', body); }
  /** Activity and facts across many entities. */
  query(body: QueryRequest = {}) { return this.post<'query'>('/v2/query', body); }
  /**
   * One read-only SQL query over the warehouse views (accounts, people, deals, activities,
   * deal_stage_history, sync_runs). `rows` are arrays in `columns` order. A refused query throws
   * RootError with `code` `sql_rejected` and the reason in `detail`.
   */
  sql(body: SqlRequest | string, opts?: CallOptions) {
    return this.post<'sql'>('/v2/sql', typeof body === 'string' ? { query: body } : body, opts);
  }

  // ── Attention ─────────────────────────────────────────────────────────────────────────────
  /** What needs attention now: accounts gone quiet, facts decayed, meetings, commitments. */
  attention(params?: AttentionParams) { return this.get<'attention'>('/v2/attention', params); }
  /** The Inbox: who to go back to, and why. */
  inbox(params?: InboxParams) { return this.get<'inbox'>('/v2/inbox', params); }
  /** One Inbox row, any status. */
  getInboxItem(id: string) { return this.get<'getInboxItem'>(`/v2/inbox/${enc(id)}`); }
  /** Tasks from calls and emails. */
  tasks(params?: TasksParams) { return this.get<'tasks'>('/v2/action-items', params); }

  // ── Conversations ─────────────────────────────────────────────────────────────────────────
  /** Conversation cards (calls, emails, meetings). */
  listConversations(params?: ListConversationsParams) { return this.get<'listConversations'>('/v2/conversations', params); }
  /** Search what was said across conversations. */
  searchConversations(params: SearchConversationsParams) { return this.get<'searchConversations'>('/v2/conversations/search', params); }
  /** The words of one source (`source://…`). */
  conversationSource(params: ConversationSourceParams) { return this.get<'conversationSource'>('/v2/conversations/source', params); }
  /** Topics and points heard across calls: objections, feature asks, pricing, competitors. */
  pulse(params?: PulseParams) { return this.get<'pulse'>('/v2/pulse', params); }

  // ── Brain ─────────────────────────────────────────────────────────────────────────────────
  /** The GTM Brain overview. */
  brain() { return this.get<'brain'>('/v2/gtm-brain'); }
  /** Search the GTM Brain's files. */
  brainSearch(params: BrainSearchParams) { return this.get<'brainSearch'>('/v2/gtm-brain/search', params); }
  /** Read one GTM Brain file by path or id. */
  brainFile(params: BrainFileParams) { return this.get<'brainFile'>('/v2/gtm-brain/file', params); }

  // ── Metrics ───────────────────────────────────────────────────────────────────────────────
  /** Every number Root reports, with its definition and the workspace's settings behind it. */
  metricDefinitions() { return this.get<'metricDefinitions'>('/v2/metrics/definitions'); }

  // ── Record ────────────────────────────────────────────────────────────────────────────────
  /** Record what happened or what you learned. The one write; Root derives the facts. */
  record(body: RecordRequest, opts?: CallOptions) {
    // Safe to resend only when the API can tell a repeat: every observation has an external_id.
    const idempotent = Array.isArray(body?.observations) && body.observations.length > 0
      && body.observations.every((o) => typeof o?.external_id === 'string' && o.external_id !== '');
    return this.post<'record'>('/v2/observations', body, { idempotent, ...opts });
  }
}

const enc = (s: string) => {
  if (typeof s !== 'string' || s === '') throw new TypeError('Root: an id is required.');
  return encodeURIComponent(s);
};

/** Per-call options for the typed methods. */
export type CallOptions = Pick<RequestOptions, 'signal' | 'timeoutMs' | 'maxRetries' | 'idempotent' | 'headers'>;

const PAGE_KEYS = { listAccounts: 'accounts', listPeople: 'people', listDeals: 'deals', listConversations: 'conversations' } as const;
/** The list operations `paginate` walks. */
export type PageOp = keyof typeof PAGE_KEYS;
type PageParams<K extends PageOp> = NonNullable<QueryOf<K>>;
type PageItem<K extends PageOp> = ResultOf<K> extends Record<(typeof PAGE_KEYS)[K], ReadonlyArray<infer I>> ? I : never;

/** Every typed method and the operation it calls, for tests and tooling. */
export const OPERATIONS = {
  whoami: 'GET /v2/workspace/whoami',
  workspaceStatus: 'GET /v2/workspace/status',
  listAccounts: 'GET /v2/accounts',
  getAccount: 'GET /v2/accounts/{id}',
  accountOutlook: 'GET /v2/accounts/{id}/outlook',
  pipelineOutlook: 'GET /v2/accounts/outlook',
  listPeople: 'GET /v2/people',
  getPerson: 'GET /v2/people/{id}',
  listDeals: 'GET /v2/deals',
  getDeal: 'GET /v2/deals/{id}',
  context: 'POST /v2/context',
  query: 'POST /v2/query',
  attention: 'GET /v2/attention',
  inbox: 'GET /v2/inbox',
  getInboxItem: 'GET /v2/inbox/{id}',
  tasks: 'GET /v2/action-items',
  listConversations: 'GET /v2/conversations',
  searchConversations: 'GET /v2/conversations/search',
  conversationSource: 'GET /v2/conversations/source',
  pulse: 'GET /v2/pulse',
  brain: 'GET /v2/gtm-brain',
  brainSearch: 'GET /v2/gtm-brain/search',
  brainFile: 'GET /v2/gtm-brain/file',
  metricDefinitions: 'GET /v2/metrics/definitions',
  record: 'POST /v2/observations',
  sql: 'POST /v2/sql',
} as const satisfies Record<Op, string>;
