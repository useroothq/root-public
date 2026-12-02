"""The Python client against the real API (every middleware, real key auth) over the in-memory fake
database: packages/sdk/test/fake-api.mjs, started as a Node process. Skipped when Node or the
monorepo's installed dependencies are missing (a checkout of this package alone).

Run from packages/sdk-python:  python3 -m pytest
"""
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from root_sdk import Root, RootError  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
FAKE_API = REPO / "packages" / "sdk" / "test" / "fake-api.mjs"
CAN_RUN = shutil.which("node") is not None and FAKE_API.exists() and (REPO / "apps" / "api" / "node_modules").exists()


@unittest.skipUnless(CAN_RUN, "needs node and the monorepo's dependencies (pnpm install)")
class EndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proc = subprocess.Popen(["node", str(FAKE_API)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, cwd=str(FAKE_API.parent), text=True)
        line = cls.proc.stdout.readline()
        if not line:
            raise RuntimeError("fake API did not start")
        cls.world = json.loads(line)

    @classmethod
    def tearDownClass(cls):
        cls.proc.stdin.close()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.proc.stdout.close()

    def ns(self, key="admin", **kw):
        return Root(api_key=self.world["keys"].get(key, key), base_url=self.world["url"], max_retries=0, **kw)

    def assertFails(self, status, code, fn):
        with self.assertRaises(RootError) as ctx:
            fn()
        self.assertEqual((ctx.exception.status, ctx.exception.code), (status, code))
        self.assertIn(code, str(ctx.exception))
        return ctx.exception

    def test_auth(self):
        self.assertFails(401, "invalid_api_key", lambda: self.ns("pk_not_a_key").whoami())
        self.assertFails(401, "invalid_api_key", lambda: self.ns("revoked").whoami())
        e = self.assertFails(401, "api_key_expired", lambda: self.ns("expired").whoami())
        self.assertIn("expired", e.detail)
        ro = self.ns("readonly")
        self.assertEqual(ro.whoami()["you"]["capability"], "read_only")
        self.assertFails(403, "read_only_key", lambda: ro.record("harborline.example", [{"kind": "event", "property": "interaction.call", "external_id": "ro-1"}]))
        self.assertEqual(ro.sql("select entity_id, name from accounts")["row_count"], len(self.world["names"]))
        self.assertEqual(self.ns().whoami()["you"]["scope"], "admin")
        self.assertEqual(self.ns("member").whoami()["you"]["scope"], "member")

    def test_paging(self):
        seen = [a["entity_id"] for a in self.ns().paginate("list_accounts", include_all=True, limit=3)]
        self.assertEqual(sorted(seen), sorted(self.world["accounts"]))

    def test_unicode_search_and_record(self):
        found = self.ns().list_accounts(include_all=True, search="Ørsted")
        self.assertEqual([a["name"] for a in found["accounts"]], ["Ørsted Café ☕"])
        r = self.ns().record("harborline.example", [{"kind": "event", "property": "interaction.call", "value": {"summary": "Café ☕ 🚀 " + "Ω" * 5000}, "source": "sdk-e2e-py", "external_id": "py-unicode"}])
        self.assertEqual((r["recorded"], r["entity_id"]), (1, self.world["accounts"][0]))

    def test_path_ids_and_filters(self):
        self.assertEqual(self.ns().get_person("rowan@harborline.example")["person"]["entity_id"], self.world["person"])
        self.assertFails(404, "entity_not_found", lambda: self.ns().get_account("https://www.linkedin.com/company/harbor line/"))
        e = self.assertFails(400, "unknown_query_param", lambda: self.ns().request("GET", "/v2/accounts", query={"colour": "blue"}))
        self.assertIn("search", e.body["supported"])

    def test_sql(self):
        out = self.ns().sql("select entity_id, name from accounts", limit=3)
        self.assertEqual(out["columns"], ["entity_id", "name"])
        self.assertEqual((len(out["rows"]), out["row_count"], out["truncated"]), (3, 3, True))
        self.assertIsInstance(out["ms"], int)
        e = self.assertFails(400, "sql_rejected", lambda: self.ns().sql("delete from accounts"))
        self.assertTrue(e.detail)
        self.assertFails(400, "invalid_limit", lambda: self.ns().sql("select 1", limit=0))


if __name__ == "__main__":
    unittest.main()
