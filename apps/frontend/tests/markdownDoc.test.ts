// The GTM Brain's file editor (GET-1416): markdown to the editor's document and back, byte for byte
// for what the brain writes; the front matter kept aside.
import { test } from "node:test";
import assert from "node:assert/strict";
import { docToMarkdown, joinFrontMatter, markdownToDoc, parseInline, serializeInline, splitFrontMatter } from "../src/lib/markdownDoc.ts";

const same = (md: string) => assert.equal(docToMarkdown(markdownToDoc(md)), md);

test("a brain file comes back as it went in: headings, prose, lists with fields and sources, links, quotes", () => {
  same([
    "# How Root sounds",
    "",
    "Short, plain, outcome first. (research: root.example, Nov 18 2026)",
    "",
    "## Rules",
    "",
    "- Say what it does for them (research: site, Nov 18 2026)",
    "- **Do:** one idea a line; use their words",
    "- See [Security review](objections/security-review.md) and [[competitors/attio]]",
    "",
    "## Evidence",
    "",
    "- \"We are not buying another dashboard.\" (Dana Whitlow, call, 12 Nov)",
    "- Accounts: Harborline, Fernpoint",
  ].join("\n"));
});

test("nested and numbered lists, quotes, code, rules and tables round-trip", () => {
  same("1. First\n2. Second\n   - nested *one*\n   - nested `two`\n3. Third");
  same("- a\n  - b\n    - c\n- d");
  same("> A buyer said this.\n>\n> And this.");
  same("```js\nconst x = 1;\n```");
  same("Before\n\n---\n\nAfter");
  same("| Segment | Size |\n| --- | --- |\n| Mid-market | 50 to 500 |\n| **Enterprise** | 500+ |");
  same("Line one\nline two of the same paragraph");
  same("~~old~~ and **bold *with italic* inside** and [**a link**](https://x.example)");
});

test("inline: marks nest in one order; unmatched markers stay text", () => {
  assert.deepEqual(parseInline("a * b"), [{ type: "text", text: "a * b" }]);
  assert.equal(serializeInline(parseInline("[**Attio** pricing](https://a.example)")), "[**Attio** pricing](https://a.example)");
  assert.equal(serializeInline(parseInline("5 * 3 = 15 and 2*x")), "5 * 3 = 15 and 2*x");
});

test("the front matter never reaches the editor and comes back unchanged", () => {
  const text = "---\ntitle: Voice\nstatus: proven\n---\n\n# Voice\n\nShort.\n";
  const { front, body } = splitFrontMatter(text);
  assert.equal(front, "---\ntitle: Voice\nstatus: proven\n---\n\n");
  assert.equal(body, "# Voice\n\nShort.\n");
  assert.equal(joinFrontMatter(front, docToMarkdown(markdownToDoc(body))), text);
  assert.deepEqual(splitFrontMatter("# No front matter\n"), { front: "", body: "# No front matter\n" });
});
