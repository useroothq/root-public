// What a company already has written down (GET-1518): handed over at "Create your Brain" as a GitHub repo
// (the context-repo connection, lib/workspaceRepo) and a few pasted links (Notion, Google Docs, any page).
// The research reads them first (packages/core/src/brain/ownSources.mjs). Pure, so node --test pins it
// (tests/ownSources.test.ts).

/** At most this many links; the server keeps the same number. */
export const MAX_LINKS = 5;

/** Where the links wait between step 1 and the research starting at step 2, per person, for the tab's life. */
export const LINKS_KEY = (userId: string) => `root.firstrun.links:${userId}`;

/** What the run was handed, as GET /api/brain/setup returns it. */
export type OwnSources = { repo: string | null; links: string[] };

/** The links in what was pasted: one per line (or comma), a bare domain gets https, each once, MAX_LINKS at most. Pure. */
export function parseLinks(text: string): { links: string[]; extra: number } {
  const links: string[] = [];
  let extra = 0;
  for (const raw of String(text ?? "").split(/[\s,]+/)) {
    const s = raw.trim();
    if (!s) continue;
    let u: URL;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); } catch { continue; }
    if (!["http:", "https:"].includes(u.protocol) || !u.hostname.includes(".")) continue;
    const url = u.toString();
    if (links.includes(url)) continue;
    if (links.length >= MAX_LINKS) { extra++; continue; }
    links.push(url);
  }
  return { links, extra };
}

const host = (u: URL) => u.hostname.replace(/^www\./, "");

/** A link named by what it is: "Notion page", "Google Doc", else its address. Pure. */
export function linkLabel(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  if (/(^|\.)notion\.(so|site)$/.test(u.hostname)) return "Notion page";
  if (u.hostname === "docs.google.com") {
    if (u.pathname.startsWith("/document/")) return "Google Doc";
    if (u.pathname.startsWith("/presentation/")) return "Google Slides";
    if (u.pathname.startsWith("/spreadsheets/")) return "Google Sheet";
  }
  return `${host(u)}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}`;
}

/** A repo as owner/name from whatever was pasted (a GitHub address, .git, slashes), or null. Pure. */
export function cleanRepo(input: string): string | null {
  const s = String(input ?? "").trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  return /^[\w.-]+\/[\w.-]+$/.test(s) && !s.split("/").some((seg) => seg === "." || seg === "..") ? s : null;
}

// ── The repo at "Create your Brain" (GET-1543): read once when the research starts, never synced ──

/** What the research start is handed for a repo: read with the token there, the token then dropped. */
export type RepoSource = { repo: string; token: string; branch: string | null; paths: string[] };

/** The folders typed for the repo, cleaned as the server cleans them (core cleanRepoPaths): comma or
 *  newline separated, no leading or trailing slash, never "..", at most five. None is the whole repo. Pure. */
export function parseFolders(text: string): string[] {
  const out: string[] = [];
  for (const r of String(text ?? "").split(/[,\n]/)) {
    const p = r.trim().replace(/^\/+|\/+$/g, "");
    if (!p || p.split("/").some((seg) => seg === ".." || seg === "." || !seg)) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= 5) break;
  }
  return out;
}

/** What a repo connect will read, said plainly. Pure. */
export function repoReadLine({ files, paths }: { files: string[]; found: number; paths: string[] }): string {
  const where = paths.length ? ` in ${paths.join(", ")}` : "";
  if (!files.length) return `No markdown${where || " in the repo"}. Check the folder, or leave it empty for the whole repo.`;
  return `${files.length === 1 ? "1 file" : `${files.length} files`}${where} ${files.length === 1 ? "is" : "are"} read. Nothing is written to the repo.`;
}

/** Where a find came from, for the card: a repo file as "icp.md in owner/name", else the link's label. Pure. */
export function sourceLabel(url: string): string {
  const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/[^/]+\/(.+)$/.exec(url);
  if (gh) return `${decodeURIComponent(gh[2].split("/").pop() ?? gh[2])} in ${gh[1]}`;
  return linkLabel(url);
}

/** Does this find come from what they wrote down (their repo, a Notion page, a Google doc), rather than the web? Pure. */
export function fromTheirDocs(sources: { url?: string | null }[] | null | undefined, links: string[] = []): boolean {
  return (sources ?? []).some(({ url }) => !!url && (/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\//.test(url) || links.includes(url)
    || /^https:\/\/([\w-]+\.)?notion\.(so|site)\//.test(url) || url.startsWith("https://docs.google.com/")));
}

/** What the person handed over, in a few words ("owner/name and 2 links"), or null for nothing. Pure. */
export function ownSummary(s: OwnSources | null | undefined): string | null {
  if (!s) return null;
  const links = s.links ?? [];
  const n = links.length === 1 ? "1 link" : `${links.length} links`;
  if (s.repo) return links.length ? `${s.repo} and ${n}` : s.repo;
  if (!links.length) return null;
  const one = links.length === 1 ? linkLabel(links[0]) : "";
  return /^(Notion page|Google (Doc|Slides|Sheet))$/.test(one) ? `a ${one}` : n;
}

// ── The demo (/welcome?preview=1): a repo and its files, nothing real behind them ────────────────────

/** The repo the demo connects, and the files it "reads" from it. */
export const DEMO_REPO = "acme-example/gtm";
export const DEMO_REPO_FILES = ["icp.md", "personas.md", "voice.md", "messaging.md"];
/** A demo repo file's address, as the server cites a repo file. */
export const demoRepoUrl = (repo: string, file: string) => `https://github.com/${repo}/blob/main/${file}`;
