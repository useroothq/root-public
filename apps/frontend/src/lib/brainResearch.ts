// The research screen (GET-1418): onboarding step 2, and /brain/setup. Pancake's layout with Swan's
// brain: on the left the research as it happens (cards to confirm, then the steps); on the right the
// GTM Brain as a graph that grows while it runs, with the open file beside it. Pure, so node --test
// runs it (tests/brainResearch.test.ts). The screen itself is components/brain/BrainResearch.tsx.
import type { BrainFileRow, BrainFolder, BrainOverview, BrainProposal, BrainSetupState, SetupStep } from "@/lib/brain";
import { SECTIONS } from "./brainGraph.ts";
import { DEMO_REPO_FILES, demoRepoUrl, ownSummary, type OwnSources } from "./ownSources.ts";

// ── The cards: what the research found, grouped the way a person checks it ──────────────────────

export type CardKey = "company" | "audience" | "competitors" | "market" | "voice";
/** `asks`: a question for you (GET-1504: the ICP, personas and competitors, the parts worth getting right);
 *  the rest (company, value prop, market, voice) is just added, with an "Added" line as it lands. */
export type CardDef = { key: CardKey; title: string; confirmed: string; steps: string[]; match: (path: string) => boolean; asks: boolean };

/** Where each step's suggestions land on the brain's layout (GET-1416: top files, four folders), as cards. */
export const CARDS: CardDef[] = [
  { key: "company", title: "Company", confirmed: "Company added", steps: ["company"], asks: false,
    match: (p) => p === "brain/COMPANY.md" || p === "brain/VALUE-PROP.md" || p === "brain/HOW-WE-SELL.md" },
  { key: "audience", title: "ICP & personas", confirmed: "Audience confirmed", steps: ["icp"], asks: true,
    match: (p) => p.startsWith("brain/icp/") || p.startsWith("brain/personas/") },
  { key: "competitors", title: "Competitors", confirmed: "Competitors confirmed", steps: ["competitors"], asks: true,
    match: (p) => p.startsWith("brain/competitors/") },
  { key: "market", title: "Market", confirmed: "Market added", steps: ["stack", "keywords", "signals"], asks: false,
    // Signals were split out of MARKET.md into a folder of their own (GET-1472).
    match: (p) => p === "brain/MARKET.md" || p.startsWith("brain/signals/") },
  { key: "voice", title: "Voice", confirmed: "Voice added", steps: ["voice"], asks: false,
    match: (p) => p === "brain/VOICE.md" },
];

export type CardState = { def: CardDef; items: BrainProposal[]; state: "review" | "confirmed"; found: number };

const FINISHED = new Set(["done", "skipped", "needs_agent", "failed"]);

/**
 * The cards to show, in step order: one with suggestions waiting is "review"; one whose steps are
 * finished, that found something and has nothing left waiting is "confirmed". A card with nothing yet
 * is not shown. Only the research's own suggestions (origin setup) are cards. Pure.
 */
export function researchCards(steps: SetupStep[], proposals: BrainProposal[]): CardState[] {
  const by = new Map(steps.map((s) => [s.id, s]));
  const out: CardState[] = [];
  for (const def of CARDS) {
    const items = proposals.filter((p) => p.origin === "setup" && def.match(p.path));
    const mine = def.steps.map((id) => by.get(id)).filter(Boolean) as SetupStep[];
    const found = mine.reduce((n, s) => n + (s.proposals ?? 0), 0);
    const finished = mine.length > 0 && mine.every((s) => FINISHED.has(s.status));
    // A card that doesn't ask is added once its steps finish (its suggestions are accepted for you).
    if (!def.asks) { if (finished && (found > 0 || items.length > 0)) out.push({ def, items: [], state: "confirmed", found: Math.max(found, items.length) }); continue; }
    if (items.length) out.push({ def, items, state: "review", found });
    else if (found > 0 && finished) out.push({ def, items: [], state: "confirmed", found });
  }
  return out;
}

/** The line under a step, or null: what it found, or why it waits. Pure. */
export function stepLine(step: SetupStep, webSearch: boolean): string | null {
  if (step.status === "needs_agent") return "Your agent does this one";
  if (step.status === "failed") return step.note ?? "Didn't finish";
  // What a running step is doing right now ("Reading acme.com", "Writing Fleet manager"), GET-1463.
  if (step.status === "running") return step.note;
  if (step.status === "done") return step.proposals > 0 ? `${step.proposals} found` : "Nothing new";
  if (step.status === "pending" && !webSearch && ["competitors", "stack", "keywords"].includes(step.id)) return "Your agent does this one";
  return null;
}

/** The research is still going on the server. Pure. */
export const researchLive = (st: Pick<BrainSetupState, "run"> | null | undefined) =>
  !!st?.run && st.run.mode === "server" && ["queued", "running", "waiting"].includes(st.run.status);

/** Every step has finished (done, skipped, left for the agent, or failed). Pure. */
export const researchFinished = (steps: SetupStep[]) => steps.length > 0 && steps.every((s) => FINISHED.has(s.status));

/** "1m 46s". Pure. */
export function elapsed(fromIso: string | null | undefined, to: number = Date.now()): string | null {
  const from = fromIso ? Date.parse(fromIso) : NaN;
  if (!Number.isFinite(from)) return null;
  const s = Math.max(0, Math.round((to - from) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// ── The graph: the Brain's own map (BrainMap), with the research's suggestions grown in ──────────

/** A folder key from a path ("brain/personas/a.md" -> "personas"); "" for a top file. Pure. */
export const folderOfPath = (path: string) => (path.split("/").length > 2 ? path.split("/")[1] : "");

type TopFile = BrainFileRow & { sections?: string[] };

/**
 * The overview the map draws while research runs: each NEW suggestion in a folder as a file of its
 * own (waiting), and each suggestion to a top file as a dot of that file (its title as a section),
 * so the graph grows as the research finds things. Pure.
 */
export function withSuggestions(overview: Pick<BrainOverview, "files" | "folders" | "links" | "proposals"> | null | undefined):
  { files: TopFile[]; folders: BrainFolder[]; links: { from: string; to: string }[] } {
  const proposals = overview?.proposals ?? [];
  const files: TopFile[] = (overview?.files ?? []).map((f) => {
    const mine = proposals.filter((p) => p.path === f.path);
    return mine.length ? { ...(f as TopFile), proposed: Math.max(f.proposed ?? 0, mine.length), sections: [...((f as TopFile).sections ?? []), ...mine.map((p) => p.title)] } : (f as TopFile);
  });
  for (const p of proposals) {
    if (folderOfPath(p.path) || files.some((f) => f.path === p.path)) continue;
    files.push({ id: null, path: p.path, name: p.path.split("/").pop() ?? p.path, title: p.title, status: "proposed", updated_at: p.updated_at, proposed: 1, sections: [p.title] });
  }
  const folders = (overview?.folders ?? []).map((f) => {
    const news = proposals.filter((p) => p.kind === "new" && folderOfPath(p.path) === f.key && !f.files.some((x) => x.path === p.path));
    const seen = new Set<string>();
    const extra: BrainFileRow[] = [];
    for (const p of news) if (!seen.has(p.path)) { seen.add(p.path); extra.push({ id: null, path: p.path, name: p.title || fileName(p.path), title: p.title, status: "proposed", updated_at: p.updated_at, proposed: 1 }); }
    return extra.length ? { ...f, files: [...f.files, ...extra], proposed: Math.max(f.proposed, extra.length) } : f;
  });
  return { files, folders, links: overview?.links ?? [] };
}

/** What the map holds, as a string: the screen redraws only when this changes, not on every poll. Pure. */
export function mapShape(o: ReturnType<typeof withSuggestions>): string {
  return JSON.stringify([o.files.map((f) => [f.path, f.proposed ?? 0, f.sections?.length ?? 0]), o.folders.map((f) => [f.key, f.files.map((x) => x.path)]), o.links.length]);
}

/** The name a dot shows: a file's title, else its name without .md. Pure. */
export function fileName(path: string, title?: string | null): string {
  if (title) return title;
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** The bottom bar: the top files there are, each folder's files (new suggestions counted in), and the total with BRAIN.md. Pure. */
export function brainCounts(overview: Pick<BrainOverview, "files" | "folders" | "links" | "proposals"> | null | undefined): { folders: { key: string; label: string; count: number }[]; files: number } {
  if (!overview) return { folders: [], files: 0 };
  const o = withSuggestions(overview);
  const top = o.files.filter((f) => f.id || f.proposed).length;
  const folders = [{ key: "top", label: "Your brain", count: top }, ...o.folders.filter((f) => f.key !== "people").map((f) => ({ key: f.key, label: f.label, count: f.files.length }))];
  return { folders, files: folders.reduce((n, f) => n + f.count, 0) + 1 };
}

/** Which file the right pane opens first: the newest suggestion's, else BRAIN.md. Pure. */
/**
 * The file the research wrote last (GET-1463), with when: the right side follows it as the research
 * writes, so you see each file as it fills in. Null before anything is written. Pure.
 */
export function lastWritten(steps: SetupStep[]): { path: string; at: string } | null {
  let best: { path: string; at: string } | null = null;
  for (const s of steps) {
    const path = s.files?.[s.files.length - 1];
    if (path && s.at && (!best || s.at > best.at)) best = { path, at: s.at };
  }
  return best;
}

/** Every file the research wrote, with when its step last changed: a newer time means read it again. Pure. */
export function writtenAt(steps: SetupStep[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of steps) for (const p of s.files ?? []) if (s.at && (!out[p] || s.at > out[p])) out[p] = s.at;
  return out;
}

/** Which file the pane shows (GET-1503). `pick` is a path you opened, null to follow the file the research
 *  is writing (else the newest suggestion), or false once you closed it: then no pane until you pick again. Pure. */
export function paneFile(pick: string | null | false, steps: SetupStep[], proposals: BrainProposal[]): string | null {
  if (pick === false) return null;
  return pick ?? lastWritten(steps)?.path ?? firstOpen(proposals);
}

export function firstOpen(proposals: BrainProposal[]): string {
  const newest = [...proposals].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
  return newest?.path ?? "brain/BRAIN.md";
}

// ── The demo: /welcome?preview=1 runs a whole research with nothing real behind it ─────────────

const DEMO_STEPS: [id: string, label: string][] = [
  ["company", "Research your company"], ["icp", "Shape your ICP and personas"], ["competitors", "Research competitors"],
  ["stack", "Check hiring and tech stack"], ["voice", "Learn your voice"], ["keywords", "Propose keywords"], ["signals", "Configure buying signals"],
];
const SRC = (path: string) => ({ sources: [{ title: "acme.example", url: `https://acme.example${path}` }] });
/** A demo persona file: its fields as sections, the way the research writes them. */
const persona = (role: string, titles: string[], problems: string[], how: string, words: string[]) =>
  `## Role\n\n${role}\n\n## Titles\n\n${titles.map((t) => `- ${t}`).join("\n")}\n\n## Problems\n\n${problems.map((t) => `- ${t}`).join("\n")}\n\n## How they buy\n\n${how}\n\n## In their words\n\n${words.map((t) => `- "${t}"`).join("\n")}`;
/** A demo competitor file: what they do, where they're strong and weak, how we win. */
const rival = (what: string, strong: string[], weak: string[], win: string) =>
  `${what}\n\n## Where they're strong\n\n${strong.map((t) => `- ${t}`).join("\n")}\n\n## Where they're weak\n\n${weak.map((t) => `- ${t}`).join("\n")}\n\n## How we win\n\n${win}`;
const DEMO_FINDS: Record<string, { path: string; title: string; body: string; src: string; type?: string }[]> = {
  company: [
    { path: "brain/MARKET.md", title: "Market profile", body: "Acme sells usage analytics to product teams at B2B software companies. Buyers are moving from dashboards to answers in their own tools.", src: "/" },
    { path: "brain/VALUE-PROP.md", title: "See what users do, not what they click", body: "Usage tied to accounts, so sales and success see who is getting value.", src: "/product" },
  ],
  // The ICP, personas and competitors as whole files, in the shapes the live research writes them
  // (packages/core/src/brain/setup.mjs): the pop-ups show one line of each (GET-1533).
  icp: [
    { path: "brain/icp/core.md", title: "Ideal customer profile", src: "/customers",
      body: "**Best fit:** B2B SaaS with 50 to 500 people, product-led with a sales team on HubSpot or Salesforce. Usage data lives in the product, not the CRM.\n\n**Buying path:** The Head of Product or RevOps finds it; the CRO signs once sales sees the account views.\n\n**Not a fit:** Agencies, and teams under 20 people with no CRM." },
    { path: "brain/personas/head-of-product.md", title: "Head of Product", src: "/customers",
      body: persona("VP-level owner of the roadmap and adoption across the product.", ["VP Product", "Head of Product", "Director of Product"],
        ["Can't see which accounts use which features without asking the data team.", "Roadmap debates run on anecdotes, not usage."], "Trials it with one squad, then brings in RevOps.", ["adoption by account", "who actually uses it"]) },
    { path: "brain/personas/revops-lead.md", title: "RevOps lead", src: "/pricing",
      body: persona("Owns the CRM, the sales tools and pipeline reporting.", ["Head of RevOps", "Revenue Operations Manager"],
        ["Product usage isn't in the CRM, so reps call the wrong accounts.", "Every new tool needs another integration to maintain."], "Runs a two-week trial and checks the HubSpot sync first.", ["single source of truth", "no more spreadsheets"]) },
    { path: "brain/personas/head-of-cs.md", title: "Head of Customer Success", src: "/customers",
      body: persona("Owns renewals and expansion for the installed base.", ["VP Customer Success", "Head of CS"],
        ["Finds out an account stopped using the product only when it churns.", "Health scores are guesses built from support tickets."], "Buys with RevOps, on a renewal-risk business case.", ["at-risk accounts", "early warning"]) },
    { path: "brain/personas/data-lead.md", title: "Data lead", src: "/blog",
      body: persona("Runs the analytics team that every other team asks for reports.", ["Head of Data", "Analytics Lead"],
        ["Builds the same usage report by hand for every team, every month."], "Evaluates the data model and the warehouse export.", ["self-serve", "one definition of active"]) },
    { path: "brain/personas/founder.md", title: "Founder at a seed-stage startup", src: "/pricing",
      body: persona("Still runs sales themselves, with one or two reps.", ["Founder", "CEO"],
        ["Doesn't know which trial users to call this week."], "Signs up alone and pays by card.", ["who's hot", "save me time"]) },
  ],
  competitors: [
    { path: "brain/competitors/beacon.md", title: "Beacon", src: "/compare/beacon",
      body: rival("Beacon is event analytics for product teams at mid-size software companies.", ["Deep funnels and retention charts", "Loved by product managers"],
        ["No account-level view", "Sales never opens it"], "We tie usage to accounts, so sales and success act on it, not only product.") },
    { path: "brain/competitors/tally-metrics.md", title: "Tally Metrics", src: "/compare/tally",
      body: rival("Tally Metrics sells cheap self-serve dashboards to small teams.", ["Price", "Fast setup"],
        ["Stops at charts", "Nothing reaches the CRM"], "We win when sales needs the data too, not only a dashboard.") },
    { path: "brain/competitors/lantern.md", title: "Lantern", src: "/compare/lantern",
      body: rival("Lantern is session replay that added product analytics last year.", ["Replays designers love", "Easy snippet install"],
        ["Thin on accounts", "Analytics is an add-on"], "We answer which accounts are healthy; they show what one user clicked.") },
  ],
  // Signals, each with its type like the research writes them (fields.type): the map groups them (GET-1504).
  stack: [
    { path: "brain/signals/hiring-a-revops-lead.md", title: "Hiring a RevOps lead", body: "A new RevOps hire usually means a CRM clean-up and a tools review.", src: "/blog", type: "hiring" },
    { path: "brain/signals/moving-to-salesforce.md", title: "Moving to Salesforce", body: "Teams switching CRMs rebuild their reports, and ask where usage data should live.", src: "/customers", type: "tech_stack" },
    { path: "brain/signals/hiring-csms.md", title: "Hiring customer success managers", body: "A growing CS team needs to see which accounts are drifting.", src: "/customers", type: "hiring" },
    { path: "brain/signals/buying-a-data-warehouse.md", title: "Buying a data warehouse", body: "Snowflake or BigQuery on the job posts: they want usage data in one place.", src: "/blog", type: "tech_stack" },
  ],
  voice: [{ path: "brain/VOICE.md", title: "Plain and specific", body: "Short sentences. Numbers over adjectives. Never 'revolutionary'.", src: "/" }],
  keywords: [
    { path: "brain/MARKET.md", title: "product usage in CRM", body: "Searched by RevOps and sales leaders.", src: "/blog" },
    { path: "brain/MARKET.md", title: "account-level product analytics", body: "Precise: the posts that use it are about the problem Acme solves.", src: "/blog" },
    { path: "brain/MARKET.md", title: "Beacon alternative", body: "People leaving Beacon ask for this by name.", src: "/compare/beacon" },
  ],
  signals: [{ path: "brain/signals/usage-drop-before-renewal.md", title: "Usage drop before renewal", body: "An account that stops using the product two months before renewal.", src: "/customers" }],
};
const DEMO_FOLDERS: [key: string, label: string][] = [["icp", "ICP"], ["personas", "Personas"], ["competitors", "Competitors"], ["objections", "Objections"], ["signals", "Signals"]];
const DEMO_TOP: [path: string, name: string, title: string][] = [
  ["brain/COMPANY.md", "COMPANY.md", "Company"], ["brain/VALUE-PROP.md", "VALUE-PROP.md", "Value prop"], ["brain/HOW-WE-SELL.md", "HOW-WE-SELL.md", "How we sell"],
  ["brain/VOICE.md", "VOICE.md", "Voice"], ["brain/MARKET.md", "MARKET.md", "Market"],
];
/** What the running demo step says it is doing, like the worker's notes ("Reading acme.com"). */
const DEMO_DOING: Record<string, string> = {
  company: "Reading acme.example and its pricing page", icp: "Checking who Acme's customer stories are about", competitors: "Reading beacon.example to compare",
  stack: "Checking Acme's open roles", voice: "Reading the blog for how Acme writes", keywords: "Testing 'product usage in CRM' for precision", signals: "Matching signals to your ICP",
};
/** When each demo step finishes, in seconds: the first find at about 5s, then the rest in a burst, as
 *  the server runs them (GET-1463). The screen tells them one at a time (REVEAL_GAP_MS), so the whole
 *  walk-through takes about two minutes with your answers. */
export const DEMO_STEP_AT = [5, 9, 11, 13, 15, 17, 19];

/**
 * The research as it stands `ms` into the demo: steps finish one every DEMO_STEP_SECONDS, each adding
 * its finds as suggestions; `decided` holds the ids already accepted (now files) or dismissed. Pure.
 */
export function demoResearch(ms: number, decided: Record<string, "accept" | "dismiss"> = {}, startedAt = "2026-11-18T12:00:00.000Z",
  /** What was handed over at "Create your Brain" (GET-1518): the steps start from it and cite it. */
  own?: OwnSources | null):
  { setup: BrainSetupState; overview: BrainOverview } {
  const doneCount = DEMO_STEP_AT.filter((sec) => ms >= sec * 1000).length;
  const at = (i: number) => new Date(Date.parse(startedAt) + DEMO_STEP_AT[i] * 1000).toISOString();
  const doing = demoDoing(own);
  const steps: SetupStep[] = DEMO_STEPS.map(([id, label], i) => ({
    id, label, note: i === doneCount ? doing[id] ?? null : null, proposals: i < doneCount ? DEMO_FINDS[id].length : 0,
    status: i < doneCount ? "done" : i === doneCount ? "running" : "pending", ...(i < doneCount ? { at: at(i) } : {}),
  }));
  const found = DEMO_STEPS.slice(0, doneCount).flatMap(([id], i) => DEMO_FINDS[id].map((f, j) => ({ ...f, id: `demo-${id}-${j}`, at: new Date(Date.parse(at(i)) + j).toISOString() })));
  const proposals: BrainProposal[] = found.filter((f) => !decided[f.id]).map((f) => ({
    id: f.id, path: f.path, section: folderOfPath(f.path), item_id: null, kind: "new", title: f.title, body: f.body, base_body: null,
    diff: [], diff_stat: { added: 1, removed: 0 }, ...demoCite(f.path, f.src, own), origin: "setup", created_at: f.at, updated_at: f.at, evidence_line: null,
  }));
  const kept = found.filter((f) => decided[f.id] === "accept");
  const files: BrainFileRow[] = DEMO_TOP.map(([path, name, title]) => {
    const k = kept.filter((f) => f.path === path);
    return { id: k.length ? `demo-${name}` : null, path, name, title, status: "live", updated_at: k[k.length - 1]?.at ?? null, ...(k.length ? { sections: k.map((f) => f.title) } : {}) } as BrainFileRow;
  });
  const folders: BrainFolder[] = DEMO_FOLDERS.map(([key, label]) => {
    const files: BrainFileRow[] = [...new Map(kept.filter((f) => folderOfPath(f.path) === key).map((f) => [f.path, f])).values()]
      .map((f) => ({ id: f.id, path: f.path, name: f.title, title: f.title, status: "live", updated_at: f.at, ...(f.type ? { type: f.type } : {}) }));
    // A signal still a suggestion is listed with its type, as the server's tree does (GET-1504).
    if (key === "signals") for (const f of found) if (!decided[f.id] && folderOfPath(f.path) === key && !files.some((x) => x.path === f.path))
      files.push({ id: null, path: f.path, name: f.title, title: f.title, status: "hypothesis", updated_at: f.at, proposed: 1, pending: true, ...(f.type ? { type: f.type } : {}) });
    const proposed = proposals.filter((p) => folderOfPath(p.path) === key).length;
    return { key, label, count: files.length, proposed, files };
  });
  const finished = doneCount >= DEMO_STEPS.length;
  return {
    setup: { run: { id: "demo", mode: "server", status: finished ? "done" : "running", created_at: startedAt, finished_at: finished ? at(DEMO_STEPS.length - 1) : null },
      steps, website: "acme.example", company: "Acme", ai_source: "credits", web_search: true, ...(own && ownSummary(own) ? { sources: own } : {}),
      rights: { read: true, propose: true, decide: true, write: true } },
    overview: { files, folders, links: [], root: "brain/BRAIN.md", personal: null, proposals, proposed: proposals.length, recent: [], rights: { read: true, propose: true, decide: true, write: true } },
  };
}

/** The demo's repo file (or first link) a find drafts from, by where it lands; null when the web is its source. */
function demoOwnDoc(path: string, own: OwnSources | null | undefined): { url: string; title: string } | null {
  if (!own || !ownSummary(own)) return null;
  const file = path.startsWith("brain/icp/") ? "icp.md" : path.startsWith("brain/personas/") ? "personas.md"
    : path === "brain/VOICE.md" ? "voice.md" : path === "brain/VALUE-PROP.md" ? "messaging.md" : null;
  if (!file) return null;
  if (own.repo && DEMO_REPO_FILES.includes(file)) return { url: demoRepoUrl(own.repo, file), title: file };
  return own.links[0] ? { url: own.links[0], title: "your doc" } : null;
}

/** A demo find's source and reason: their own doc when it covers it ("From your icp.md"), else the website. */
function demoCite(path: string, src: string, own: OwnSources | null | undefined): Pick<BrainProposal, "evidence" | "reason"> {
  const doc = demoOwnDoc(path, own);
  return doc ? { evidence: { sources: [{ title: doc.title, url: doc.url }] }, reason: `From ${doc.title === "your doc" ? doc.title : `your ${doc.title}`}` } : { evidence: SRC(src), reason: null };
}

/** What each running demo step says, starting from their docs when there are some. */
function demoDoing(own: OwnSources | null | undefined): Record<string, string> {
  const what = ownSummary(own);
  if (!own || !what) return DEMO_DOING;
  const files = own.repo ? `${DEMO_REPO_FILES.length} files in ${own.repo}${own.links.length ? ` and ${own.links.length === 1 ? "1 link" : `${own.links.length} links`}` : ""}` : what;
  const from = (file: string) => (own.repo ? `Starting from your ${file}` : "Starting from your doc");
  return { ...DEMO_DOING, company: `Reading your docs: ${files}`, icp: from("icp.md"), voice: from("voice.md") };
}

/** A demo file's text by path, for the right pane. Pure. */
export function demoFile(path: string, own?: OwnSources | null): { title: string; body: string; url: string } | null {
  for (const finds of Object.values(DEMO_FINDS)) {
    const f = finds.find((x) => x.path === path);
    if (f) return { title: f.title, body: f.body, url: demoOwnDoc(path, own)?.url ?? `https://acme.example${f.src}` };
  }
  return path === "brain/BRAIN.md"
    ? { title: "BRAIN.md", body: "Read this file first, always. Then only what the task needs: the ICP and personas for finding accounts, messaging and voice for writing, competitors before a call.", url: "https://acme.example" }
    : null;
}

/** A file's text without its front matter (the --- block at the top), for reading. Pure. */
/**
 * A file's text as the research pane shows it (GET-1463): no front matter, no "<!-- root:draft -->" note
 * with its "Draft by Root" line, and no leading "# Title" (the pane shows the title above it). Pure.
 */
export function readableBody(text: string | null | undefined): string {
  return withoutFrontMatter(text)
    .replace(/^<!--\s*root:draft\s*-->\s*\n?/, "")
    .replace(/^>\s*Draft by Root[^\n]*\n+/, "")
    .replace(/^#\s+[^\n]*\n+/, "")
    .trim();
}

export function withoutFrontMatter(text: string | null | undefined): string {
  const t = String(text ?? "");
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(t);
  return (m ? t.slice(m[0].length) : t).trim();
}

// ── The chat (GET-1504): the left column walks you through the research the way a person would ──
// An intro, your website as your message, a plan with four milestones, one live line saying what it
// is doing, then one question at a time. Answering posts your reply and a chip; the next question
// follows. Every answer is an accept or dismiss of the research's own suggestions (the `decide` path).

export type MilestoneKey = "company" | "audience" | "market" | "activate";
/** "waiting": its research is done and it waits on your answer (no spinner, no clock). */
export type Milestone = { key: MilestoneKey; label: string; status: "done" | "active" | "waiting" | "pending" | "failed"; since: string | null };
const MILESTONES: { key: MilestoneKey; label: string; cards: CardKey[] }[] = [
  { key: "company", label: "Read your company", cards: ["company"] },
  { key: "audience", label: "Confirm ICP & buyer personas", cards: ["audience"] },
  { key: "market", label: "Confirm your competitors", cards: ["competitors", "market", "voice"] },
  { key: "activate", label: "Review and activate", cards: [] },
];

/**
 * The plan card: a milestone is done when its steps have all finished and none of its suggestions
 * wait; the first one not done is active, its clock running from when the milestone before it last
 * moved (else the run's start). "Review and activate" is yours to finish (Continue), so the count
 * tops out at 3 of 4 on this screen. Pure.
 */
export function researchPlan(steps: SetupStep[], proposals: BrainProposal[], startedAt: string | null | undefined): { milestones: Milestone[]; done: number } {
  const by = new Map(steps.map((s) => [s.id, s]));
  const stepsOf = (cards: CardKey[]) => CARDS.filter((c) => cards.includes(c.key)).flatMap((c) => c.steps).map((id) => by.get(id)).filter(Boolean) as SetupStep[];
  const researched = MILESTONES.map((m) => { const mine = stepsOf(m.cards); return mine.length > 0 && mine.every((s) => FINISHED.has(s.status)); });
  // Only a question holds a milestone: what is just added never waits on you.
  const asked = MILESTONES.map((m) => proposals.some((p) => p.origin === "setup" && CARDS.some((c) => c.asks && m.cards.includes(c.key) && c.match(p.path))));
  const failedAll = MILESTONES.map((m) => { const mine = stepsOf(m.cards); return mine.length > 0 && mine.every((s) => s.status === "failed"); });
  const isDone = MILESTONES.map((_, i) => researched[i] && !asked[i] && !failedAll[i]);
  const active = isDone.findIndex((d, i) => !d && !failedAll[i]);
  const milestones = MILESTONES.map((m, i): Milestone => {
    // Every step of it failed: it is not done, it failed (GET-1733), and it never holds the plan up.
    const allFailed = stepsOf(m.cards).length > 0 && stepsOf(m.cards).every((s) => s.status === "failed");
    const status = allFailed ? "failed" : isDone[i] ? "done" : i !== active ? "pending" : researched[i] ? "waiting" : "active";
    let since: string | null = null;
    if (status === "active") {
      const before = stepsOf(MILESTONES.slice(0, i).flatMap((x) => x.cards)).map((s) => s.at).filter(Boolean) as string[];
      since = before.sort().at(-1) ?? startedAt ?? null;
    }
    return { key: m.key, label: m.label, status, since };
  });
  return { milestones, done: isDone.filter(Boolean).length };
}

const STEP_DOING: Record<string, string> = {
  company: "Reading your website", icp: "Shaping your ICP and personas", competitors: "Researching competitors",
  stack: "Checking hiring and tech stack", voice: "Learning your voice", keywords: "Proposing keywords", signals: "Configuring buying signals",
};
const STEP_CATEGORY: Record<string, string> = {
  company: "Company", icp: "ICP & personas", competitors: "Competitors", stack: "Stack signal", voice: "Voice", keywords: "Keywords", signals: "Buying signals",
};
/** "Learn your voice" -> "Learning your voice". */
const doing = (label: string) => label.replace(/^(\w+)/, (w) => (w.endsWith("e") ? w.slice(0, -1) : w) + "ing");

/**
 * The one live line: what a running step says it is doing ("Reading acme.com/pricing"), else what the
 * step is ("Researching competitors"). With several running it turns through them, one per `tick`.
 * Null when nothing runs. Pure.
 */
export function narration(steps: SetupStep[], tick: number): string | null {
  const running = steps.filter((s) => s.status === "running" || s.status === "waiting");
  if (!running.length) return null;
  const s = running[Math.abs(tick) % running.length];
  return s.note || STEP_DOING[s.id] || doing(s.label);
}

/** The part of the Brain being worked on right now, for the card floating on the map. Pure. */
export function workingOn(steps: SetupStep[]): string | null {
  const s = steps.find((x) => x.status === "running" || x.status === "waiting");
  return s ? STEP_CATEGORY[s.id] ?? s.label : null;
}

export type CardPage = { kind: "review" | "pick"; title: string; items: BrainProposal[] };
const PICKED = (path: string) => path.startsWith("brain/personas/") || path.startsWith("brain/competitors/") || path === "brain/MARKET.md";
const PICK_TITLE: Partial<Record<CardKey, string>> = { audience: "Buyer personas", competitors: "Competitors", market: "Signals and keywords" };
const REVIEW_TITLE: Partial<Record<CardKey, string>> = { audience: "Ideal customer" };

/** A card as questions: the things to check ("Looks right"), then the things to pick from ("Use selected"). Pure. */
export function cardPages(card: CardState): CardPage[] {
  const review = card.items.filter((p) => !PICKED(p.path));
  const pick = card.items.filter((p) => PICKED(p.path));
  const out: CardPage[] = [];
  if (review.length) out.push({ kind: "review", title: REVIEW_TITLE[card.def.key] ?? card.def.title, items: review });
  if (pick.length) out.push({ kind: "pick", title: PICK_TITLE[card.def.key] ?? card.def.title, items: pick });
  return out;
}

/** Your reply after picking, the picks themselves ("Head of RevOps · Founder · AE"); "Looks right." when there was nothing to pick. Pure. */
export function pickReply(kept: string[], total: number): string {
  if (!total) return "Looks right.";
  if (!kept.length) return "None of these.";
  return (kept.length > 5 ? [...kept.slice(0, 4), `+${kept.length - 4} more`] : kept).join(" · ");
}

const ASK: Record<CardKey, (company: string) => string> = {
  company: (c) => `Here's what I found about ${c}. Does this look right?`,
  audience: () => "Your ICP and buyer personas are drafted. This is the part worth getting right, so check them with me.",
  competitors: () => "Here are the competitors I found. Keep the ones you run into, or add one I missed.",
  market: () => "A few market signals and keywords worth watching. Keep the useful ones.",
  voice: () => "And here's how you sound. Does this look right?",
};

export type ChatTurn =
  | { kind: "bot"; id: string; text: string }
  | { kind: "me"; id: string; text: string }
  | { kind: "plan"; id: string }
  | { kind: "chip"; id: string; text: string }
  | { kind: "ask"; id: string; card: CardState }
  | { kind: "fix"; id: string }
  | { kind: "end"; id: string; text: string; missed: string[] }
  /** Every step failed: nothing was researched, so nothing is ready (GET-1733). */
  | { kind: "failed"; id: string; text: string };

/** "a", "a and b", "a, b and c". Pure. */
const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * The conversation so far. Cards come in research order, one question at a time: a card you've
 * answered is the question, your reply (`answers`) and a chip (just the chip if it confirmed itself); the first one
 * waiting on you is the open question, and the rest wait behind it. Once every step has finished and
 * nothing waits, it pulls the Brain together. Pure.
 */
export function chatTurns(setup: Pick<BrainSetupState, "website" | "company" | "steps" | "sources">, cards: CardState[], answers: Partial<Record<CardKey, string>>,
  /** The summary on an answered card's chip ("Audience confirmed · ICP and 3 personas"), else its plain label. */
  notes: Partial<Record<CardKey, string>> = {}): ChatTurn[] {
  const site = setup.website ?? "your website";
  const company = setup.company || "your company";
  const own = ownSummary(setup.sources);
  const t: ChatTurn[] = [
    { kind: "bot", id: "intro", text: "Start with your website. I'll read it and build your GTM Brain from what I find." },
    // What they already wrote down rides with the website (GET-1518).
    { kind: "me", id: "site", text: own ? `${site} · ${own}` : site },
  ];
  if (setup.steps.some((s) => s.id === "company" && s.status === "failed" && s.reason === "website")) return [...t, { kind: "fix", id: "fix" }];
  t.push({ kind: "bot", id: "reading", text: own ? `Reading what you wrote down first, then ${site}. Where your docs already say it, I'll use your words. I'll narrate what I find as I go.` : `Reading ${site} now. I'll narrate what I find as I go.` }, { kind: "plan", id: "plan" });
  const finished = (key: CardKey) => CARDS.find((d) => d.key === key)!.steps.every((id) => { const s = setup.steps.find((x) => x.id === id); return !s || FINISHED.has(s.status); });
  for (const c of cards) {
    // Added, not asked: just its chip (the company's with its name and site).
    if (!c.def.asks) {
      t.push({ kind: "chip", id: `chip-${c.def.key}`, text: c.def.key === "company" ? [c.def.confirmed, setup.company, setup.website].filter(Boolean).join(" · ") : c.def.confirmed });
      continue;
    }
    if (c.state === "review") {
      // One at a time, in order, and only once its finds have all been told: the question never shows
      // half-drafted, and is never swapped for an earlier one whose finds land later.
      const upTo = CARDS.slice(0, CARDS.findIndex((d) => d.key === c.def.key) + 1);
      if (upTo.some((d) => !finished(d.key))) return t;
      return [...t, { kind: "bot", id: `ask-${c.def.key}`, text: ASK[c.def.key](company) }, { kind: "ask", id: `card-${c.def.key}`, card: c }];
    }
    // Only a reply you gave: a card that confirmed itself shows just its chip.
    const said = answers[c.def.key];
    if (said != null) t.push({ kind: "bot", id: `ask-${c.def.key}`, text: ASK[c.def.key](company) }, { kind: "me", id: `me-${c.def.key}`, text: said });
    t.push({ kind: "chip", id: `chip-${c.def.key}`, text: notes[c.def.key] ?? c.def.confirmed });
  }
  if (researchFinished(setup.steps)) {
    // A failed step never reads as ready (GET-1733: the model ran out and every step failed, yet the
    // chat ended on "Your GTM Brain is ready").
    const failed = setup.steps.filter((s) => s.status === "failed");
    if (failed.length === setup.steps.length) {
      t.push({ kind: "failed", id: "failed", text: "I couldn't research your company this time: the research didn't run, so nothing was added to your Brain. Nothing is lost. Run it again in a minute." });
      return t;
    }
    const missed = failed.map((s) => s.label);
    const agent = setup.steps.some((s) => s.status === "needs_agent");
    const more = "You can now connect your sources if you want to, to unify your team's conversations into a context graph that helps your Brain learn and improve over time.";
    const head = missed.length ? `Your GTM Brain is set up, except ${listOf(missed)}, which didn't finish. You can run the research again from the Brain page.` : "Your GTM Brain is ready.";
    t.push({ kind: "end", id: "end", missed, text: agent ? `${head} A few steps are left for your agent: copy the prompt below and paste it in. ${more}` : `${head} ${more}` });
  }
  return t;
}

/** The cards with the ones you answered kept in (as confirmed) while their steps still run, in card order. Pure. */
export function withAnswered(cards: CardState[], answers: Partial<Record<CardKey, string>>): CardState[] {
  return CARDS.flatMap((def): CardState[] => {
    const c = cards.find((x) => x.def.key === def.key);
    if (c) return [c];
    return answers[def.key] != null ? [{ def, items: [], state: "confirmed", found: 0 }] : [];
  });
}

// ── Pacing (GET-1504): the server writes in a burst (the steps run at once, GET-1463); the screen tells
// it one find at a time, every couple of seconds, so you can follow along: a new node on the map, the
// file on the right, a line in the chat. The server stays fast; only the telling is paced.

/** How long each find has the stage before the next one comes in. */
export const REVEAL_GAP_MS = 3200;

export type RevealState = { shown: string[]; at: number };

/** One more find through, if `gap` has passed since the last; else the same state (so React keeps it). Pure. */
export function paceReveal(order: string[], state: RevealState, now: number, gap: number = REVEAL_GAP_MS): RevealState {
  if (now - state.at < gap) return state;
  const seen = new Set(state.shown);
  const next = order.find((id) => !seen.has(id));
  return next ? { shown: [...state.shown, next], at: now } : state;
}

/** The research's own finds in the order they were found (the others are never held back). Pure. */
export function revealOrder(proposals: BrainProposal[]): string[] {
  return proposals.filter((p) => p.origin === "setup")
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.path.localeCompare(b.path))
    .map((p) => p.id);
}

/**
 * The research as the screen tells it: only the finds shown so far, and every finished step that
 * still has finds to show reads as running, "Writing <the next one>", so the plan, the live line and
 * the questions keep pace with what you've seen. `last` is the newest find shown. Pure.
 */
export function pacedResearch(steps: SetupStep[], proposals: BrainProposal[], shown: string[]):
  { steps: SetupStep[]; proposals: BrainProposal[]; last: BrainProposal | null } {
  const seen = new Set(shown);
  const hidden = proposals.filter((p) => p.origin === "setup" && !seen.has(p.id))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.path.localeCompare(b.path));
  const next = new Map<string, BrainProposal>();
  for (const p of hidden) for (const c of CARDS) if (c.match(p.path)) for (const id of c.steps) if (!next.has(id)) next.set(id, p);
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const last = [...shown].reverse().map((id) => byId.get(id)).find(Boolean) ?? null;
  return {
    steps: steps.map((s) => (FINISHED.has(s.status) && next.has(s.id) ? { ...s, status: "running", note: `Writing ${next.get(s.id)!.title}` } : s)),
    proposals: proposals.filter((p) => p.origin !== "setup" || seen.has(p.id)),
    last,
  };
}

/** The section of the brain a file is in ("Personas", "Value prop"), or null for one outside them. Pure. */
export function sectionOf(path: string): string | null {
  const folder = folderOfPath(path);
  const s = SECTIONS.find((x) => ("folder" in x ? x.key === folder : x.path === path));
  return s?.label ?? null;
}

// ── Written files as finds (GET-1504): the research writes most files directly (GET-1425), so a file
// it wrote is a find to answer like a suggestion. Keep is nothing to do; edit saves the file
// (PUT /api/brain/file); remove archives it (DELETE /api/brain/file). Same routes the Brain page uses.

const WRITTEN = "file:";
/** A find that is a file the research wrote, not a suggestion. Pure. */
export const isWritten = (p: Pick<BrainProposal, "id">) => p.id.startsWith(WRITTEN);

/**
 * Every file the research wrote this run, as a find (id "file:<path>", origin setup, found when its
 * step last moved), leaving out the ones you've answered and any with an open suggestion of its own. Pure.
 */
export function writtenFinds(steps: SetupStep[], overview: Pick<BrainOverview, "files" | "folders" | "proposals"> | null | undefined, answered: string[]): BrainProposal[] {
  const done = new Set(answered);
  const suggested = new Set((overview?.proposals ?? []).map((p) => p.path));
  const rows = new Map([...(overview?.files ?? []), ...(overview?.folders ?? []).flatMap((f) => f.files)].map((f) => [f.path, f]));
  const out = new Map<string, BrainProposal>();
  for (const st of steps) for (const path of st.files ?? []) {
    const id = WRITTEN + path;
    if (done.has(id) || suggested.has(path) || out.has(id)) continue;
    const at = st.at ?? "";
    out.set(id, { id, path, section: folderOfPath(path), item_id: null, kind: "new", title: fileName(path, rows.get(path)?.title), body: null, base_body: null,
      diff: [], diff_stat: { added: 0, removed: 0 }, evidence: {}, reason: null, origin: "setup", created_at: at, updated_at: at, evidence_line: null });
  }
  return [...out.values()];
}

/** The overview without the files not told yet: a folder drops them, a top file reads as not there. Pure. */
export function hidePaths<T extends Pick<BrainOverview, "files" | "folders">>(overview: T, paths: Set<string>): T {
  if (!paths.size) return overview;
  return {
    ...overview,
    files: overview.files.map((f) => (paths.has(f.path) ? { ...f, id: null } : f)),
    folders: overview.folders.map((d) => {
      const files = d.files.filter((f) => !paths.has(f.path));
      return files.length === d.files.length ? d : { ...d, files, count: files.length };
    }),
  };
}

// ── Round 3 (GET-1504): the questions are a pop-up; the rest is just added ──────────────────────

/** The research's own suggestions that are added for you (company, value prop, market, voice), not asked. Pure. */
export function autoAccept(proposals: BrainProposal[]): BrainProposal[] {
  return proposals.filter((p) => p.origin === "setup" && !isWritten(p) && CARDS.some((c) => !c.asks && c.match(p.path)));
}

/** How many personas start picked: the best few, the rest are there to opt into. */
export const PERSONAS_PICKED = 3;

/** Which finds start picked: the first PERSONAS_PICKED personas in the order the research ranked them; every competitor. Pure. */
export function startsPicked(items: BrainProposal[]): Set<string> {
  const personas = items.filter((p) => p.path.startsWith("brain/personas/"))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const off = new Set(personas.slice(PERSONAS_PICKED).map((p) => p.id));
  return new Set(items.filter((p) => !off.has(p.id)).map((p) => p.id));
}

/**
 * A company you typed, recognised by its website: "https://www.Beacon.example/pricing" -> beacon.example,
 * named from it. A bare name is null: we ask for the site rather than guess which company it is. Pure.
 */
export function recogniseCompany(input: string): { domain: string; name: string } | null {
  const domain = input.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0].toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return null;
  const name = domain.split(".")[0].split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return { domain, name };
}

/** A file name from a title: "Head of RevOps / EMEA" -> "head-of-revops-emea". Pure. */
export const slugOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/** Whole days left on a trial that ends at `endsAt` (0 once it has ended), or null without one. Pure. */
export function trialDaysLeft(endsAt: string | null | undefined, now: number = Date.now()): number | null {
  const end = endsAt ? Date.parse(endsAt) : NaN;
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - now) / 86_400_000));
}
