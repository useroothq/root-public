"""What breaks for a real builder (GET-1651): retries and Retry-After, timeouts, answers that are not
JSON, redirects, base URLs, query serialisation, path ids and paging. The same cases as the
TypeScript client's test/reliability.test.mjs. A fake transport where the wire does not matter;
small real HTTP servers (the default urllib transport) where it does.

Run from packages/sdk-python:  python3 -m pytest   (or: python3 -m unittest discover tests)
"""
import datetime
import email.utils
import http.server
import json
import sys
import threading
import time
import unittest
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from root_sdk import Root, RootError  # noqa: E402


class Script:
    """A transport that answers from a list (the last answer repeats). An Exception entry is raised."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, method, url, headers, body, timeout):
        u = urllib.parse.urlsplit(url)
        self.calls.append({"method": method, "url": url, "path": u.path, "query": dict(urllib.parse.parse_qsl(u.query)),
                           "headers": headers, "body": json.loads(body) if body else None})
        a = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(a, BaseException):
            raise a
        if callable(a):
            return a(url)
        status, body, headers = (list(a) + [{}])[:3]
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        return status, raw, headers


OK = (200, {"ok": True})


def rate_limited(after="0"):
    return (429, {"error": "rate_limited"}, {"Retry-After": after})


def client(t, **kw):
    ns = Root(api_key="pk_test_123", base_url="https://ns.example", transport=t, **kw)
    ns.slept = []
    ns._sleep = ns.slept.append   # no real waiting in unit tests
    return ns


class Server:
    """A real HTTP server on 127.0.0.1 whose handler is a function (handler, method)."""

    def __init__(self, fn):
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                fn(self, "GET")

            def do_POST(self):
                fn(self, "POST")

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        outer.seen = []

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class RetryTest(unittest.TestCase):
    def test_429_is_retried_on_a_read_and_a_write(self):
        t = Script(rate_limited(), rate_limited(), OK)
        ns = client(t)
        self.assertEqual(ns.whoami(), {"ok": True})
        self.assertEqual(len(t.calls), 3)
        self.assertEqual(ns.slept, [0.0, 0.0])
        w = Script(rate_limited("2"), (200, {"entity_id": "e", "recorded": 1}))
        ns = client(w)
        self.assertEqual(ns.record("jo@harborline.example", [{"kind": "event", "property": "interaction.call"}])["recorded"], 1)
        self.assertEqual(ns.slept, [2.0])

    def test_5xx_retried_on_reads_and_read_only_posts(self):
        for status in (502, 503, 504):
            t = Script((status, {"error": "x"}), OK)
            client(t).list_accounts()
            self.assertEqual(len(t.calls), 2, status)
        for call in (lambda ns: ns.context("harborline.example"), lambda ns: ns.query(), lambda ns: ns.sql("select 1")):
            t = Script((503, {"error": "access_unavailable"}, {"Retry-After": "0"}), OK)
            call(client(t))
            self.assertEqual(len(t.calls), 2)

    def test_record_resent_only_with_external_ids(self):
        t = Script((503, {"error": "x"}, {"Retry-After": "0"}), OK)
        with self.assertRaises(RootError):
            client(t).record("harborline.example", [{"kind": "event", "property": "interaction.call"}, {"kind": "state", "property": "job_title", "external_id": "x"}])
        self.assertEqual(len(t.calls), 1)
        t = Script((503, {"error": "x"}, {"Retry-After": "0"}), (200, {"entity_id": "e", "recorded": 1}))
        client(t).record("harborline.example", [{"kind": "event", "property": "interaction.call", "external_id": "call-1"}])
        self.assertEqual(len(t.calls), 2)

    def test_client_errors_and_500_never_retried(self):
        for status in (400, 401, 402, 403, 404, 500):
            t = Script((status, {"error": "x"}), OK)
            with self.assertRaises(RootError) as ctx:
                client(t).whoami()
            self.assertEqual(ctx.exception.status, status)
            self.assertEqual(len(t.calls), 1)

    def test_max_retries_zero_and_long_retry_after(self):
        t = Script(rate_limited(), OK)
        with self.assertRaises(RootError) as ctx:
            client(t, max_retries=0).whoami()
        self.assertEqual((ctx.exception.status, ctx.exception.code, ctx.exception.retry_after), (429, "rate_limited", 0.0))
        t = Script(rate_limited(), OK)
        with self.assertRaises(RootError):
            client(t).request("GET", "/v2/workspace/whoami", max_retries=0)
        t = Script(rate_limited("120"), OK)
        ns = client(t)
        with self.assertRaises(RootError) as ctx:
            ns.whoami()
        self.assertEqual(ctx.exception.retry_after, 120.0)
        self.assertEqual(ns.slept, [])

    def test_retry_after_http_date(self):
        when = email.utils.format_datetime(datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=30))
        t = Script(rate_limited(when), OK)
        ns = client(t)
        ns.whoami()
        self.assertEqual(len(ns.slept), 1)
        self.assertTrue(25 <= ns.slept[0] <= 30)

    def test_network_failure_is_a_root_error_and_retried_on_a_read(self):
        t = Script(ConnectionRefusedError("refused"), OK)
        self.assertEqual(client(t).whoami(), {"ok": True})
        t = Script(ConnectionResetError("reset"))
        with self.assertRaises(RootError) as ctx:
            client(t, max_retries=0).whoami()
        self.assertEqual((ctx.exception.status, ctx.exception.code), (0, "network_error"))
        down = Root(api_key="pk_x", base_url="http://127.0.0.1:9", max_retries=0)
        with self.assertRaises(RootError) as ctx:
            down.whoami()
        self.assertEqual(ctx.exception.code, "network_error")


class WireTest(unittest.TestCase):
    def test_a_stalled_body_times_out(self):
        def stall(h, _m):
            h.send_response(200)
            h.send_header("Content-Type", "application/json")
            h.send_header("Content-Length", "1000")
            h.end_headers()
            h.wfile.write(b'{"accounts": [')
            h.wfile.flush()
            time.sleep(3)
        s = Server(stall)
        try:
            ns = Root(api_key="pk_x", base_url=s.url, timeout=0.3, max_retries=0)
            started = time.monotonic()
            with self.assertRaises(RootError) as ctx:
                ns.list_accounts()
            self.assertEqual((ctx.exception.status, ctx.exception.code), (0, "timeout"))
            self.assertLess(time.monotonic() - started, 2)
        finally:
            s.close()

    def test_a_dripping_body_meets_the_deadline(self):
        def drip(h, _m):
            h.send_response(200)
            h.send_header("Content-Type", "application/json")
            h.send_header("Content-Length", "100")
            h.end_headers()
            for _ in range(30):
                h.wfile.write(b" ")
                h.wfile.flush()
                time.sleep(0.1)
        s = Server(drip)
        try:
            ns = Root(api_key="pk_x", base_url=s.url, timeout=0.5, max_retries=0)
            started = time.monotonic()
            with self.assertRaises(RootError) as ctx:
                ns.whoami()
            self.assertEqual(ctx.exception.code, "timeout")
            self.assertLess(time.monotonic() - started, 1.5)
        finally:
            s.close()

    def test_a_post_is_not_sent_across_a_redirect_and_the_key_never_leaves_the_host(self):
        seen = []

        def handler(h, m):
            seen.append((m, h.path, h.headers.get("Authorization")))
            if h.path.startswith("/old"):
                h.send_response(301)
                h.send_header("Location", h.path.replace("/old", "/new"))
                h.send_header("Content-Length", "0")
                h.end_headers()
                return
            if h.path.startswith("/away"):
                h.send_response(302)
                h.send_header("Location", f"http://localhost:{h.server.server_address[1]}/new/v2/workspace/whoami")
                h.send_header("Content-Length", "0")
                h.end_headers()
                return
            body = b'{"ok": true}'
            h.send_response(200)
            h.send_header("Content-Type", "application/json")
            h.send_header("Content-Length", str(len(body)))
            h.end_headers()
            h.wfile.write(body)
        s = Server(handler)
        try:
            ns = Root(api_key="pk_x", base_url=s.url + "/old", max_retries=0)
            with self.assertRaises(RootError) as ctx:
                ns.record("harborline.example", [{"kind": "event", "property": "interaction.call"}])
            self.assertEqual((ctx.exception.status, ctx.exception.code), (301, "redirect"))
            self.assertIn("/new/v2/observations", str(ctx.exception))
            self.assertEqual([x[:2] for x in seen], [("POST", "/old/v2/observations")])
            self.assertEqual(ns.whoami(), {"ok": True})
            self.assertEqual([x[:2] for x in seen[1:]], [("GET", "/old/v2/workspace/whoami"), ("GET", "/new/v2/workspace/whoami")])
            seen.clear()
            Root(api_key="pk_x", base_url=s.url + "/away", max_retries=0).whoami()
            self.assertEqual(seen[0][2], "Bearer pk_x")
            self.assertIsNone(seen[1][2], "the key is not sent to another host")
        finally:
            s.close()


class AnswerTest(unittest.TestCase):
    def test_a_2xx_that_is_not_json_is_invalid_response(self):
        t = Script((200, b"<!doctype html><html>Root</html>", {"Content-Type": "text/html"}))
        with self.assertRaises(RootError) as ctx:
            client(t).list_accounts()
        self.assertEqual(ctx.exception.code, "invalid_response")
        self.assertIn("text/html", str(ctx.exception))

    def test_empty_answers_and_error_bodies(self):
        self.assertIsNone(client(Script((204, b""))).request("DELETE", "/v2/observations/x"))
        self.assertIsNone(client(Script((200, b""))).request("GET", "/v2/x"))
        with self.assertRaises(RootError) as ctx:
            client(Script((500, b""))).whoami()
        self.assertEqual((ctx.exception.status, ctx.exception.code, ctx.exception.body), (500, None, None))
        with self.assertRaises(RootError) as ctx:
            client(Script((502, b"<html>Bad gateway</html>", {"Content-Type": "text/html"})), max_retries=0).whoami()
        self.assertEqual(ctx.exception.body, "<html>Bad gateway</html>")

    def test_a_large_answer(self):
        rows = [[f"id-{i}", f"Harborline {i} " + "x" * 100] for i in range(40000)]
        out = client(Script((200, {"columns": ["id", "name"], "rows": rows, "row_count": len(rows), "truncated": False, "ms": 9}))).sql("select id, name from accounts", limit=5000)
        self.assertEqual(len(out["rows"]), 40000)


class InputTest(unittest.TestCase):
    def test_base_urls(self):
        for base, want in [
            ("https://ns.example", "https://ns.example/v2/accounts"),
            ("https://ns.example///", "https://ns.example/v2/accounts"),
            ("https://ns.example/api", "https://ns.example/api/v2/accounts"),
            ("https://ns.example/api/", "https://ns.example/api/v2/accounts"),
            ("http://localhost:3000", "http://localhost:3000/v2/accounts"),
        ]:
            t = Script(OK)
            Root(api_key="pk_x", base_url=base, transport=t).list_accounts()
            self.assertEqual(t.calls[0]["url"], want, base)
        for bad in ("api.useroothq.com", "ftp://ns.example", "https://ns.example/?x=1"):
            with self.assertRaises(ValueError):
                Root(api_key="pk_x", base_url=bad)
        with self.assertRaises(ValueError):
            Root(api_key="   ")

    def test_query_strings(self):
        t = Script(OK)
        client(t).request("GET", "/v2/accounts", query={
            "search": "Ørsted Café ☕ 🚀", "limit": 0, "offset": 10, "icp_fit": False, "has_open_deal": True,
            "tags": ["pricing", None, "objection"], "empty": [], "since": datetime.date(2026, 11, 1), "owner": None,
        })
        self.assertEqual(t.calls[0]["query"], {
            "search": "Ørsted Café ☕ 🚀", "limit": "0", "offset": "10", "icp_fit": "false", "has_open_deal": "true",
            "tags": "pricing,objection", "since": "2026-11-01",
        })

    def test_path_ids(self):
        t = Script(OK)
        ns = client(t)
        ns.get_account("https://www.linkedin.com/company/harbor line/?x=1#y")
        ns.get_person("jo+tag@harborline.example")
        ns.get_deal("implied:Ørsted/1")
        self.assertEqual(t.calls[0]["url"], "https://ns.example/v2/accounts/https%3A%2F%2Fwww.linkedin.com%2Fcompany%2Fharbor%20line%2F%3Fx%3D1%23y")
        self.assertEqual(t.calls[1]["path"], "/v2/people/jo%2Btag%40harborline.example")
        self.assertEqual(t.calls[2]["path"], "/v2/deals/implied%3A%C3%98rsted%2F1")
        with self.assertRaises(ValueError):
            ns.get_account("")

    def test_long_unicode_body(self):
        t = Script((200, {"entity_id": "e", "recorded": 1}))
        long = "Lumen ☕ 🚀 " * 20000
        client(t).record("harborline.example", [{"kind": "event", "property": "note", "value": {"text": long}}])
        self.assertEqual(t.calls[0]["body"]["observations"][0]["value"]["text"], long)


class PagingTest(unittest.TestCase):
    def test_paginate_advances_by_what_each_page_held(self):
        rows = [{"entity_id": f"a{i}"} for i in range(7)]

        def page(url):
            q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
            off = int(q.get("offset", 0))
            return 200, json.dumps({"accounts": rows[off:off + 2], "limit": 2, "offset": off, "has_more": off + 2 < len(rows)}).encode(), {}
        t = Script(page)
        got = [a["entity_id"] for a in client(t).paginate("list_accounts", include_all=True, limit=5)]
        self.assertEqual(got, [r["entity_id"] for r in rows])
        self.assertEqual([c["query"]["offset"] for c in t.calls], ["0", "2", "4", "6"])
        self.assertEqual(t.calls[0]["query"]["include"], "all")

    def test_paginate_stops_on_an_empty_page(self):
        t = Script((200, {"deals": [{"id": "d1"}], "has_more": True}), (200, {"deals": [], "has_more": True}))
        self.assertEqual([d["id"] for d in client(t).paginate("list_deals")], ["d1"])
        self.assertEqual(len(t.calls), 2)
        with self.assertRaises(ValueError):
            list(client(t).paginate("whoami"))


if __name__ == "__main__":
    unittest.main()
