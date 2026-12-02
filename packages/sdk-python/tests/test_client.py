"""Unit tests for root_sdk with a fake transport: no network, no server.

Run from packages/sdk-python:  python3 -m pytest   (or: PYTHONPATH=src python3 -m unittest discover tests)
"""
import inspect
import json
import os
import re
import sys
import unittest
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from root_sdk import DEFAULT_BASE_URL, OPERATIONS, Root, RootError, is_ambiguous  # noqa: E402

SPEC = Path(__file__).resolve().parents[3] / "apps" / "api" / "openapi" / "v2.yaml"


class FakeTransport:
    def __init__(self, status=200, body=None, raw=None):
        self.status, self.body, self.raw = status, body if body is not None else {"ok": True}, raw
        self.calls = []

    def __call__(self, method, url, headers, body, timeout):
        u = urllib.parse.urlsplit(url)
        self.calls.append({
            "method": method, "url": url, "path": u.path, "query": dict(urllib.parse.parse_qsl(u.query)),
            "headers": headers, "body": json.loads(body) if body else None, "timeout": timeout,
        })
        return self.status, self.raw if self.raw is not None else json.dumps(self.body).encode()


def client(t, **kw):
    return Root(api_key="pk_test_123", base_url="https://ns.example/", transport=t, **kw)


class ClientTest(unittest.TestCase):
    def test_get_headers_and_query(self):
        t = FakeTransport(body={"accounts": [], "limit": 50, "offset": 0, "has_more": False})
        out = client(t).list_accounts(last_activity_before="30d", icp_fit=True, limit=10, include_all=True)
        self.assertEqual(out["has_more"], False)
        c = t.calls[0]
        self.assertEqual(c["method"], "GET")
        self.assertTrue(c["url"].startswith("https://ns.example/v2/accounts?"))
        self.assertEqual(c["query"], {"last_activity_before": "30d", "icp_fit": "true", "limit": "10", "include": "all"})
        self.assertEqual(c["headers"]["Authorization"], "Bearer pk_test_123")
        self.assertEqual(c["headers"]["X-Root-Client"], "sdk")
        self.assertEqual(c["headers"]["X-Root-Contract"], "2")
        self.assertNotIn("Content-Type", c["headers"])
        self.assertIsNone(c["body"])

    def test_path_ids_are_encoded(self):
        t = FakeTransport()
        ns = client(t)
        ns.get_account("jo@harborline.example", compress=True)
        ns.get_deal("implied:0000-1")
        self.assertEqual(t.calls[0]["url"].split("?")[0], "https://ns.example/v2/accounts/jo%40harborline.example")
        self.assertEqual(t.calls[0]["query"], {"compress": "1"})
        self.assertEqual(t.calls[1]["url"], "https://ns.example/v2/deals/implied%3A0000-1")

    def test_post_bodies(self):
        t = FakeTransport(body={"entity_id": "e1", "recorded": 1})
        ns = client(t)
        ns.context("harborline.example", intent="meeting_prep")
        r = ns.record("jo@harborline.example", [{"kind": "event", "property": "interaction.call", "value": {"summary": "Intro"}}])
        ns.query(scope={"kind": "event", "since_days": 7, "from": "2026-11-01"}, return_="entities")
        self.assertEqual(r["recorded"], 1)
        self.assertEqual(t.calls[0]["body"], {"focus": "harborline.example", "intent": "meeting_prep"})
        self.assertEqual(t.calls[0]["headers"]["Content-Type"], "application/json")
        self.assertEqual(t.calls[1]["path"], "/v2/observations")
        self.assertEqual(t.calls[1]["body"]["observations"][0]["property"], "interaction.call")
        self.assertEqual(t.calls[2]["body"], {"scope": {"kind": "event", "since_days": 7, "from": "2026-11-01"}, "return": "entities"})

    def test_lists_join_with_commas(self):
        t = FakeTransport(body={"conversations": []})
        client(t).list_conversations(tags=["pricing", "objection"], since="2026-11-01")
        self.assertEqual(t.calls[0]["query"], {"tags": "pricing,objection", "since": "2026-11-01"})

    def test_errors(self):
        t = FakeTransport(status=404, body={"error": "entity_not_found"})
        with self.assertRaises(RootError) as ctx:
            client(t).get_account("nobody.example")
        self.assertEqual(ctx.exception.status, 404)
        self.assertEqual(ctx.exception.code, "entity_not_found")
        t = FakeTransport(status=400, body={"error": "unknown_query_param", "detail": "unsupported query param(s): colour"})
        with self.assertRaises(RootError) as ctx:
            client(t).list_people()
        self.assertEqual(ctx.exception.detail, "unsupported query param(s): colour")
        self.assertIn("unknown_query_param", str(ctx.exception))
        t = FakeTransport(status=502, raw=b"<html>upstream</html>")
        with self.assertRaises(RootError) as ctx:
            client(t).whoami()
        self.assertIsNone(ctx.exception.code)
        self.assertEqual(ctx.exception.body, "<html>upstream</html>")

    def test_ambiguous(self):
        t = FakeTransport(body={"status": "ambiguous", "candidates": [{"entity_id": "a"}]})
        self.assertTrue(is_ambiguous(client(t).get_account("Jo")))
        self.assertFalse(is_ambiguous({"entity_id": "x", "claims": {}}))

    def test_key_and_url_from_env(self):
        saved = {k: os.environ.pop(k, None) for k in ("ROOT_API_KEY", "ROOT_API_URL")}
        try:
            with self.assertRaises(ValueError):
                Root(transport=FakeTransport())
            os.environ["ROOT_API_KEY"] = "pk_env"
            self.assertEqual(Root(transport=FakeTransport()).base_url, DEFAULT_BASE_URL)
            os.environ["ROOT_API_URL"] = "http://localhost:3000/"
            self.assertEqual(Root(transport=FakeTransport()).base_url, "http://localhost:3000")
        finally:
            for k, v in saved.items():
                os.environ.pop(k, None)
                if v is not None:
                    os.environ[k] = v

    def test_every_spec_operation_has_a_method_calling_its_route(self):
        spec, path, method = {}, None, None
        for line in SPEC.read_text().splitlines():
            m = re.match(r"^ {2}(/v2/\S+):\s*$", line)
            if m:
                path, method = m.group(1), None
                continue
            if re.match(r"^\S", line):
                path = None
                continue
            m = re.match(r"^ {4}(get|post|put|patch|delete):\s*$", line)
            if path and m:
                method = m.group(1)
                continue
            m = re.match(r"^ {6}operationId:\s*(\w+)", line)
            if path and method and m:
                spec[m.group(1)] = f"{method.upper()} {path}"
        self.assertGreaterEqual(len(spec), 20)
        self.assertEqual({op: route for op, (_, route) in OPERATIONS.items()}, spec)

        t = FakeTransport()
        ns = client(t)
        for op, (name, route) in OPERATIONS.items():
            verb, path = route.split(" ")
            fn = getattr(ns, name)
            params = [p for p in inspect.signature(fn).parameters.values() if p.default is inspect.Parameter.empty and p.kind is p.POSITIONAL_OR_KEYWORD]
            args = {"observations": [[]]}.get(params[1].name, ["sample-id"]) if len(params) > 1 else []
            fn(*(["sample-id"] * len(params[:1]) + list(args)))
            c = t.calls[-1]
            self.assertEqual(c["method"], verb, op)
            self.assertEqual(c["path"], path.replace("{id}", "sample-id"), op)


if __name__ == "__main__":
    unittest.main()
