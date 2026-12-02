"""The Root client: one method per documented /v2 operation (apps/api/openapi/v2.yaml).

Standard library only. The HTTP call goes through a *transport*, a plain function, so tests (and
callers with their own HTTP stack) can swap it out.

Reliability (GET-1651), the same rules as the TypeScript client:

* Every failure is a :class:`RootError`: an API answer (``status``, ``code``, ``detail``), and
  also a timeout (status 0, code ``timeout``), a network failure (status 0, ``network_error``), a
  redirect on a write (``redirect``) and a 2xx answer that is not JSON (``invalid_response``).
* Retries (``max_retries``, default 2) with exponential backoff and jitter, honouring Retry-After:
  429 always (the API refused it before running it); 408, 502, 503, 504, timeouts and network
  failures only when the call is safe to repeat: GET, the read-only POSTs (context, query, sql),
  and record when every observation carries an ``external_id`` (the API drops repeats).
* ``timeout`` bounds the whole call, body included, per attempt.
* A write is never sent on across a redirect, and the key is never sent to another host.
"""
from __future__ import annotations

import datetime as _dt
import email.utils
import http.client
import json
import os
import random
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import (
    Any, Callable, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple, Union, cast,
)

from .types import (
    AccountAnswer, AccountList, Attention, Brain, ContextAnswer, ContextIntent, DealList,
    DealResponse, InboxList, Observation, Open, PersonList, PersonResponse, QueryResult,
    QueryScope, RecordResult, SqlResult, Stage, TaskList, Whoami, WorkspaceStatus,
)

__all__ = ["Root", "RootError", "Transport", "Response", "is_ambiguous", "DEFAULT_BASE_URL", "OPERATIONS"]

SDK_VERSION = "0.1.0"
DEFAULT_BASE_URL = "https://api.useroothq.com"

#: What a transport answers: (status, body bytes) or (status, body bytes, headers). Header names
#: are matched case-insensitively.
Response = Union[Tuple[int, bytes], Tuple[int, bytes, Mapping[str, str]]]
#: transport(method, url, headers, body, timeout) -> Response. It must not raise on a 4xx/5xx; it may
#: raise RootError (or OSError, which becomes a ``network_error``) when no answer came.
Transport = Callable[[str, str, Dict[str, str], Optional[bytes], float], Response]

Scalar = Union[str, int, float, bool, _dt.date]
QueryValue = Union[Scalar, Sequence[Optional[Scalar]], None]

_RETRY_ALWAYS = {429}
_RETRY_IF_IDEMPOTENT = {408, 502, 503, 504}
_READ_ONLY_POSTS = {"/v2/context", "/v2/query", "/v2/sql"}


class RootError(Exception):
    """Every failure. ``status`` is the HTTP status, or 0 when no answer came.

    ``code`` is the API's stable error code (``entity_not_found``, ``unknown_query_param``,
    ``rate_limited``, ``sql_rejected``, ...) or the SDK's own (``timeout``, ``network_error``,
    ``redirect``, ``invalid_response``). ``retry_after`` is the seconds the API asked us to wait.
    """

    def __init__(self, status: int, body: Any = None, *, code: Optional[str] = None, detail: Optional[str] = None,
                 retry_after: Optional[float] = None, reason: str = ""):
        self.status = status
        self.body = body
        b = body if isinstance(body, dict) else {}
        if code is None and isinstance(b.get("error"), str):
            code = b["error"]
        self.code: Optional[str] = code
        if detail is None:
            d = b.get("detail") if isinstance(b.get("detail"), str) else b.get("message")
            detail = d if isinstance(d, str) else None
        self.detail: Optional[str] = detail
        self.retry_after: Optional[float] = retry_after
        what = f"Root API error {status}" if status else "Root request failed"
        msg = f"{what}: {self.code or reason or 'request failed'}"
        super().__init__(f"{msg}: {self.detail}" if self.detail else msg)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only for a read, and never carry the key to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        if req.get_method() not in ("GET", "HEAD"):
            return None   # urllib then hands back the 3xx, which the client turns into a `redirect` error
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and urllib.parse.urlsplit(newurl).hostname != urllib.parse.urlsplit(req.full_url).hostname:
            for k in list(new.headers):
                if k.lower() in ("authorization", "x-api-key"):
                    del new.headers[k]
        return new


_opener = urllib.request.build_opener(_NoRedirect)


def urllib_transport(method: str, url: str, headers: Dict[str, str], body: Optional[bytes], timeout: float) -> Response:
    """The default transport: urllib from the standard library. ``timeout`` bounds the whole call."""
    deadline = time.monotonic() + timeout if timeout and timeout > 0 else None

    def left() -> Optional[float]:
        if deadline is None:
            return None
        rest = deadline - time.monotonic()
        if rest <= 0:
            raise socket.timeout("timed out")
        return rest

    def read_all(res: Any) -> bytes:
        chunks = []
        while True:
            t = left()
            if t is not None and getattr(res, "fp", None) is not None:
                try:
                    res.fp.raw._sock.settimeout(t)  # type: ignore[union-attr]
                except AttributeError:
                    pass
            # read1: one recv at a time, so a server that drips bytes still meets the deadline.
            chunk = res.read1(65536) if hasattr(res, "read1") else res.read(65536)
            if not chunk:
                return b"".join(chunks)
            chunks.append(chunk)

    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with _opener.open(req, timeout=left()) as res:  # noqa: S310 (the URL is the caller's base URL)
            return res.status, read_all(res), dict(res.headers.items())
    except urllib.error.HTTPError as err:
        try:
            data = read_all(err)
        except (OSError, http.client.HTTPException):
            data = b""
        return err.code, data, dict(err.headers.items()) if err.headers else {}


def is_ambiguous(answer: Any) -> bool:
    """True when a name matched several records: the answer is ``{"status": "ambiguous", "candidates": [...]}``."""
    return isinstance(answer, dict) and answer.get("status") == "ambiguous"


def _scalar(v: Any) -> str:
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (_dt.date, _dt.datetime)):
        return v.isoformat()
    return str(v)


def _clean(params: Mapping[str, QueryValue]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for k, v in params.items():
        if v is None:
            continue
        if isinstance(v, (list, tuple, set, frozenset)):
            items = [_scalar(x) for x in v if x is not None]
            if items:
                out[k] = ",".join(items)
        else:
            out[k] = _scalar(v)
    return out


def _enc(s: str) -> str:
    if not isinstance(s, str) or not s:
        raise ValueError("Root: an id is required.")
    return urllib.parse.quote(s, safe="")


def _check_base_url(raw: str) -> str:
    u = urllib.parse.urlsplit(raw.strip())
    if u.scheme not in ("http", "https") or not u.netloc:
        raise ValueError(f"Root: base_url {raw!r} is not an http(s) URL. Include the scheme, e.g. https://api.useroothq.com")
    if u.query or u.fragment:
        raise ValueError("Root: base_url must not carry a query string or fragment.")
    return urllib.parse.urlunsplit((u.scheme, u.netloc, u.path, "", "")).rstrip("/")


def _retry_after(headers: Mapping[str, str]) -> Optional[float]:
    v = next((val for k, val in headers.items() if k.lower() == "retry-after"), None)
    if not v:
        return None
    try:
        return max(0.0, float(v))
    except ValueError:
        pass
    try:
        when = email.utils.parsedate_to_datetime(v)
    except (TypeError, ValueError):
        return None
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=_dt.timezone.utc)
    return max(0.0, (when - _dt.datetime.now(_dt.timezone.utc)).total_seconds())


class Root:
    """A client for one Root API key.

    >>> ns = Root(api_key="pk_...")                 # or set ROOT_API_KEY
    >>> ns.list_accounts(last_activity_before="30d")     # the accounts gone quiet
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        *,
        timeout: float = 60.0,
        transport: Optional[Transport] = None,
        headers: Optional[Mapping[str, str]] = None,
        max_retries: int = 2,
        max_retry_delay: float = 60.0,
    ):
        key = (api_key or os.environ.get("ROOT_API_KEY") or "").strip()
        if not key:
            raise ValueError("Root: no API key. Pass api_key= or set ROOT_API_KEY.")
        self._api_key = key
        self.base_url = _check_base_url(base_url or os.environ.get("ROOT_API_URL") or DEFAULT_BASE_URL)
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.max_retry_delay = max_retry_delay
        self._transport: Transport = transport or urllib_transport
        self._headers = dict(headers or {})
        self._sleep: Callable[[float], None] = time.sleep

    # ── the one HTTP path ──────────────────────────────────────────────────────────────────
    def request(
        self, method: str, path: str, *, query: Optional[Mapping[str, QueryValue]] = None, body: Any = None,
        timeout: Optional[float] = None, max_retries: Optional[int] = None, idempotent: Optional[bool] = None,
    ) -> Any:
        """Any /v2 route, for what the typed methods do not cover yet. Returns the parsed JSON (None when empty)."""
        method = method.upper()
        route = path if path.startswith("/") else "/" + path
        url = self.base_url + route
        q = _clean(query or {})
        if q:
            url += "?" + urllib.parse.urlencode(q)
        headers = {
            "Accept": "application/json",
            "User-Agent": f"root-sdk-python/{SDK_VERSION}",
            **self._headers,
            "Authorization": f"Bearer {self._api_key}",
            # `sdk` is the source the API's op log files these calls under; contract 2 is the current list shape.
            "X-Root-Client": "sdk",
            "X-Root-Contract": "2",
            "X-Root-Agent": f"root-sdk-python/{SDK_VERSION}",
        }
        data: Optional[bytes] = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        if idempotent is None:
            idempotent = method in ("GET", "HEAD", "PUT", "DELETE") or route.split("?")[0] in _READ_ONLY_POSTS
        retries = self.max_retries if max_retries is None else max(0, max_retries)
        attempt = 0
        while True:
            try:
                return self._once(method, url, headers, data, self.timeout if timeout is None else timeout)
            except RootError as err:
                retryable = err.status in _RETRY_ALWAYS or (idempotent and (
                    err.status in _RETRY_IF_IDEMPOTENT or err.code in ("timeout", "network_error")))
                if not retryable or attempt >= retries:
                    raise
                backoff = min(8.0, 0.5 * 2 ** attempt) * (0.5 + random.random() / 2)
                wait = err.retry_after if err.retry_after is not None else backoff
                if wait > self.max_retry_delay:
                    raise
                self._sleep(wait)
                attempt += 1

    def _once(self, method: str, url: str, headers: Dict[str, str], data: Optional[bytes], timeout: float) -> Any:
        try:
            answer = self._transport(method, url, dict(headers), data, timeout)
        except RootError:
            raise
        except (socket.timeout, TimeoutError) as e:
            raise RootError(0, code="timeout", detail=f"no complete answer within {timeout} s") from e
        except urllib.error.URLError as e:
            if isinstance(e.reason, (socket.timeout, TimeoutError)):
                raise RootError(0, code="timeout", detail=f"no complete answer within {timeout} s") from e
            raise RootError(0, code="network_error", detail=str(e.reason)) from e
        except (OSError, http.client.HTTPException) as e:
            raise RootError(0, code="network_error", detail=str(e) or type(e).__name__) from e
        status, raw = answer[0], answer[1]
        resp_headers: Mapping[str, str] = answer[2] if len(answer) > 2 else {}  # type: ignore[misc]
        if 300 <= status < 400:
            to = next((v for k, v in resp_headers.items() if k.lower() == "location"), None)
            raise RootError(status, None, code="redirect", detail=(
                f"the API answered {method} with a redirect{f' to {to}' if to else ''}; a write is not re-sent "
                "across a redirect. Set base_url to the final address (https?)."))
        parsed: Any = None
        is_json = True
        if raw:
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                parsed = raw.decode("utf-8", errors="replace")
                is_json = False
        if status < 200 or status >= 300:
            raise RootError(status, parsed, retry_after=_retry_after(resp_headers))
        if not is_json:
            ctype = next((v for k, v in resp_headers.items() if k.lower() == "content-type"), "no content type")
            raise RootError(status, parsed, code="invalid_response", detail=(
                f"expected JSON, got {ctype}: {str(parsed)[:120]}. Is base_url the API (not the web app)?"))
        return parsed

    def paginate(self, method: str, **params: Any) -> Iterator[Dict[str, Any]]:
        """Every item of a list, page by page: ``for a in ns.paginate("list_accounts", include_all=True)``.

        ``method`` is list_accounts, list_people, list_deals or list_conversations. Advances by what each
        page held (the API may cap ``limit``) and stops at ``has_more`` false or an empty page.
        """
        key = _PAGE_KEYS.get(method)
        if key is None:
            raise ValueError(f"Root: paginate takes one of {', '.join(_PAGE_KEYS)}, not {method!r}")
        fn = getattr(self, method)
        offset = int(params.pop("offset", None) or 0)
        while True:
            page = fn(**params, offset=offset) or {}
            items = page.get(key) or []
            for item in items:
                yield item
            if not page.get("has_more") or not items:
                return
            offset += len(items)

    def _get(self, route: str, /, **query: QueryValue) -> Any:
        # route is positional-only: `path` is also a query parameter (brain_file).
        return self.request("GET", route, query=query)

    # ── Identity ───────────────────────────────────────────────────────────────────────────
    def whoami(self) -> Whoami:
        """Who this key acts as: workspace, person, scope, GTM roles, setup and usage left."""
        return cast(Whoami, self._get("/v2/workspace/whoami"))

    def workspace_status(self) -> WorkspaceStatus:
        """What is set up, and the next steps."""
        return cast(WorkspaceStatus, self._get("/v2/workspace/status"))

    # ── Accounts and people ────────────────────────────────────────────────────────────────
    def list_accounts(
        self, *, search: Optional[str] = None, stage: Optional[Stage] = None, icp_fit: Optional[bool] = None,
        min_icp_score: Optional[float] = None, owner: Optional[str] = None, country: Optional[str] = None,
        has_open_deal: Optional[bool] = None, last_activity_before: Optional[str] = None,
        last_activity_after: Optional[str] = None, include_all: bool = False, sort: Optional[str] = None,
        limit: Optional[int] = None, offset: Optional[int] = None,
    ) -> AccountList:
        """List accounts. ``last_activity_before="30d"`` finds the quiet ones; ``include_all`` drops the list window."""
        return cast(AccountList, self._get(
            "/v2/accounts", search=search, stage=stage, icp_fit=icp_fit, min_icp_score=min_icp_score, owner=owner,
            country=country, has_open_deal=has_open_deal, last_activity_before=last_activity_before,
            last_activity_after=last_activity_after, include="all" if include_all else None, sort=sort, limit=limit,
            offset=offset,
        ))

    def get_account(self, id: str, *, intent: Optional[ContextIntent] = None, compress: bool = False) -> AccountAnswer:
        """One full account record. ``id``: entity UUID, email, domain, LinkedIn URL or name (check is_ambiguous)."""
        return cast(AccountAnswer, self._get(f"/v2/accounts/{_enc(id)}", intent=intent, compress="1" if compress else None))

    def account_outlook(self, id: str, *, within_days: Optional[int] = None) -> Open:
        """One account's deal health and chance to close."""
        return cast(Open, self._get(f"/v2/accounts/{_enc(id)}/outlook", within_days=within_days))

    def pipeline_outlook(self, *, within_days: Optional[int] = None, limit: Optional[int] = None) -> Open:
        """Open deals ranked by how likely they are to close within N days."""
        return cast(Open, self._get("/v2/accounts/outlook", within_days=within_days, limit=limit))

    def list_people(
        self, *, search: Optional[str] = None, pipeline_stage: Optional[Stage] = None, source: Optional[str] = None,
        status: Optional[str] = None, has_email: Optional[bool] = None, has_linkedin: Optional[bool] = None,
        email: Optional[str] = None, linkedin_url: Optional[str] = None, icp_fit: Optional[bool] = None,
        min_icp_score: Optional[float] = None, last_activity_before: Optional[str] = None,
        last_activity_after: Optional[str] = None, account: Optional[str] = None, include_all: bool = False,
        sort: Optional[str] = None, limit: Optional[int] = None, offset: Optional[int] = None, page: Optional[int] = None,
    ) -> PersonList:
        """List people."""
        return cast(PersonList, self._get(
            "/v2/people", search=search, pipeline_stage=pipeline_stage, source=source, status=status,
            has_email=has_email, has_linkedin=has_linkedin, email=email, linkedin_url=linkedin_url, icp_fit=icp_fit,
            min_icp_score=min_icp_score, last_activity_before=last_activity_before,
            last_activity_after=last_activity_after, account=account, include="all" if include_all else None,
            sort=sort, limit=limit, offset=offset, page=page,
        ))

    def get_person(self, id: str) -> PersonResponse:
        """One person, by entity UUID, email or LinkedIn URL."""
        return cast(PersonResponse, self._get(f"/v2/people/{_enc(id)}"))

    # ── Deals ──────────────────────────────────────────────────────────────────────────────
    def list_deals(
        self, *, account: Optional[str] = None, pipeline: Optional[str] = None, status: Optional[str] = None,
        stage: Optional[Stage] = None, owner: Optional[str] = None, closing_within_days: Optional[int] = None,
        min_amount: Optional[float] = None, implied: Optional[bool] = None, sort: Optional[str] = None,
        limit: Optional[int] = None, offset: Optional[int] = None,
    ) -> DealList:
        """List deals (read-only: deals are created and moved in the CRM)."""
        return cast(DealList, self._get(
            "/v2/deals", account=account, pipeline=pipeline, status=status, stage=stage, owner=owner,
            closing_within_days=closing_within_days, min_amount=min_amount, implied=implied, sort=sort,
            limit=limit, offset=offset,
        ))

    def get_deal(self, id: str) -> DealResponse:
        """One deal in full, by deal UUID or ``implied:<account id>``."""
        return cast(DealResponse, self._get(f"/v2/deals/{_enc(id)}"))

    # ── Context ────────────────────────────────────────────────────────────────────────────
    def context(self, focus: str, *, intent: Optional[ContextIntent] = None, budget_tokens: Optional[int] = None) -> ContextAnswer:
        """Engineered context for one focus and one task. Call it before a meeting or a draft."""
        body: Dict[str, Any] = {"focus": focus}
        if intent is not None:
            body["intent"] = intent
        if budget_tokens is not None:
            body["budget_tokens"] = budget_tokens
        return cast(ContextAnswer, self.request("POST", "/v2/context", body=body))

    def query(
        self, *, scope: Optional[QueryScope] = None, without: Optional[QueryScope] = None,
        return_: Optional[str] = None, question: Optional[str] = None, budget_tokens: Optional[int] = None,
    ) -> QueryResult:
        """Activity and facts across many entities. ``return_`` is the API's ``return`` (observations | entities)."""
        body: Dict[str, Any] = {"scope": dict(scope or {})}
        for k, v in (("without", without), ("return", return_), ("question", question), ("budget_tokens", budget_tokens)):
            if v is not None:
                body[k] = v
        return cast(QueryResult, self.request("POST", "/v2/query", body=body))

    def sql(self, query: str, *, limit: Optional[int] = None, timeout: Optional[float] = None) -> SqlResult:
        """One read-only SQL query over the warehouse views (accounts, people, deals, activities,
        deal_stage_history, sync_runs). ``rows`` are lists in ``columns`` order. A refused query raises
        RootError with ``code`` ``sql_rejected`` and the reason in ``detail``."""
        body: Dict[str, Any] = {"query": query}
        if limit is not None:
            body["limit"] = limit
        return cast(SqlResult, self.request("POST", "/v2/sql", body=body, timeout=timeout))

    # ── Attention ──────────────────────────────────────────────────────────────────────────
    def attention(self, *, limit: Optional[int] = None) -> Attention:
        """What needs attention now: accounts gone quiet, facts decayed, meetings, commitments."""
        return cast(Attention, self._get("/v2/attention", limit=limit))

    def inbox(self, *, kind: Optional[str] = None, limit: Optional[int] = None) -> InboxList:
        """The Inbox: who to go back to, and why. ``kind``: reply | followup | signal | stalled."""
        return cast(InboxList, self._get("/v2/inbox", kind=kind, limit=limit))

    def get_inbox_item(self, id: str) -> Open:
        """One Inbox row, any status."""
        return cast(Open, self._get(f"/v2/inbox/{_enc(id)}"))

    def tasks(
        self, *, owner: Optional[str] = None, status: Optional[str] = None, focus: Optional[str] = None,
        due: Optional[str] = None, limit: Optional[int] = None,
    ) -> TaskList:
        """Tasks from calls and emails. owner: me | prospect | all. status: open | done | all. due: today | week | all."""
        return cast(TaskList, self._get("/v2/action-items", owner=owner, status=status, focus=focus, due=due, limit=limit))

    # ── Conversations ──────────────────────────────────────────────────────────────────────
    def list_conversations(
        self, *, account: Optional[str] = None, person: Optional[str] = None, tags: Optional[Sequence[str]] = None,
        kind: Optional[str] = None, call_type: Optional[str] = None, relationship: Optional[str] = None,
        tool: Optional[str] = None, since: Optional[str] = None, until: Optional[str] = None,
        limit: Optional[int] = None, offset: Optional[int] = None,
    ) -> Open:
        """Conversation cards (calls, emails, meetings). ``account``/``person`` are entity ids."""
        return cast(Open, self._get(
            "/v2/conversations", account=account, person=person, tags=tags, kind=kind, call_type=call_type,
            relationship=relationship, tool=tool, since=since, until=until, limit=limit, offset=offset,
        ))

    def search_conversations(
        self, q: str, *, account: Optional[str] = None, person: Optional[str] = None,
        tags: Optional[Sequence[str]] = None, call_type: Optional[str] = None, relationship: Optional[str] = None,
        tool: Optional[str] = None, since: Optional[str] = None, until: Optional[str] = None,
        recency: Optional[bool] = None, limit: Optional[int] = None,
    ) -> Open:
        """Search what was said across conversations."""
        return cast(Open, self._get(
            "/v2/conversations/search", q=q, account=account, person=person, tags=tags, call_type=call_type,
            relationship=relationship, tool=tool, since=since, until=until, recency=recency, limit=limit,
        ))

    def conversation_source(self, ref: str, *, find: Optional[str] = None, offset: Optional[int] = None, limit: Optional[int] = None) -> Open:
        """The words of one source (``source://...``)."""
        return cast(Open, self._get("/v2/conversations/source", ref=ref, find=find, offset=offset, limit=limit))

    def pulse(
        self, *, q: Optional[str] = None, topic: Optional[str] = None, focus: Optional[str] = None,
        tag: Optional[str] = None, side: Optional[str] = None, limit: Optional[int] = None,
    ) -> Open:
        """Topics and points heard across calls: objections, feature asks, pricing, competitors."""
        return cast(Open, self._get("/v2/pulse", q=q, topic=topic, focus=focus, tag=tag, side=side, limit=limit))

    # ── Brain ──────────────────────────────────────────────────────────────────────────────
    def brain(self) -> Brain:
        """The GTM Brain overview."""
        return cast(Brain, self._get("/v2/gtm-brain"))

    def brain_search(self, q: str) -> Open:
        """Search the GTM Brain's files."""
        return cast(Open, self._get("/v2/gtm-brain/search", q=q))

    def brain_file(self, path: Optional[str] = None, *, id: Optional[str] = None) -> Open:
        """Read one GTM Brain file by path (``strategy/icp.md``) or id."""
        return cast(Open, self._get("/v2/gtm-brain/file", path=path, id=id))

    # ── Record ─────────────────────────────────────────────────────────────────────────────
    def record(self, focus: str, observations: List[Observation]) -> RecordResult:
        """Record what happened or what you learned. The one write; Root derives the facts.

        ``focus`` is an entity UUID, email, LinkedIn URL or domain, never a bare name.
        """
        obs = list(observations)
        # Safe to resend only when the API can tell a repeat: every observation has an external_id.
        idempotent = bool(obs) and all(isinstance(o, dict) and isinstance(o.get("external_id"), str) and o.get("external_id") for o in obs)
        return cast(RecordResult, self.request("POST", "/v2/observations", body={"focus": focus, "observations": obs}, idempotent=idempotent))


#: Every method and the operation it calls (operationId -> (method name, route)), kept in step with the spec by the tests.
OPERATIONS: Dict[str, Tuple[str, str]] = {
    "whoami": ("whoami", "GET /v2/workspace/whoami"),
    "workspaceStatus": ("workspace_status", "GET /v2/workspace/status"),
    "listAccounts": ("list_accounts", "GET /v2/accounts"),
    "getAccount": ("get_account", "GET /v2/accounts/{id}"),
    "accountOutlook": ("account_outlook", "GET /v2/accounts/{id}/outlook"),
    "pipelineOutlook": ("pipeline_outlook", "GET /v2/accounts/outlook"),
    "listPeople": ("list_people", "GET /v2/people"),
    "getPerson": ("get_person", "GET /v2/people/{id}"),
    "listDeals": ("list_deals", "GET /v2/deals"),
    "getDeal": ("get_deal", "GET /v2/deals/{id}"),
    "context": ("context", "POST /v2/context"),
    "query": ("query", "POST /v2/query"),
    "attention": ("attention", "GET /v2/attention"),
    "inbox": ("inbox", "GET /v2/inbox"),
    "getInboxItem": ("get_inbox_item", "GET /v2/inbox/{id}"),
    "tasks": ("tasks", "GET /v2/action-items"),
    "listConversations": ("list_conversations", "GET /v2/conversations"),
    "searchConversations": ("search_conversations", "GET /v2/conversations/search"),
    "conversationSource": ("conversation_source", "GET /v2/conversations/source"),
    "pulse": ("pulse", "GET /v2/pulse"),
    "brain": ("brain", "GET /v2/gtm-brain"),
    "brainSearch": ("brain_search", "GET /v2/gtm-brain/search"),
    "brainFile": ("brain_file", "GET /v2/gtm-brain/file"),
    "record": ("record", "POST /v2/observations"),
    "sql": ("sql", "POST /v2/sql"),
}

_PAGE_KEYS = {"list_accounts": "accounts", "list_people": "people", "list_deals": "deals", "list_conversations": "conversations"}
