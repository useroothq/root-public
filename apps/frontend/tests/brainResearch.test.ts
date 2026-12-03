// The research screen (GET-1418): cards, step lines, the graph, the counts and the demo.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  brainCounts, withoutFrontMatter, CARDS, demoFile, demoResearch, DEMO_STEP_AT, elapsed, firstOpen, mapShape, researchCards, researchFinished, researchLive, stepLine, withSuggestions, lastWritten, writtenAt, readableBody, researchPlan, narration, workingOn, cardPages, pickReply, chatTurns, withAnswered, paceReveal, revealOrder, pacedResearch, sectionOf, writtenFinds, isWritten, hidePaths, autoAccept, startsPicked, recogniseCompany, slugOf, trialDaysLeft, paneFile,
} from "../src/lib/brainResearch.ts";
import type { BrainProposal, SetupStep } from "../src/lib/brain.ts";

const step = (id: string, status: SetupStep["status"], proposals = 0): SetupStep => ({ id, label: id, status, note: null, proposals });
const prop = (path: string, extra: Partial<BrainProposal> = {}): BrainProposal => ({
  id: path, path, section: "", item_id: null, kind: "new", title: path, body: null, base_body: null, diff: [], diff_stat: { added: 1, removed: 0 },
  evidence: {}, reason: null, origin: "setup", created_at: "2026-11-18T12:00:00Z", updated_at: "2026-11-18T12:00:00Z", evidence_line: null, ...extra,
});

test("every step lands in exactly one card", () => {
  const ids = CARDS.flatMap((c) => c.steps);
  assert.deepEqual([...ids].sort(), ["company", "competitors", "icp", "keywords", "signals", "stack", "voice"]);
  assert.equal(new Set(ids).size, ids.length);
});

test("a card shows its waiting research suggestions; confirmed once its steps found something and nothing waits", () => {
  const steps = [step("company", "done", 2), step("icp", "running"), step("competitors", "done", 0)];
  const cards = researchCards(steps, [prop("brain/icp/core.md"), prop("brain/personas/cro.md"), prop("brain/VALUE-PROP.md", { origin: "memory" })]);
  assert.deepEqual(cards.map((c) => [c.def.key, c.state, c.items.length]), [["company", "confirmed", 0], ["audience", "review", 2]]);
});

test("a card whose steps are still running is not confirmed, and one that found nothing is not shown", () => {
  assert.deepEqual(researchCards([step("stack", "done", 1), step("keywords", "done"), step("signals", "running")], []), []);
  assert.deepEqual(researchCards([step("keywords", "needs_agent")], []), []);
});

test("step lines: found, nothing new, or the agent's job", () => {
  assert.equal(stepLine(step("company", "done", 3), false), "3 found");
  assert.equal(stepLine(step("voice", "done"), false), "Nothing new");
  assert.equal(stepLine(step("competitors", "pending"), false), "Your agent does this one");
  assert.equal(stepLine(step("competitors", "pending"), true), null);
  assert.equal(stepLine(step("keywords", "needs_agent"), true), "Your agent does this one");
});

test("live and finished", () => {
  assert.equal(researchLive({ run: { id: "r", mode: "server", status: "running", created_at: "", finished_at: null } }), true);
  assert.equal(researchLive({ run: { id: "r", mode: "agent", status: "running", created_at: "", finished_at: null } }), false);
  assert.equal(researchLive({ run: null }), false);
  assert.equal(researchFinished([step("a", "done"), step("b", "needs_agent")]), true);
  assert.equal(researchFinished([step("a", "done"), step("b", "pending")]), false);
  assert.equal(researchFinished([]), false);
});

test("elapsed reads like a stopwatch", () => {
  const t0 = "2026-11-18T12:00:00Z";
  assert.equal(elapsed(t0, Date.parse(t0) + 42_000), "42s");
  assert.equal(elapsed(t0, Date.parse(t0) + 106_000), "1m 46s");
  assert.equal(elapsed(null), null);
});

test("the map grows: a new folder suggestion is a file of its own, a top-file suggestion a dot of that file", () => {
  const row = (path: string, extra = {}) => ({ id: "1", path, name: path.split("/").pop() ?? path, title: "", status: "live", updated_at: null, ...extra });
  const o = withSuggestions({
    files: [row("brain/COMPANY.md"), row("brain/MARKET.md", { id: null })],
    folders: [{ key: "personas", label: "Personas", count: 1, proposed: 0, files: [row("brain/personas/cro.md")] }],
    links: [],
    proposals: [prop("brain/personas/revops.md", { title: "RevOps lead" }), prop("brain/personas/cro.md", { kind: "update" }), prop("brain/MARKET.md", { title: "Hiring a RevOps lead" }), prop("brain/NEW.md", { title: "New" })],
  });
  assert.deepEqual(o.folders[0].files.map((f) => [f.path, f.proposed ?? 0]), [["brain/personas/cro.md", 0], ["brain/personas/revops.md", 1]]);
  assert.deepEqual(o.files.find((f) => f.path === "brain/MARKET.md")?.sections, ["Hiring a RevOps lead"]);
  assert.equal(o.files.some((f) => f.path === "brain/NEW.md" && f.proposed === 1), true);
  assert.notEqual(mapShape(o), mapShape(withSuggestions({ files: [], folders: [], links: [], proposals: [] })));
});

test("counts: the top files there are, each folder's files with new suggestions, and BRAIN.md", () => {
  const row = (path: string) => ({ id: "1", path, name: "a.md", title: "A", status: "live", updated_at: null });
  const c = brainCounts({ files: [row("brain/COMPANY.md")], folders: [{ key: "competitors", label: "Competitors", count: 1, proposed: 1, files: [row("brain/competitors/a.md")] }],
    links: [], proposals: [prop("brain/competitors/b.md"), prop("brain/competitors/b.md", { id: "x" })] });
  assert.deepEqual(c.folders, [{ key: "top", label: "Your brain", count: 1 }, { key: "competitors", label: "Competitors", count: 2 }]);
  assert.equal(c.files, 4);
  assert.deepEqual(brainCounts(undefined), { folders: [], files: 0 });
});

test("the pane opens the newest suggestion, else BRAIN.md", () => {
  assert.equal(firstOpen([prop("brain/a.md", { updated_at: "2026-11-18T10:00:00Z" }), prop("brain/b.md", { updated_at: "2026-11-18T11:00:00Z" })]), "brain/b.md");
  assert.equal(firstOpen([]), "brain/BRAIN.md");
});

test("the demo runs a whole research, a step every few seconds, and accepting makes files", () => {
  const start = demoResearch(0);
  assert.equal(start.setup.steps[0].status, "running");
  assert.equal(start.overview.proposals.length, 0);
  const mid = demoResearch(DEMO_STEP_AT[1] * 1000);
  assert.deepEqual(mid.setup.steps.slice(0, 3).map((s) => s.status), ["done", "done", "running"]);
  assert.equal(mid.overview.proposals.length, 8);
  assert.equal(demoResearch(DEMO_STEP_AT[0] * 1000 - 1).overview.proposals.length, 0, "the first find lands at about 5s");
  const end = demoResearch(60_000, { "demo-company-0": "accept", "demo-company-1": "dismiss" });
  assert.equal(end.setup.run?.status, "done");
  assert.equal(end.overview.proposals.some((p) => p.id.startsWith("demo-company")), false);
  assert.equal(end.overview.files.find((f) => f.path === "brain/MARKET.md")?.id != null, true);
  assert.equal(demoFile("brain/competitors/beacon.md")?.title, "Beacon");
  assert.equal(demoFile("brain/nope.md"), null);
});

test("the pane reads a file without its front matter", () => {
  assert.equal(withoutFrontMatter("---\nsection: personas\ntitle: RevOps leader\n---\n\n# RevOps leader\n\nOwns the CRM."), "# RevOps leader\n\nOwns the CRM.");
  assert.equal(withoutFrontMatter("Plain text"), "Plain text");
  assert.equal(withoutFrontMatter(null), "");
});

test('the right side follows the file the research wrote last; a running step says what it is doing (GET-1463)', () => {
  const steps = [
    { id: 'company', label: 'Research your company', status: 'done', note: null, proposals: 2, at: '2026-11-20T10:00:05Z', files: ['brain/MARKET.md', 'brain/COMPANY.md'] },
    { id: 'icp', label: 'Shape your ICP and personas', status: 'running', note: 'Writing Fleet manager', proposals: 0, at: '2026-11-20T10:00:09Z', files: ['brain/personas/fleet-manager.md'] },
    { id: 'voice', label: 'Learn your voice', status: 'running', note: 'Reading harborline.example', proposals: 0, at: '2026-11-20T10:00:07Z' },
  ] as SetupStep[];
  assert.deepEqual(lastWritten(steps), { path: 'brain/personas/fleet-manager.md', at: '2026-11-20T10:00:09Z' });
  assert.equal(lastWritten([]), null);
  assert.equal(writtenAt(steps)['brain/MARKET.md'], '2026-11-20T10:00:05Z');
  assert.equal(stepLine(steps[2], true), 'Reading harborline.example');
});

test('the pane shows a file once: no front matter, no draft note, no repeated title (GET-1463)', () => {
  const company = '<!-- root:draft -->\n> Draft by Root: written from useroothq.com. Check it, fix anything wrong, and confirm.\n\n# About Root\n\nRoot unifies calls.\n\n## What we do\n- Reads every call.';
  assert.equal(readableBody(company), 'Root unifies calls.\n\n## What we do\n- Reads every call.');
  assert.equal(readableBody('---\ntitle: Gong\n---\n\n# Gong\n\nRevenue intelligence.'), 'Revenue intelligence.');
  assert.equal(readableBody('Just text.'), 'Just text.');
});

test("the file pane follows the research, shows what you picked, and stays shut once you close it (GET-1503)", () => {
  const steps: SetupStep[] = [{ ...step("company", "done", 1), at: "2026-11-23T10:00:00Z", files: ["brain/COMPANY.md"] }];
  const proposals = [prop("brain/icp/core.md")];
  assert.equal(paneFile(null, steps, proposals), "brain/COMPANY.md");
  assert.equal(paneFile(null, [], proposals), "brain/icp/core.md");
  assert.equal(paneFile("brain/VOICE.md", steps, proposals), "brain/VOICE.md");
  assert.equal(paneFile(false, steps, proposals), null);
});

// ── The chat (GET-1504): the left column walks you through the research like a conversation ──────

const at = (s: SetupStep, iso: string): SetupStep => ({ ...s, at: iso });

test("the plan: four milestones, the first not done is active with its own clock, the count says how many are done", () => {
  const t0 = "2026-11-23T10:00:00Z";
  const running = researchPlan([step("company", "running"), step("icp", "pending")], [], t0);
  assert.deepEqual(running.milestones.map((m) => [m.key, m.status]), [["company", "active"], ["audience", "pending"], ["market", "pending"], ["activate", "pending"]]);
  assert.equal(running.done, 0);
  assert.equal(running.milestones[0].since, t0);

  // Company finished and nothing waits; the audience still has a persona to check.
  const steps = [at(step("company", "done", 1), "2026-11-23T10:00:04Z"), at(step("icp", "done", 1), "2026-11-23T10:00:08Z"), step("competitors", "running"), step("voice", "pending")];
  // Its research is done, so the milestone waits on you: no spinner, no clock running on (GET-1504).
  const mid = researchPlan(steps, [prop("brain/personas/cro.md"), prop("brain/VALUE-PROP.md")], t0);
  assert.deepEqual(mid.milestones.map((m) => m.status), ["done", "waiting", "pending", "pending"]);
  assert.equal(mid.milestones[1].since, null);
  assert.equal(mid.done, 1, "the company is added, not asked: a value prop still being told does not hold it");
  const drafting = researchPlan([steps[0], at(step("icp", "running"), "2026-11-23T10:00:08Z")], [], t0);
  assert.equal(drafting.milestones[1].status, "active");
  assert.equal(drafting.milestones[1].since, "2026-11-23T10:00:04Z");

  // Everything finished and decided: the last milestone (Continue) is the active one.
  const all = ["company", "icp", "competitors", "stack", "voice", "keywords", "signals"].map((id) => at(step(id, "done"), "2026-11-23T10:00:20Z"));
  const end = researchPlan(all, [], t0);
  assert.deepEqual(end.milestones.map((m) => m.status), ["done", "done", "done", "active"]);
  assert.equal(end.done, 3);
  assert.equal(researchPlan([], [], t0).done, 0);
});

test("the live line names what is being done right now, turning through the running steps", () => {
  const steps = [{ ...step("company", "running"), note: "Reading acme.example/pricing" }, step("competitors", "running"), step("voice", "pending")];
  assert.equal(narration(steps, 0), "Reading acme.example/pricing");
  assert.equal(narration(steps, 1), "Researching competitors");
  assert.equal(narration(steps, 2), "Reading acme.example/pricing");
  assert.equal(narration([{ ...step("icp", "running"), label: "Shape your ICP and personas" }], 0), "Shaping your ICP and personas");
  assert.equal(narration([step("company", "done")], 0), null);
});

test("the floating card says which part of the Brain is being worked on", () => {
  assert.equal(workingOn([step("company", "done"), step("stack", "running")]), "Stack signal");
  assert.equal(workingOn([step("keywords", "running")]), "Keywords");
  assert.equal(workingOn([step("company", "done")]), null);
});

test("a card's questions: things to check, then things to pick from", () => {
  const card = researchCards([step("icp", "done", 3)], [prop("brain/icp/core.md"), prop("brain/personas/cro.md"), prop("brain/personas/revops.md")])[0];
  assert.deepEqual(cardPages(card).map((p) => [p.kind, p.items.length]), [["review", 1], ["pick", 2]]);
  const company = researchCards([step("company", "done", 1)], [prop("brain/VALUE-PROP.md")])[0];
  assert.deepEqual(cardPages(company), [], "the company is added, not asked");
  const rivals = researchCards([step("competitors", "done", 1)], [prop("brain/competitors/beacon.md")])[0];
  assert.deepEqual(cardPages(rivals).map((p) => p.kind), ["pick"]);
});

test("your reply is what you kept", () => {
  assert.equal(pickReply([], 0), "Looks right.");
  assert.equal(pickReply([], 2), "None of these.");
  assert.equal(pickReply(["Head of Product"], 2), "Head of Product");
  assert.equal(pickReply(["Head of RevOps", "Founder", "AE"], 5), "Head of RevOps · Founder · AE");
  assert.equal(pickReply(["A", "B", "C", "D", "E", "F"], 6), "A · B · C · D · +2 more");
});

test("an answered card's chip carries its summary when there is one", () => {
  const steps = [step("company", "done", 1), step("icp", "done", 2)];
  const t = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), { audience: "CRO" }, { audience: "Audience confirmed · ICP and 1 persona" });
  assert.equal(t.find((x) => x.id === "chip-audience")?.kind === "chip" && (t.find((x) => x.id === "chip-audience") as { text: string }).text, "Audience confirmed · ICP and 1 persona");
});

test("the transcript: intro, your website, then one question at a time; answered ones turn into your reply and a chip", () => {
  const setup = { website: "acme.example", company: "Acme", steps: [step("company", "done", 1), step("icp", "done", 2), step("competitors", "done", 1)] };
  const cards = researchCards(setup.steps, [prop("brain/personas/cro.md"), prop("brain/competitors/beacon.md")]);
  const t = chatTurns(setup, cards, {});
  assert.deepEqual(t.map((x) => x.kind), ["bot", "me", "bot", "plan", "chip", "bot", "ask"]);
  assert.equal(t[1].kind === "me" && t[1].text, "acme.example");
  assert.equal(t[2].kind === "bot" && t[2].text, "Reading acme.example now. I'll narrate what I find as I go.");
  // The company is added, not asked about.
  assert.equal(t[4].kind === "chip" && t[4].text, "Company added · Acme · acme.example");
  // Competitors wait their turn behind the audience question.
  assert.equal(t.filter((x) => x.kind === "ask").length, 1);
  assert.equal(t[6].kind === "ask" && t[6].card.def.key, "audience");
});

test("the transcript ends by pulling the Brain together once everything is finished and answered", () => {
  const steps = ["company", "icp"].map((id) => step(id, "done", 1));
  const t = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), {});
  assert.equal(t.at(-1)?.kind, "end");
  const live = chatTurns({ website: "acme.example", company: "Acme", steps: [step("company", "running")] }, [], {});
  assert.equal(live.some((x) => x.kind === "end"), false);
  // The website couldn't be opened: the chat asks for the right one.
  const bad = chatTurns({ website: "acme.example", company: null, steps: [{ ...step("company", "failed"), reason: "website" }] }, [], {});
  assert.equal(bad.at(-1)?.kind, "fix");
});

test("a card you answered stays in the chat while its step still runs", () => {
  const steps = [step("company", "done", 1), step("icp", "running")];
  const cards = withAnswered(researchCards(steps, []), { audience: "Keep CRO." });
  assert.deepEqual(cards.map((c) => [c.def.key, c.state]), [["company", "confirmed"], ["audience", "confirmed"]]);
  assert.deepEqual(withAnswered([], {}), []);
});

// ── Pacing (GET-1504): the server writes in a burst; the screen tells it one find at a time ─────

test("the reveal queue lets one new find through per gap, in the order they were found", () => {
  const order = ["a", "b", "c"];
  const s0 = { shown: [] as string[], at: 0 };
  const s1 = paceReveal(order, s0, 10_000, 2500);
  assert.deepEqual(s1, { shown: ["a"], at: 10_000 });
  assert.equal(paceReveal(order, s1, 11_000, 2500), s1, "too soon: nothing new, same state");
  const s2 = paceReveal(order, s1, 12_600, 2500);
  assert.deepEqual(s2.shown, ["a", "b"]);
  assert.equal(paceReveal(["a", "b"], s2, 99_000, 2500), s2, "nothing left: same state");
});

test("finds come out oldest first; only the research's own are paced", () => {
  const ps = [prop("brain/b.md", { id: "b", created_at: "2026-11-23T10:00:02Z" }), prop("brain/a.md", { id: "a", created_at: "2026-11-23T10:00:01Z" }), prop("brain/m.md", { id: "m", origin: "memory" })];
  assert.deepEqual(revealOrder(ps), ["a", "b"]);
});

test("the paced view: hidden finds are not shown, and their steps still read as running, writing the next one", () => {
  const steps = [step("company", "done", 1), step("icp", "done", 2)];
  const ps = [prop("brain/VALUE-PROP.md", { id: "v" }), prop("brain/icp/core.md", { id: "i", title: "Ideal customer profile" }), prop("brain/personas/cro.md", { id: "p", title: "CRO" }), prop("brain/x.md", { id: "m", origin: "memory" })];
  const v = pacedResearch(steps, ps, ["v", "i"]);
  assert.deepEqual(v.proposals.map((p) => p.id), ["v", "i", "m"]);
  assert.deepEqual(v.steps.map((s) => [s.id, s.status, s.note]), [["company", "done", null], ["icp", "running", "Writing CRO"]]);
  assert.equal(v.last?.id, "i");
  const all = pacedResearch(steps, ps, ["v", "i", "p"]);
  assert.deepEqual(all.steps.map((s) => s.status), ["done", "done"]);
  assert.equal(all.last?.id, "p");
});

test("a find's section, for the card on the map", () => {
  assert.equal(sectionOf("brain/personas/cro.md"), "Personas");
  assert.equal(sectionOf("brain/VALUE-PROP.md"), "Value prop");
  assert.equal(sectionOf("brain/notes/x.md"), null);
});

test("a question is asked only once its steps have finished (its finds have all been told)", () => {
  const p = [prop("brain/personas/cro.md")];
  const asks = (st: SetupStep["status"]) => {
    const steps = [step("company", "done", 1), step("icp", st, 1)];
    return chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, p), {}).some((t) => t.kind === "ask");
  };
  assert.equal(asks("running"), false);
  assert.equal(asks("done"), true);
});

test("files the research wrote (GET-1425: written, not suggested) are finds too, until you've answered them", () => {
  const steps: SetupStep[] = [{ ...step("company", "done", 2), at: "2026-11-23T10:00:05Z", files: ["brain/COMPANY.md", "brain/personas/cro.md"] }];
  const overview = { files: [{ id: "1", path: "brain/COMPANY.md", name: "COMPANY.md", title: "About Acme", status: "live", updated_at: null }],
    folders: [{ key: "personas", label: "Personas", count: 1, proposed: 0, files: [{ id: "2", path: "brain/personas/cro.md", name: "CRO", title: "CRO", status: "live", updated_at: null }] }],
    proposals: [prop("brain/icp/core.md")] };
  const w = writtenFinds(steps, overview, []);
  assert.deepEqual(w.map((p) => [p.id, p.title, p.origin, p.created_at]), [["file:brain/COMPANY.md", "About Acme", "setup", "2026-11-23T10:00:05Z"], ["file:brain/personas/cro.md", "CRO", "setup", "2026-11-23T10:00:05Z"]]);
  assert.equal(isWritten(w[0]), true);
  assert.equal(isWritten(prop("brain/a.md")), false);
  assert.deepEqual(writtenFinds(steps, overview, ["file:brain/COMPANY.md"]).map((p) => p.path), ["brain/personas/cro.md"]);
  // A file with an open suggestion of its own is asked about through the suggestion.
  assert.deepEqual(writtenFinds([{ ...steps[0], files: ["brain/icp/core.md"] }], overview, []), []);
});

test("the map leaves out the files not told yet", () => {
  const row = (path: string) => ({ id: "1", path, name: path, title: path, status: "live", updated_at: null });
  const o = hidePaths({ files: [row("brain/COMPANY.md"), row("brain/VOICE.md")], folders: [{ key: "personas", label: "Personas", count: 2, proposed: 0, files: [row("brain/personas/a.md"), row("brain/personas/b.md")] }], links: [], proposals: [] },
    new Set(["brain/VOICE.md", "brain/personas/b.md"]));
  assert.deepEqual(o.files.map((f) => [f.path, f.id]), [["brain/COMPANY.md", "1"], ["brain/VOICE.md", null]]);
  assert.deepEqual(o.folders[0].files.map((f) => f.path), ["brain/personas/a.md"]);
});

test("a card answered without your reply (it confirmed itself) shows only its chip, never a reply you didn't give", () => {
  const steps = [step("company", "done", 1)];
  const t = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), {});
  assert.equal(t.some((x) => x.kind === "me" && x.id === "me-company"), false);
  assert.equal(t.some((x) => x.kind === "chip" && x.id === "chip-company"), true);
});

test("questions come in order: a later card waits while an earlier one's steps still run", () => {
  const steps = [step("company", "done", 1), step("icp", "running"), step("competitors", "done", 1)];
  const p = [prop("brain/competitors/beacon.md", { title: "Beacon" })];
  assert.equal(chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, p), {}).some((x) => x.kind === "ask"), false);
  const done = [steps[0], step("icp", "done"), steps[2]];
  const later = chatTurns({ website: "acme.example", company: "Acme", steps: done }, researchCards(done, p), {}).at(-1);
  assert.equal(later?.kind === "ask" && later.card.def.key, "competitors");
});

// ── Round 3 (GET-1504): only ICP, personas and competitors are asked, in a pop-up ───────────────

test("only the ICP, personas and competitors are questions; company, market, value prop and voice are just added", () => {
  assert.deepEqual(CARDS.filter((c) => c.asks).map((c) => c.key), ["audience", "competitors"]);
  const steps = [step("company", "done", 2), step("voice", "done", 1)];
  const cards = researchCards(steps, [prop("brain/VALUE-PROP.md"), prop("brain/VOICE.md")]);
  assert.deepEqual(cards.map((c) => [c.def.key, c.state]), [["company", "confirmed"], ["voice", "confirmed"]]);
  assert.deepEqual(autoAccept([prop("brain/VALUE-PROP.md", { id: "v" }), prop("brain/personas/cro.md", { id: "p" }), prop("brain/MARKET.md", { id: "m", origin: "memory" }), prop("brain/VOICE.md", { id: "file:brain/VOICE.md" })]).map((p) => p.id), ["v"]);
});

test("personas start with the best three picked, the rest to opt into; competitors all start picked", () => {
  const ps = ["a", "b", "c", "d", "e"].map((x, i) => prop(`brain/personas/${x}.md`, { id: x, created_at: `2026-11-23T10:00:0${i}Z` }));
  assert.deepEqual([...startsPicked(ps)].sort(), ["a", "b", "c"]);
  assert.deepEqual([...startsPicked(ps.slice(0, 2))].sort(), ["a", "b"]);
  assert.deepEqual([...startsPicked([prop("brain/competitors/x.md", { id: "x" }), prop("brain/competitors/y.md", { id: "y" })])].sort(), ["x", "y"]);
});

test("a competitor you add is recognised by its website; a bare name asks for the site", () => {
  assert.deepEqual(recogniseCompany("https://www.Beacon.example/pricing"), { domain: "beacon.example", name: "Beacon" });
  assert.deepEqual(recogniseCompany("tally-metrics.example"), { domain: "tally-metrics.example", name: "Tally Metrics" });
  assert.equal(recogniseCompany("Beacon"), null);
  assert.equal(recogniseCompany("  "), null);
  assert.equal(slugOf("Head of RevOps / EMEA"), "head-of-revops-emea");
});

test("the trial's days left, from when it ends", () => {
  const now = Date.parse("2026-11-23T10:00:00Z");
  assert.equal(trialDaysLeft("2026-11-30T10:00:00Z", now), 7);
  assert.equal(trialDaysLeft("2026-11-30T09:00:00Z", now), 7);
  assert.equal(trialDaysLeft("2026-11-22T10:00:00Z", now), 0);
  assert.equal(trialDaysLeft(null, now), null);
});

test("research where every step failed never says the Brain is ready: it says so and offers to run it again (GET-1733)", () => {
  const steps = ["company", "icp", "competitors", "voice"].map((id) => step(id, "failed"));
  const t = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), {});
  const last = t.at(-1);
  assert.equal(last?.kind, "failed");
  assert.equal(t.some((x) => x.kind === "end"), false);
  assert.doesNotMatch(JSON.stringify(t), /is ready/);
});

test("research where some steps failed ends by naming what didn't finish (GET-1733)", () => {
  const steps = [step("company", "done", 3), { ...step("competitors", "failed"), label: "Research competitors" }, step("icp", "done", 2)];
  const last = chatTurns({ website: "acme.example", company: "Acme", steps }, researchCards(steps, []), {}).at(-1);
  assert.equal(last?.kind, "end");
  assert.deepEqual(last?.kind === "end" ? last.missed : null, ["Research competitors"]);
  assert.match(last?.kind === "end" ? last.text : "", /Research competitors/);
  assert.doesNotMatch(last?.kind === "end" ? last.text : "", /is ready/);
});

test("a milestone whose steps all failed is not ticked (GET-1733)", () => {
  const steps = ["company", "icp", "competitors", "voice", "keywords", "stack", "signals"].map((id) => step(id, "failed"));
  const plan = researchPlan(steps, [], "2026-11-23T10:00:00Z");
  assert.equal(plan.done, 0);
  assert.equal(plan.milestones[0].status, "failed");
});
