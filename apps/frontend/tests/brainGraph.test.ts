// The GTM Brain's graph (GET-1416): Files and Records round the company on recency rings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bandRadius, filesGraph, graphFooter, MAX_RECORDS, RING_GAP, recencyBand, recordsGraph, ringsFor } from "../src/lib/brainGraph.ts";
import { brainVersionHref, byDay, changeSource, isLearningLoop, changeStat, changeWhat, changeWhere, changeWho, dayGroup, fileCrumbs, fileLabel, fileName, folderOfPath, shownFiles } from "../src/lib/brain.ts";

const NOW = Date.parse("2026-11-18T12:00:00Z");
const ago = (d: number) => new Date(NOW - d * 864e5).toISOString();

test("recency: Today, This week, This month, This quarter, then older", () => {
  assert.deepEqual([0.2, 3, 20, 80, 200].map((d) => recencyBand(ago(d), NOW)), [0, 1, 2, 3, 4]);
  assert.equal(recencyBand(null, NOW), 4);
  assert.ok(bandRadius(0) < bandRadius(1));
});

test("Files: a hub per section, always all sixteen (an empty one faded; METRICS.md since GET-1660, TARGETS.md and CAPACITY.md since GET-1930, Domains since GET-1923), dots round their hub, real links between files", () => {
  const g = filesGraph({
    files: [{ id: "1", path: "brain/COMPANY.md", name: "COMPANY.md", updated_at: ago(0.1), sections: ["What we offer", "Who we serve"] }, { id: null, path: "brain/VOICE.md", name: "VOICE.md", updated_at: null }],
    folders: [{ key: "objections", label: "Objections", proposed: 1, files: [{ path: "brain/objections/price.md", name: "price.md", updated_at: ago(10), proposed: 1 }] }],
    links: [{ from: "brain/objections/price.md", to: "brain/COMPANY.md" }, { from: "brain/COMPANY.md", to: "brain/objections/price.md" }, { from: "brain/x.md", to: "brain/COMPANY.md" }],
  }, "Root", NOW);
  const hubs = g.nodes.filter((n) => n.kind === "hub");
  assert.deepEqual(hubs.map((n) => n.label), ["COMPANY.md", "VALUE-PROP.md", "HOW-WE-SELL.md", "VOICE.md", "MARKET.md", "METRICS.md", "TARGETS.md", "CAPACITY.md", "ICP", "Personas", "Products", "Message pillars", "Competitors", "Objections", "Signals", "Domains"]);
  assert.deepEqual(hubs.filter((n) => n.empty).map((n) => n.label), ["VALUE-PROP.md", "HOW-WE-SELL.md", "VOICE.md", "MARKET.md", "METRICS.md", "TARGETS.md", "CAPACITY.md", "ICP", "Personas", "Products", "Message pillars", "Competitors", "Signals", "Domains"]);
  assert.equal(hubs[0].band, 0, "COMPANY.md changed today");
  assert.equal(hubs.find((n) => n.label === "Objections")!.band, 2, "a folder sits where its newest file is");
  assert.deepEqual(g.nodes.filter((n) => n.kind === "leaf").map((n) => [n.label, n.group]), [["What we offer", "company"], ["Who we serve", "company"], ["price.md", "objections"]]);
  assert.deepEqual(g.edges.filter((e) => e.kind === "link").map((e) => [e.source, e.target]), [["file:brain/objections/price.md", "file:brain/COMPANY.md"]]);
  assert.equal(hubs.find((n) => n.label === "Objections")!.proposed, 1);
  assert.deepEqual(ringsFor(g.nodes).map((r) => r.label), ["Today", "This week", "This month", "This quarter"]);
});

test("Records: the most recently worked on, closest in, at most MAX_RECORDS", () => {
  const recs = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, name: `Co ${i}`, domain: `co${i}.example`, last_activity_at: ago(i) }));
  const g = recordsGraph([...recs, { id: "x", name: "Never", last_activity_at: null }], "Root", NOW);
  assert.equal(g.nodes.length, 1 + MAX_RECORDS);
  assert.equal(g.nodes[1].label, "Co 0");
  assert.equal(g.nodes[1].band, 0);
  assert.equal(graphFooter("records"), "Records closer to the center were worked on more recently · Drag to explore");
});

test("file names everywhere, .md muted; crumbs Brain > Folder > NAME.md; only files there are in the panel", () => {
  assert.deepEqual(fileName({ path: "brain/VOICE.md" }), { stem: "VOICE", ext: ".md" });
  assert.equal(fileLabel({ path: "brain/objections/price.md", title: "Price" }), "price.md");
  assert.equal(folderOfPath("brain/VOICE.md"), null);
  assert.equal(folderOfPath("brain/icp/core.md"), "icp");
  assert.deepEqual(fileCrumbs("brain/icp/core.md", [{ key: "icp", label: "ICP" }]).map((c) => c.label), ["Brain", "ICP", "core.md"]);
  assert.deepEqual(fileCrumbs("brain/VOICE.md", []).map((c) => c.label), ["Brain", "VOICE.md"]);
  assert.deepEqual(shownFiles([{ id: "a", path: "brain/A.md", name: "A.md", title: "A", status: "proven", updated_at: null }, { id: null, path: "brain/B.md", name: "B.md", title: "B", status: "hypothesis", updated_at: null }]).map((f) => f.name), ["A.md"]);
});

test("the Changelog (GET-1423): who made each change, what it did in a few words, where it lives, grouped by day", () => {
  const base = { id: "v", file_id: "f", path: "brain/objections/price.md", title: "Price", note: "Edited", author_kind: "person", author: "Dana", created_at: ago(0.1), added: 2, removed: 1, created: false, proposal: null };
  const calls = { ...base, note: "Accepted: raised 4 times", proposal: { origin: "memory", counts: { calls: 3, accounts: 2 } } };
  assert.deepEqual([changeSource(base), changeWho(base), changeWhat(base), changeStat(base)], ["person", "Dana", "Edited", "+2 −1"]);
  assert.deepEqual([changeSource(calls), changeWho(calls), changeWhat(calls)], ["learning", "Learning loops", "+2 lines from 3 calls"]);
  assert.equal(changeWhat({ ...calls, added: 1, proposal: { origin: "memory", counts: { calls: 1 } } }), "+1 line from 1 call");
  assert.equal(changeWhat({ ...calls, proposal: { origin: "agent", counts: {} } }), "Accepted by Dana", "no evidence counts: who accepted it");
  assert.equal(changeWhat({ ...base, note: "Accepted a suggested update" }), "Accepted by Dana", "an accepted suggestion without its link still reads as one");
  const setup = { ...base, created: true, note: "Accepted", proposal: { origin: "setup", counts: {} } };
  assert.deepEqual([changeWho(setup), changeWhat(setup)], ["Setup", "Created by setup"]);
  assert.deepEqual([changeWho({ ...base, note: "Added from research", created: true }), changeWhat({ ...base, note: "Added from research", created: true })], ["Setup", "Created by setup"]);
  assert.deepEqual([changeWho({ ...base, proposal: { origin: "workflow", counts: {} }, created: true }), changeWhat({ ...base, proposal: { origin: "workflow", counts: {} }, created: true })], ["Play", "Created by a play"]);
  const git = { ...base, author_kind: "repo", author: "Leo", note: "From the repo: tighten pricing" };
  assert.deepEqual([changeWho(git), changeWhat(git), changeWhat({ ...git, created: true })], ["Git", "Edited in git", "Created in git"]);
  assert.deepEqual([changeWho({ ...base, author_kind: "root", author: "Root" }), changeWhat({ ...base, created: true })], ["Root", "Created"]);
  assert.equal(changeWhat({ ...base, note: "Removed" }), "Removed");
  assert.equal(changeWhat({ ...base, note: "Moved from objections/old.md" }), "Moved");
  assert.equal(changeStat({ added: 0, removed: 0 }), "");
  assert.deepEqual([changeStat({ added: 3, removed: 0 }), changeStat({ added: 0, removed: 2 }), changeStat({ added: 9, removed: 0, created: true })], ["+3", "−2", ""]);
  assert.equal(changeWhere("brain/objections/price.md", [{ key: "objections", label: "Objections" }]), "Objections");
  assert.equal(changeWhere("brain/VOICE.md", []), "Brain");
  assert.deepEqual(byDay([{ created_at: ago(0.1) }, { created_at: ago(0.2) }, { created_at: ago(1) }, { created_at: ago(5) }], NOW).map((g) => [g.day, g.rows.length]),
    [["Today", 2], ["Yesterday", 1], [dayGroup(ago(5), NOW), 1]]);
  assert.equal(dayGroup(ago(0), NOW), "Today");
  assert.equal(dayGroup(ago(1), NOW), "Yesterday");
  assert.equal(brainVersionHref("brain/objections/price.md", "v1"), "/brain/objections/price.md?version=v1");
});

test("BRAIN.md sits by the company, and a folder hub knows how many files it holds (GET-1466)", () => {
  const g = filesGraph({ root: "brain/BRAIN.md", files: [], folders: [{ key: "personas", label: "Personas", files: [{ path: "brain/personas/a.md", name: "a.md", updated_at: null }, { path: "brain/personas/b.md", name: "b.md", updated_at: null }] }] }, "Acme");
  const brain = g.nodes.find((n) => n.path === "brain/BRAIN.md");
  assert.ok(brain && brain.kind === "hub" && brain.group === "brain");
  assert.ok((brain!.radius ?? 99) < RING_GAP, "inside the first ring");
  assert.ok(g.edges.some((e) => e.source === "company" && e.target === brain!.id));
  assert.equal(g.nodes.find((n) => n.id === "folder:personas")?.count, 2);
  assert.ok(!filesGraph({ files: [], folders: [] }, "Acme").nodes.some((n) => n.group === "brain"), "no root, no BRAIN.md node");
});

test("a folder the team's agent started gets a hub of its own, its files round it (GET-1472)", () => {
  const g = filesGraph({ files: [], folders: [{ key: "campaigns", label: "Campaigns", files: [{ path: "brain/campaigns/q4.md", name: "q4.md", updated_at: null }] }] }, "Acme");
  const hub = g.nodes.find((n) => n.id === "folder:campaigns");
  assert.ok(hub && hub.kind === "hub" && hub.label === "Campaigns" && hub.count === 1);
  assert.ok(g.edges.some((e) => e.source === "folder:campaigns" && e.target === "file:brain/campaigns/q4.md"));
});

test("Files while the research runs: only the sections that hold a file or a suggestion, so they appear as they fill (GET-1504)", () => {
  const row = (path: string, extra = {}) => ({ id: "1", path, name: path.split("/").pop() ?? path, title: "", status: "live", updated_at: ago(0.1), ...extra });
  const g = filesGraph({
    files: [row("brain/COMPANY.md"), row("brain/MARKET.md", { id: null, proposed: 1 }), row("brain/VOICE.md", { id: null })],
    folders: [{ key: "personas", label: "Personas", count: 1, proposed: 0, files: [row("brain/personas/cro.md")] }, { key: "icp", label: "ICP", count: 0, proposed: 0, files: [] }],
    links: [], root: "brain/BRAIN.md",
  }, "Acme", NOW, { hideEmpty: true });
  const hubs = g.nodes.filter((n) => n.kind === "hub" && n.group !== "brain").map((n) => n.label);
  assert.deepEqual(hubs, ["COMPANY.md", "MARKET.md", "Personas"]);
  assert.equal(g.nodes.some((n) => n.empty), false);
});

test("Files: Signals hang off MARKET.md and Message pillars off VALUE-PROP.md; with that file not drawn, off the company (GET-1504)", () => {
  const row = (path: string, extra = {}) => ({ id: "1", path, name: path.split("/").pop() ?? path, updated_at: ago(0.1), ...extra });
  const folders = [
    { key: "signals", label: "Signals", files: [row("brain/signals/usage-drop.md")] },
    { key: "pillars", label: "Message pillars", files: [row("brain/pillars/accounts.md")] },
  ];
  const parentOf = (g: ReturnType<typeof filesGraph>, id: string) => g.edges.find((e) => e.kind === "member" && e.target === id)?.source;
  const both = filesGraph({ files: [row("brain/MARKET.md"), row("brain/VALUE-PROP.md")], folders, links: [] }, "Acme", NOW, { hideEmpty: true });
  assert.equal(parentOf(both, "folder:signals"), "file:brain/MARKET.md");
  assert.equal(parentOf(both, "folder:pillars"), "file:brain/VALUE-PROP.md");
  assert.equal(both.nodes.find((n) => n.id === "folder:signals")?.radius, null, "it sits by its file, not on a ring of its own");
  assert.equal(parentOf(both, "file:brain/signals/usage-drop.md"), "folder:signals", "its files stay round it");
  // MARKET.md and VALUE-PROP.md not there yet (the research screen hides empty sections): off the company.
  const alone = filesGraph({ files: [], folders, links: [] }, "Acme", NOW, { hideEmpty: true });
  assert.equal(parentOf(alone, "folder:signals"), "company");
  assert.equal(parentOf(alone, "folder:pillars"), "company");
  assert.equal(typeof alone.nodes.find((n) => n.id === "folder:signals")?.radius, "number");
  // The full map draws empty sections faded, so MARKET.md is there to hang off.
  assert.equal(parentOf(filesGraph({ files: [], folders, links: [] }, "Acme", NOW), "folder:signals"), "file:brain/MARKET.md");
});

test("Files: signals group under Hiring and Tech stack by their type; an untyped one stays on Signals; an empty group isn't drawn (GET-1504)", () => {
  const sig = (name: string, type?: string) => ({ id: name, path: `brain/signals/${name}.md`, name, updated_at: ago(0.1), ...(type ? { type } : {}) });
  const parentOf = (g: ReturnType<typeof filesGraph>, id: string) => g.edges.find((e) => e.kind === "member" && e.target === id)?.source;
  const g = filesGraph({
    files: [{ id: "m", path: "brain/MARKET.md", name: "MARKET.md", updated_at: ago(0.1) }],
    folders: [{ key: "signals", label: "Signals", files: [sig("revops-hire", "hiring"), sig("sdr-team", "hiring"), sig("moved-to-hubspot", "tech_stack"), sig("usage-drop"), sig("funding", "funding")] }],
    links: [],
  }, "Acme", NOW, { hideEmpty: true });
  assert.equal(parentOf(g, "folder:signals:hiring"), "folder:signals");
  assert.equal(parentOf(g, "folder:signals:tech_stack"), "folder:signals");
  assert.deepEqual(["Hiring", "Tech stack"], ["folder:signals:hiring", "folder:signals:tech_stack"].map((id) => g.nodes.find((n) => n.id === id)?.label));
  assert.equal(parentOf(g, "file:brain/signals/revops-hire.md"), "folder:signals:hiring");
  assert.equal(parentOf(g, "file:brain/signals/sdr-team.md"), "folder:signals:hiring");
  assert.equal(parentOf(g, "file:brain/signals/moved-to-hubspot.md"), "folder:signals:tech_stack");
  assert.equal(parentOf(g, "file:brain/signals/usage-drop.md"), "folder:signals", "no type: on Signals itself");
  assert.equal(parentOf(g, "file:brain/signals/funding.md"), "folder:signals", "another type: on Signals itself");
  assert.equal(g.nodes.find((n) => n.id === "folder:signals:hiring")?.count, 2);
  assert.equal(g.nodes.find((n) => n.id === "folder:signals:hiring")?.parent, "folder:signals", "the map knows how deep it sits");
  // Only hiring signals: no Tech stack group.
  const one = filesGraph({ files: [], folders: [{ key: "signals", label: "Signals", files: [sig("revops-hire", "hiring")] }], links: [] }, "Acme", NOW, { hideEmpty: true });
  assert.equal(one.nodes.some((n) => n.id === "folder:signals:tech_stack"), false);
  assert.equal(one.nodes.some((n) => n.id === "folder:signals:hiring"), true);
});

test("the learning loops (GET-1602): evidence-born changes are tagged Learning loops, an agent's are tagged Agent", () => {
  const base = { id: "v", file_id: "f", path: "brain/objections/price.md", title: "Price", note: "Accepted", author_kind: "person", author: "Dana", created_at: ago(0.1), added: 2, removed: 0, created: false };
  for (const origin of ["memory", "memory_loop", "feedback", "campaigns"]) {
    const c = { ...base, proposal: { origin, counts: {} } };
    assert.deepEqual([changeSource(c), changeWho(c), isLearningLoop(c)], ["learning", "Learning loops", true], origin);
  }
  const agent = { ...base, proposal: { origin: "agent", counts: {} } };
  assert.deepEqual([changeSource(agent), changeWho(agent), changeWhat(agent), isLearningLoop(agent)], ["agent", "Agent", "Accepted by Dana", false]);
  const tidy = { ...base, proposal: { origin: "tidy", counts: {} } };
  assert.deepEqual([changeSource(tidy), changeWho(tidy)], ["suggestion", "Suggestion"]);
  assert.equal(isLearningLoop({ ...base, proposal: null, note: "Edited" }), false, "a person's edit is not the learning loops");
  assert.equal(isLearningLoop({ kind: "account" }), true, "an account's facts updating is the Context Graph learning");
});
