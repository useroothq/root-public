// What a company already has written down (GET-1518): the links pasted at "Create your Brain", the repo
// it connects, and how the research screen names where a find came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRepo, fromTheirDocs, linkLabel, LINKS_KEY, MAX_LINKS, ownSummary, parseLinks, sourceLabel } from "../src/lib/ownSources.ts";
import { chatTurns, demoFile, demoResearch, DEMO_STEP_AT, researchCards } from "../src/lib/brainResearch.ts";
import type { SetupStep } from "../src/lib/brain.ts";

test("pasted links: one per line or comma, bare domains get https, each once, five at most", () => {
  const r = parseLinks(" https://harborline.notion.site/ICP-1\ndocs.google.com/document/d/Ab1/edit, https://harborline.notion.site/ICP-1\nnot a link\nftp://x.example/a");
  assert.deepEqual(r.links, ["https://harborline.notion.site/ICP-1", "https://docs.google.com/document/d/Ab1/edit"]);
  assert.equal(r.extra, 0);
  const many = parseLinks(Array.from({ length: 7 }, (_, i) => `fernpoint.example/p${i}`).join("\n"));
  assert.equal(many.links.length, MAX_LINKS);
  assert.equal(many.extra, 2);
  assert.deepEqual(parseLinks("").links, []);
});

test("a link is named by what it is", () => {
  assert.equal(linkLabel("https://www.notion.so/harborline/ICP-abc"), "Notion page");
  assert.equal(linkLabel("https://harborline.notion.site/ICP"), "Notion page");
  assert.equal(linkLabel("https://docs.google.com/document/d/x/edit"), "Google Doc");
  assert.equal(linkLabel("https://docs.google.com/presentation/d/x/edit"), "Google Slides");
  assert.equal(linkLabel("https://docs.google.com/spreadsheets/d/x/edit"), "Google Sheet");
  assert.equal(linkLabel("https://www.fernpoint.example/deck"), "fernpoint.example/deck");
});

test("a repo as owner/name, from whatever was pasted", () => {
  assert.equal(cleanRepo("https://github.com/harborline/gtm.git"), "harborline/gtm");
  assert.equal(cleanRepo(" harborline/gtm/ "), "harborline/gtm");
  assert.equal(cleanRepo("harborline"), null);
  assert.equal(cleanRepo(""), null);
});

test("where a find came from: a repo file by its name, a link by what it is, a page by its address", () => {
  assert.equal(sourceLabel("https://github.com/harborline/gtm/blob/main/gtm/icp.md"), "icp.md in harborline/gtm");
  assert.equal(sourceLabel("https://docs.google.com/document/d/x/edit"), "Google Doc");
  assert.equal(sourceLabel("https://www.harborline.example/pricing"), "harborline.example/pricing");
  assert.equal(sourceLabel("https://harborline.example/"), "harborline.example");
});

test("a find drafted from their docs is told apart from one found on the web", () => {
  assert.equal(fromTheirDocs([{ url: "https://github.com/harborline/gtm/blob/main/icp.md" }]), true);
  assert.equal(fromTheirDocs([{ url: "https://harborline.notion.site/ICP" }]), true);
  assert.equal(fromTheirDocs([{ url: "https://fernpoint.example/deck" }], ["https://fernpoint.example/deck"]), true);
  assert.equal(fromTheirDocs([{ url: "https://harborline.example/pricing" }]), false);
  assert.equal(fromTheirDocs(undefined), false);
});

test("what the person handed over, in a few words", () => {
  assert.equal(ownSummary({ repo: "harborline/gtm", links: ["a", "b"] }), "harborline/gtm and 2 links");
  assert.equal(ownSummary({ repo: null, links: ["https://harborline.notion.site/ICP"] }), "a Notion page");
  assert.equal(ownSummary({ repo: "harborline/gtm", links: [] }), "harborline/gtm");
  assert.equal(ownSummary({ repo: null, links: [] }), null);
  assert.equal(ownSummary(undefined), null);
  assert.equal(LINKS_KEY("u1"), "root.firstrun.links:u1");
});

test("the chat says it reads what you wrote down first; without it, the chat is as before", () => {
  const steps: SetupStep[] = [{ id: "company", label: "company", status: "running", note: null, proposals: 0 }];
  const own = chatTurns({ website: "acme.example", company: "Acme", steps, sources: { repo: "acme-example/gtm", links: ["https://acme.notion.site/ICP"] } }, researchCards(steps, []), {});
  const texts = own.map((t) => ("text" in t ? t.text : ""));
  assert.ok(texts.includes("acme.example · acme-example/gtm and 1 link"));
  assert.ok(texts.some((x) => /^Reading what you wrote down first/.test(x)));
  const plain = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), {});
  assert.ok(plain.map((t) => ("text" in t ? t.text : "")).includes("acme.example"));
});

test("the demo with a repo: its ICP, personas and voice cite the repo's files, and the steps say so", () => {
  const own = { repo: "acme-example/gtm", links: ["https://acme.notion.site/Positioning"] };
  const early = demoResearch(1000, {}, undefined, own);
  assert.equal(early.setup.steps[0].note, "Reading your docs: 4 files in acme-example/gtm and 1 link");
  assert.deepEqual(early.setup.sources, own);
  const done = demoResearch((DEMO_STEP_AT.at(-1)! + 1) * 1000, {}, undefined, own);
  const icp = done.overview.proposals.find((p) => p.path === "brain/icp/core.md")!;
  assert.equal(icp.evidence.sources?.[0]?.url, "https://github.com/acme-example/gtm/blob/main/icp.md");
  assert.equal(icp.reason, "From your icp.md");
  const voice = done.overview.proposals.find((p) => p.path === "brain/VOICE.md")!;
  assert.match(String(voice.evidence.sources?.[0]?.url), /voice\.md$/);
  const comp = done.overview.proposals.find((p) => p.path.startsWith("brain/competitors/"))!;
  assert.match(String(comp.evidence.sources?.[0]?.url), /^https:\/\/acme\.example/, "competitors still come from the web");
  assert.match(String(demoFile("brain/icp/core.md", own)?.url), /icp\.md$/);
  // Links only: the ICP cites the first link.
  const linksOnly = demoResearch((DEMO_STEP_AT.at(-1)! + 1) * 1000, {}, undefined, { repo: null, links: ["https://acme.notion.site/ICP"] });
  assert.equal(linksOnly.overview.proposals.find((p) => p.path === "brain/icp/core.md")!.evidence.sources?.[0]?.url, "https://acme.notion.site/ICP");
  // Nothing handed over: the demo is as before.
  const plain = demoResearch((DEMO_STEP_AT.at(-1)! + 1) * 1000);
  assert.match(String(plain.overview.proposals.find((p) => p.path === "brain/icp/core.md")!.evidence.sources?.[0]?.url), /^https:\/\/acme\.example/);
  assert.equal(plain.setup.sources, undefined);
});

// GET-1543: the repo at "Create your Brain" is read, never synced. The folders typed are cleaned the
// same way the server cleans them, and the screen says plainly what will be read.
import { parseFolders, repoReadLine } from "../src/lib/ownSources.ts";

test("folders typed for the repo: comma or newline separated, no leading or trailing slash, never '..', at most five; none is the whole repo", () => {
  assert.deepEqual(parseFolders(" /docs/gtm/ , Playbooks\ndocs/gtm, ../x, / "), ["docs/gtm", "Playbooks"]);
  assert.deepEqual(parseFolders("a,b,c,d,e,f"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(parseFolders(""), []);
});

test("what the screen says a repo connect will read", () => {
  assert.equal(repoReadLine({ files: ["docs/gtm/icp.md", "docs/gtm/voice.md"], found: 9, paths: ["docs/gtm"] }), "2 files in docs/gtm are read. Nothing is written to the repo.");
  assert.equal(repoReadLine({ files: ["icp.md"], found: 1, paths: [] }), "1 file is read. Nothing is written to the repo.");
  assert.equal(repoReadLine({ files: [], found: 0, paths: ["docs"] }), "No markdown in docs. Check the folder, or leave it empty for the whole repo.");
});
