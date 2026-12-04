"""Shapes of the Root /v2 API, as TypedDicts.

Hand-written from apps/api/openapi/v2.yaml. Every response type is ``total=False`` and the API
may add fields: read with ``.get`` when a field is not one the route always returns.
"""
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict, Union

Stage = Literal[
    "identified", "connected", "interested", "meeting_booked", "discovery", "demo",
    "negotiation", "closed_won", "closed_lost", "disqualified", "churned",
]
ContextIntent = Literal["draft_email", "follow_up", "meeting_prep", "call_prep", "account_review"]
Freshness = Literal["fresh", "aging", "suspect", "expired"]
JSON = Dict[str, Any]


# ── responses ────────────────────────────────────────────────────────────────────────────────

class Owner(TypedDict, total=False):
    name: Optional[str]
    email: Optional[str]


class AccountRef(TypedDict, total=False):
    entity_id: str
    name: Optional[str]
    domain: Optional[str]


class Ambiguous(TypedDict):
    status: Literal["ambiguous"]
    candidates: List[JSON]


class Whoami(TypedDict, total=False):
    workspace: JSON
    you: JSON
    setup: JSON
    usage: Optional[JSON]


class WorkspaceStatus(TypedDict, total=False):
    workspace: JSON
    plan: JSON
    self_hosted: bool
    env_integrations: Optional[JSON]
    setup: JSON
    next_steps: List[JSON]


class Account(TypedDict, total=False):
    entity_id: str
    name: Optional[str]
    domain: Optional[str]
    industry: Optional[str]
    country: Optional[str]
    icp_score: Optional[float]
    icp_tier: Optional[str]
    icp_fit: Optional[bool]
    health: Any
    stage: Optional[str]
    people_count: int
    open_deals: int
    pipeline_value: Optional[float]
    won_value: Optional[float]
    owner: Optional[Owner]
    last_activity_at: Optional[str]
    last_inbound_at: Optional[str]
    win_probability: Optional[float]


class AccountList(TypedDict):
    accounts: List[Account]
    limit: int
    offset: int
    has_more: bool


class Claim(TypedDict, total=False):
    entity_id: str
    property: str
    value: Any
    confidence: float
    epistemic_class: Literal["observed", "inferred", "predicted", "asserted"]
    freshness: Freshness
    decays_at: Optional[str]
    observation_count: int
    last_observed_at: Optional[str]


class Fact(TypedDict, total=False):
    category: str
    content: str
    date: Optional[str]
    occurred: str
    freshness: Freshness
    source_ref: str
    status: str
    tool: str


class AccountRecord(TypedDict, total=False):
    entity_id: str
    name: Optional[str]
    type: str
    claims: Dict[str, Claim]
    facts: List[Fact]
    current_position: List[Fact]
    documents: List[JSON]
    recent_observations: List[JSON]
    key_activity: List[JSON]
    activity_summary: Any
    stakeholders: List[Any]
    committee: Any
    icp: JSON
    people: List[JSON]
    people_count: int
    deals: List[JSON]
    feature_requests: List[Any]


class Person(TypedDict, total=False):
    id: str
    first_name: Optional[str]
    last_name: Optional[str]
    email: Optional[str]
    linkedin_url: Optional[str]
    job_title: Optional[str]
    company: Optional[str]
    company_id: Optional[str]
    pipeline_stage: Optional[str]
    icp_score: Optional[float]
    last_activity_at: Optional[str]


class PersonList(TypedDict):
    people: List[Person]
    limit: int
    offset: int
    has_more: bool


class PersonDetail(TypedDict, total=False):
    entity_id: str
    name: Optional[str]
    first_name: Optional[str]
    last_name: Optional[str]
    email: Optional[str]
    linkedin_url: Optional[str]
    title: Optional[str]
    seniority: Optional[str]
    account: Optional[AccountRef]
    stage: Optional[str]
    icp: Optional[JSON]
    last_activity_at: Optional[str]
    recent_activity: List[JSON]
    stakeholder_of: List[JSON]


class PersonResponse(TypedDict):
    person: PersonDetail


class Deal(TypedDict, total=False):
    id: str
    name: Optional[str]
    account: Optional[AccountRef]
    stage: Optional[str]
    canonical_stage: Optional[str]
    status: str
    amount: Optional[float]
    currency: Optional[str]
    close_date: Optional[str]
    forecast_category: Optional[str]
    next_step: Optional[str]
    next_step_at: Optional[str]
    owner: Optional[Owner]
    pipeline: Optional[JSON]
    health: Any
    win_probability: Optional[float]
    close_within_30d: Any
    win_rank: Optional[int]
    win_rank_of: Optional[int]
    odds_basis: Any
    last_activity_at: Optional[str]
    implied: bool


class DealList(TypedDict):
    deals: List[Deal]
    limit: int
    offset: int
    has_more: bool


class DealResponse(TypedDict):
    deal: JSON


class Context(TypedDict, total=False):
    deal: JSON
    meetings: JSON
    entity: JSON
    intent: ContextIntent
    summary: str
    claims: List[JSON]
    workspace: List[JSON]
    timeline: List[JSON]
    stakeholders: List[Any]
    committee: Any
    predictions: List[JSON]
    documents: List[JSON]
    facts: List[Fact]
    current_position: List[Fact]
    icp: JSON
    layered: JSON
    scorecard: JSON
    intelligence: Any


class AttentionItem(TypedDict, total=False):
    kind: str
    entity_id: str
    entity_name: Optional[str]
    what: str
    suggested_action: str
    age_days: float
    when: str
    source: Optional[str]


class Attention(TypedDict, total=False):
    items: List[AttentionItem]
    meta: Dict[str, int]


class InboxList(TypedDict):
    items: List[JSON]
    count: int


class Task(TypedDict, total=False):
    id: str
    task_id: str
    entity_id: str
    title: str
    owner_kind: str
    owner_name: Optional[str]
    status: Literal["open", "done"]
    due_at: Optional[str]
    due_phrase: Optional[str]
    source_type: Optional[str]
    source_id: Optional[str]
    recorded_at: str
    account: Optional[str]
    account_email: Optional[str]
    company: Optional[str]


class TaskList(TypedDict, total=False):
    items: List[Task]
    count: int
    truncated: bool


class Brain(TypedDict, total=False):
    root: str
    brain_md: Optional[str]
    personal: Optional[str]
    personal_md: Optional[str]
    files: List[JSON]
    folders: List[Any]
    text: Optional[str]


class Rejected(TypedDict, total=False):
    property: Optional[str]
    external_id: Optional[str]
    reason: str


class RecordResult(TypedDict, total=False):
    entity_id: str
    recorded: int
    claims_recomputed: Any
    icp_scored: Any
    rejected: List[Rejected]


# ── requests ─────────────────────────────────────────────────────────────────────────────────

class _ObservationRequired(TypedDict):
    kind: Literal["event", "state"]
    property: str


class Observation(_ObservationRequired, total=False):
    value: Any
    source: str
    method: str
    observed_at: str
    external_id: str
    source_ref: str
    content_hash: str
    decision_id: str
    raw: Any


# `from` is a Python keyword, so this one is declared the functional way.
QueryScope = TypedDict("QueryScope", {
    "kind": Literal["event", "state"],
    "property": str,
    "source": str,
    "entity_id": str,
    "since_days": int,
    "from": str,
    "to": str,
    "order": Literal["asc", "desc"],
    "limit": int,
    "facts": bool,
    "reporting": Literal["company", "role"],
    "role": str,
    "foundation": Literal["icp"],
    "attention": Literal["mine"],
}, total=False)

QueryResult = JSON
Open = JSON
AccountAnswer = Union[AccountRecord, Ambiguous]
ContextAnswer = Union[Context, Ambiguous]


class SqlResult(TypedDict):
    """POST /v2/sql: ``rows`` are lists of values in ``columns`` order."""
    columns: List[str]
    rows: List[List[Any]]
    row_count: int
    truncated: bool
    ms: int


#: The ``code`` of a RootError from POST /v2/sql when it refuses or fails a query.
SqlErrorCode = Literal[
    "sql_rejected", "invalid_limit", "sql_error", "sql_timeout", "sql_too_large", "sql_unavailable",
    "access_unavailable",
]
