# root-sdk

A typed client for the Root Context API (`/v2`): accounts, people, deals, engineered context,
attention, the Inbox, tasks, conversations, Pulse, the GTM Brain, and `record`. Python 3.9+,
standard library only.

```python
from root_sdk import Root

ns = Root(api_key="pk_...")  # or set ROOT_API_KEY
ctx = ns.context("rowan@lumenfreight.example", intent="call_prep")
quiet = ns.list_accounts(last_activity_before="30d", has_open_deal=True)
ns.record("rowan@lumenfreight.example", [{"kind": "event", "property": "interaction.call", "value": {"summary": "Intro call"}}])
```

Failures raise `RootError` (`status`, `code`, `detail`, `retry_after`), including timeouts and
network failures (status 0). Safe calls are retried on 429/502/503/504 with backoff and Retry-After
(`max_retries=2`); `timeout` (60 s) covers the whole call. `ns.paginate("list_accounts", ...)` walks
every page.

Tests: `python3 -m pytest` (or `PYTHONPATH=src python3 -m unittest discover tests`). Full guide and
examples: [docs/sdk.md](../../docs/sdk.md).

Apache-2.0.
