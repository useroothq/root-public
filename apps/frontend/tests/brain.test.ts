// The GTM Brain page's pure helpers (GET-1400; files since GET-1410): which view the URL opens, the
// panel's tree (folded per viewer, filtered by its search box), how a suggested diff is labelled and
// counted, where a linked file's text is also used, and old links to brain files.
//
// Run: node --test apps/frontend/tests/brain.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  viewOf, brainFileHref, brainFolderHref, cleanBrainHref, newFileOutline, fileLabel, shownFolders, readFolded, writeFolded, toggleFold, filterTree, proposalTag, mergeLine, proposalsFor, diffStatText, linkedTo,
  evidenceChips, versionDiff, isCompetitorPage, competitorPageTarget, brainCompetitorHref, FOLD_KEY, archiveLine, canArchivePath, changeWhat, proposalGovernanceSummary, brainDecisionErrorMessage, type BrainFolder, type BrainProposal,
} from "../src/lib/brain.ts";

const FOLDERS: BrainFolder[] = [
  { key: "company", label: "Company", count: 2, proposed: 0, files: [{ id: "a", path: "brain/company/COMPANY.md", name: "COMPANY.md", title: "Root", status: "proven", updated_at: "" }, { id: "b", path: "brain/company/VOICE.md", name: "VOICE.md", title: "Voice", status: "hypothesis", updated_at: "" }] },
  { key: "competitors", label: "Competitors", count: 1, proposed: 1, files: [{ id: "c", path: "brain/competitors/tallyline.md", name: "tallyline.md", title: "Tallyline", status: "hypothesis", updated_at: "", proposed: 1 }] },
];

test("the URL opens a file, a folder, a search, else the overview", () => {
  assert.deepEqual(viewOf(new URLSearchParams("file=brain/competitors/tallyline.md"), FOLDERS), { kind: "file", path: "brain/competitors/tallyline.md" });
  assert.deepEqual(viewOf(new URLSearchParams("folder=competitors"), FOLDERS), { kind: "folder", key: "competitors" });
  assert.deepEqual(viewOf(new URLSearchParams("folder=nope"), FOLDERS), { kind: "overview" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/changelog"), { kind: "changelog" }, "the Changelog is its own page (GET-1423)");
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/skills"), { kind: "skills" }, "the Skills table is its own page inside Brain (GET-1968)");
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/skills/youtube-script.md"), { kind: "file", path: "brain/skills/youtube-script.md" });
  assert.deepEqual(viewOf(new URLSearchParams("file=brain/VOICE.md"), FOLDERS, "/brain"), { kind: "file", path: "brain/VOICE.md" });
  assert.deepEqual(viewOf(new URLSearchParams("q=crm"), FOLDERS), { kind: "search", q: "crm" });
  assert.deepEqual(viewOf(new URLSearchParams("q=c"), FOLDERS), { kind: "overview" }, "one letter is no search");
  assert.deepEqual(viewOf(new URLSearchParams("file=../x"), FOLDERS), { kind: "overview" });
  assert.equal(brainFileHref("brain/icp/ICP.md"), "/brain/icp/ICP.md");
});

test("clean addresses like Swan's (GET-1425): a file and a folder by their path; old ?file= and ?folder= links move there", () => {
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/VALUE-PROP.md"), { kind: "file", path: "brain/VALUE-PROP.md" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/personas/gtm-engineer.md"), { kind: "file", path: "brain/personas/gtm-engineer.md" });
  assert.deepEqual(viewOf(new URLSearchParams("version=v1"), FOLDERS, "/brain/competitors/tallyline.md/"), { kind: "file", path: "brain/competitors/tallyline.md" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/competitors"), { kind: "folder", key: "competitors" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/nope"), { kind: "overview" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/../x.md"), { kind: "overview" });
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain"), { kind: "overview" });
  assert.equal(brainFileHref("brain/personas/gtm-engineer.md"), "/brain/personas/gtm-engineer.md");
  assert.equal(brainFileHref("brain/competitors/a b.md"), "/brain/competitors/a%20b.md");
  assert.deepEqual(viewOf(new URLSearchParams(""), FOLDERS, "/brain/competitors/a%20b.md"), { kind: "file", path: "brain/competitors/a b.md" });
  assert.equal(brainFolderHref("personas"), "/brain/personas");
  assert.equal(cleanBrainHref(new URLSearchParams("file=brain/VALUE-PROP.md"), "/brain"), "/brain/VALUE-PROP.md");
  assert.equal(cleanBrainHref(new URLSearchParams("file=brain%2Fobjections%2Fprice.md&version=v1"), "/brain"), "/brain/objections/price.md?version=v1");
  assert.equal(cleanBrainHref(new URLSearchParams("folder=icp"), "/brain"), "/brain/icp");
  assert.equal(cleanBrainHref(new URLSearchParams("section=updates"), "/brain"), "/brain");
  assert.equal(cleanBrainHref(new URLSearchParams("q=crm"), "/brain"), null);
  assert.equal(cleanBrainHref(new URLSearchParams(""), "/brain/VALUE-PROP.md"), null);
});

test("a new file in Suggested updates reads as its document: title, first lines, sections, never the front matter (GET-1425)", () => {
  const body = "---\nsection: market\ntitle: Value prop\nsources:\n  - \"Pricing <https://harborline.example/pricing>\"\n---\n\n# Value prop\n\nFewer empty miles for **fleet** teams, see [pricing](MARKET.md).\n\n## Pillars\n\n### Routing\n\n## Proof\n\nx\n\n## Related\n\n- [a](b.md)\n";
  const o = newFileOutline(body, "fallback");
  assert.equal(o.title, "Value prop");
  assert.equal(o.lead, "Fewer empty miles for fleet teams, see pricing.");
  assert.deepEqual(o.sections, ["Pillars", "Proof"]);
  assert.ok(o.lines > 10);
  assert.equal(newFileOutline("", "Voice").title, "Voice");
  assert.equal(newFileOutline(null, "Voice").lead, null);
});

test("the tree: every file by its file name (GET-1416); folded per viewer, kept safely; the search box filters", () => {
  assert.equal(fileLabel(FOLDERS[0].files[0]), "COMPANY.md");
  assert.equal(fileLabel(FOLDERS[1].files[0]), "tallyline.md");
  assert.deepEqual(shownFolders([...FOLDERS, { key: "people", label: "People", count: 1, proposed: 0, files: [] }]).map((f) => f.key), ["company", "competitors"]);
  const store = new Map<string, string>();
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  assert.deepEqual(readFolded(ls), []);
  writeFolded(toggleFold([], "company"), ls);
  assert.deepEqual(readFolded(ls), ["company"]);
  assert.deepEqual(toggleFold(["company"], "company"), []);
  store.set(FOLD_KEY, "not json");
  assert.deepEqual(readFolded(ls), [], "a broken value reads as nothing folded");
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(readFolded(broken), []);
  assert.doesNotThrow(() => writeFolded(["x"], broken));
  assert.deepEqual(filterTree(FOLDERS, "tally").map((f) => [f.key, f.files.map((x) => x.name)]), [["competitors", ["tallyline.md"]]]);
  assert.equal(filterTree(FOLDERS, "").length, 2);
});

const P = (over: Partial<BrainProposal>): BrainProposal => ({ id: "p", path: "brain/competitors/tallyline.md", section: "competitors", item_id: null, kind: "update", title: "Tallyline",
  body: null, base_body: null, diff: [], diff_stat: { added: 2, removed: 1 }, evidence: {}, reason: null, origin: "memory", created_at: "", updated_at: "2026-11-01", evidence_line: null, ...over });

test("a suggested update says what it is, where it came from and what it changes; one folder's or one file's, newest first", () => {
  assert.deepEqual(proposalTag({ kind: "new", origin: "memory" }), { kind: "New", origin: "Learning loops" });
  for (const origin of ["memory_loop", "feedback", "campaigns"]) assert.equal(proposalTag({ kind: "update", origin }).origin, "Learning loops", origin);
  assert.equal(proposalTag({ kind: "update", origin: "agent" }).origin, "Agent");
  assert.deepEqual(proposalTag({ kind: "update", origin: "workflow" }), { kind: "Update", origin: "Play" });
  assert.equal(diffStatText({ added: 2, removed: 1 }), "+2 −1");
  const all = [P({ id: "a", updated_at: "2026-11-01" }), P({ id: "b", path: "brain/objections/price.md", updated_at: "2026-11-03" }), P({ id: "c", updated_at: "2026-11-02" })];
  assert.deepEqual(proposalsFor(all).map((p) => p.id), ["b", "c", "a"]);
  assert.deepEqual(proposalsFor(all, { folder: "competitors" }).map((p) => p.id), ["c", "a"]);
  assert.deepEqual(proposalsFor(all, { path: "brain/objections/price.md" }).map((p) => p.id), ["b"]);
});

test("a linked file says where its text is also used; evidence in chips; a version's change in lines", () => {
  assert.equal(linkedTo({ linked_source: "icp" }), "Used for ICP scoring");
  assert.equal(linkedTo({ linked_source: "competitor_page" }), "In Settings > Competitors");
  assert.equal(linkedTo({ linked_source: null }), null);
  assert.deepEqual(evidenceChips({ counts: { calls: 4, accounts: 1 }, sources: [{ title: "x", url: null }] }), ["4 calls", "1 account", "1 source"]);
  assert.deepEqual(versionDiff("a\nb", "a\nc"), [{ op: "-", text: "b" }, { op: "+", text: "c" }]);
});

test("setup: live while the server works, done steps counted, the tag says what a step needs", async () => {
  const { setupLive, setupDone, stepTag, AGENT_SETUP_PROMPT } = await import("../src/lib/brain.ts");
  assert.equal(setupLive({ id: "r", mode: "server", status: "waiting", created_at: "", finished_at: null }), true);
  assert.equal(setupLive({ id: "r", mode: "agent", status: "running", created_at: "", finished_at: null }), false);
  assert.equal(setupLive(null), false);
  const s = (id: string, status: "done" | "pending" | "needs_agent", proposals = 0) => ({ id, label: id, status, note: null, proposals });
  assert.equal(setupDone([s("company", "done"), s("icp", "pending")]), 1);
  assert.equal(stepTag(s("company", "done", 3), false), "3 written");
  assert.equal(stepTag(s("competitors", "pending"), false), "Agent");
  assert.equal(stepTag(s("competitors", "pending"), true), null);
  assert.equal(stepTag(s("voice", "needs_agent"), true), "Agent");
  assert.match(AGENT_SETUP_PROMPT, /brain \{ action: "setup" \}/);
});

test("Home's card line", async () => {
  const { brainUpdatesLine } = await import("../src/lib/brain.ts");
  assert.equal(brainUpdatesLine(1), "1 suggested update");
  assert.equal(brainUpdatesLine(3), "3 suggested updates");
});

test("brain files live only in the GTM Brain: not a Wiki or Pages row, and an old link opens the file (GET-1409, GET-1410)", () => {
  assert.equal(isCompetitorPage({ folder: "Competitors" }), true);
  assert.equal(isCompetitorPage({ folder: "GTM Brain" }), true);
  assert.equal(isCompetitorPage({ folder: "Playbooks" }), false);
  assert.equal(isCompetitorPage({ folder: null }), false);
  assert.equal(isCompetitorPage(null), false);
  assert.equal(competitorPageTarget({ id: "f 1", folder: "Competitors" }), "/brain?id=f%201");
  assert.equal(competitorPageTarget({ id: "f2", folder: "Working Documents" }), null);
  assert.equal(competitorPageTarget(undefined), null);
  assert.equal(brainCompetitorHref("f3"), "/brain?id=f3");
});

test("a drafted page: the editor gets the text, the banner the site; a page that isn't drafted is left alone (GET-1424)", async () => {
  const { splitDraft } = await import("../src/lib/brain.ts");
  const d = splitDraft("<!-- root:draft -->\n> Draft by Root: written from useroothq.com. Check it, fix anything wrong, and confirm.\n\n# About Root\n\nText.");
  assert.equal(d.text, "# About Root\n\nText.");
  assert.equal(d.source, "useroothq.com");
  assert.equal(d.head + d.text, "<!-- root:draft -->\n> Draft by Root: written from useroothq.com. Check it, fix anything wrong, and confirm.\n\n# About Root\n\nText.");
  assert.deepEqual(splitDraft("# Plain"), { head: "", text: "# Plain", source: null });
  assert.equal(splitDraft("<!-- root:draft -->\n# No note").text, "# No note");
});

test('a suggested merge from Tidy up is labelled Merge and reads as one line (GET-1429)', () => {
  const merge = { folder: 'objections', target: 'brain/objections/why-not-just-claude.md', into: 'brain/objections/we-can-do-this-with-tools-we-have.md', sources: ['brain/objections/copilot-already-searches-files.md'], title: 'We can do this with tools we have', how: 'judge' };
  assert.deepEqual(proposalTag({ kind: 'update', origin: 'tidy', merge }), { kind: 'Merge', origin: 'Tidy up' });
  assert.equal(mergeLine(merge), 'why-not-just-claude.md + copilot-already-searches-files.md → we-can-do-this-with-tools-we-have.md');
});

test("a link in a brain file opens the file it points at (GET-1525)", async () => {
  const { brainLinkTarget } = await import("../src/lib/brain.ts");
  assert.equal(brainLinkTarget("brain/VOICE.md", "VALUE-PROP.md"), "brain/VALUE-PROP.md");
  assert.equal(brainLinkTarget("brain/personas/gtm-engineer.md", "../objections/too-expensive.md"), "brain/objections/too-expensive.md");
  assert.equal(brainLinkTarget("brain/VOICE.md", "competitors/attio"), "brain/competitors/attio.md");
  assert.equal(brainLinkTarget("brain/VOICE.md", "/brain/icp/core.md"), "brain/icp/core.md");
  assert.equal(brainLinkTarget("brain/VOICE.md", "./MARKET.md#who"), "brain/MARKET.md");
  for (const web of ["https://example.com", "mailto:a@b.example", "#top", "//cdn.example/x", "../../etc.md", ""]) assert.equal(brainLinkTarget("brain/VOICE.md", web), null, web);
});

// GET-1744: an archive suggestion reads as one, names what it takes out, and the changelog says what happened.
test("archive: tagged Archive, named in a line, fixed files never offered, changelog words", () => {
  assert.deepEqual(proposalTag({ kind: "update", origin: "agent", archive: { paths: ["brain/personas/fleet-manager.md"] } }), { kind: "Archive", origin: "Agent" });
  assert.equal(archiveLine({ paths: ["brain/personas/fleet-manager.md"] }), "Archive fleet-manager.md");
  assert.equal(archiveLine({ paths: ["brain/personas/a.md", "brain/competitors/b.md"] }), "Archive 2 files");
  for (const p of ["brain/BRAIN.md", "brain/COMPANY.md", "brain/icp/core.md", "brain/people/dana.md"]) assert.equal(canArchivePath(p), false, p);
  assert.equal(canArchivePath("brain/icp/mid-market.md"), true);
  const base = { author_kind: "person", proposal: null, author: "Dana", added: 0, created: false };
  assert.equal(changeWhat({ ...base, note: "Archived: research on another company" }), "Archived");
  assert.equal(changeWhat({ ...base, note: "Restored" }), "Restored");
  assert.equal(changeWhat({ ...base, note: "Removed in the repo: tidy" }), "Removed");
});

test("governance UI helpers: GOVERNANCE.md is protected, proposalGovernanceSummary counts active approvals on exact revision", () => {
  assert.equal(canArchivePath("brain/GOVERNANCE.md"), false);
  const s = proposalGovernanceSummary({
    created_by: "u1",
    revision: "sha256:abcdef1234567890",
    governance: {
      rule: "agent_shared_change",
      mode: "both_reviewers",
      author_user_id: "u1",
      author_kind: "agent",
      required_approvals: 2,
      requires_other_than_author: false,
      revision: "sha256:abcdef1234567890",
      approvals: [
        { user_id: "u1", revision: "sha256:old", superseded: true },
        { user_id: "u2", revision: "sha256:abcdef1234567890" },
      ],
    },
  });
  assert.equal(s.modeLabel, "Both reviewers");
  assert.equal(s.required, 2);
  assert.equal(s.activeCount, 1);
  assert.deepEqual(s.activeReviewerIds, ["u2"]);
  assert.equal(s.shortRevision, "abcdef12");
  assert.match(brainDecisionErrorMessage(new Error("second_reviewer_required")), /Another reviewer/);
  assert.match(brainDecisionErrorMessage(new Error("revision_mismatch")), /changed while you viewed/);
});
