// The short line a research pop-up shows per ICP, persona and competitor (GET-1533): one or two
// sentences, never the whole file. The file stays whole in the Brain and opens on the right.
// Pure, so node --test runs it (tests/brainBrief.test.ts).
//
// Where the line comes from, first that has one: a `summary:` (or `overview:`) in the front matter,
// which is also where an edit in the pop-up goes; an `## Overview` / `## Summary` section; then by
// what the research writes (packages/core/src/brain/setup.mjs):
//   ICP          its "**Best fit:**" line; a segment, its first line and "## Why they buy"
//   persona      the first of "## Problems" (fields render as sections), else "## Role"
//   competitor   its first sentence (what they do) and "## How we win"
// else the first one or two sentences of the body.

/** The longest the line gets, in characters. */
export const BRIEF_MAX = 200;

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** A markdown fragment as one line of plain text: no bullets, emphasis, code or link targets. */
function plain(md: string): string {
  return md
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "") // a cited source in brackets
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,;:!?])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

const sentences = (t: string) => t.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [];

/** At most two sentences and BRIEF_MAX characters, cut at a sentence; one sentence too long is cut at a word. */
function clip(text: string): string {
  const all = sentences(plain(text));
  if (!all.length) return "";
  let out = all[0];
  if (out.length > BRIEF_MAX) {
    const cut = out.slice(0, BRIEF_MAX - 1);
    return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:.]+$/, "")}…`;
  }
  if (all[1] && out.length + 1 + all[1].length <= BRIEF_MAX) out = `${out} ${all[1]}`;
  return out;
}

const firstSentence = (text: string) => sentences(plain(text))[0] ?? "";

/** The front matter's text value of `key`, unquoted, or null. */
function metaOf(fm: string, key: string): string | null {
  const m = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(fm);
  if (!m) return null;
  const v = m[1].trim();
  try { return v.startsWith('"') ? String(JSON.parse(v)) : v.replace(/^'(.*)'$/, "$1"); } catch { return v; }
}

/** The body split at `## ` headings: the lead (before the first) and each section by its heading, lower case. */
function split(body: string): { lead: string; sections: Map<string, string> } {
  const lines = new Map<string, string[]>();
  const lead: string[] = [];
  let cur: string[] = lead;
  for (const line of body.replace(/^\s*#\s+[^\n]*\n/, "").split("\n")) {
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { cur = []; lines.set(h[1].trim().toLowerCase(), cur); continue; }
    cur.push(line);
  }
  const sections = new Map([...lines].map(([k, v]) => [k, v.join("\n").trim()] as const));
  return { lead: lead.join("\n").trim(), sections };
}

/** The first bullet of a list section, or its first line. */
const firstItem = (text: string | undefined) => (text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";

/** The short line for a file at `path` with this text (front matter and all). Pure. */
export function briefOf(path: string, text: string | null | undefined): string {
  const t = String(text ?? "");
  const fm = FM.exec(t);
  const own = fm ? metaOf(fm[1], "summary") ?? metaOf(fm[1], "overview") : null;
  if (own) return clip(own);
  const { lead, sections } = split(fm ? t.slice(fm[0].length) : t);
  const given = sections.get("summary") ?? sections.get("overview");
  if (given) return clip(given);

  const folder = path.split("/")[1] ?? "";
  if (folder === "personas") {
    const problem = firstItem(sections.get("problems"));
    if (problem) return clip(firstSentence(problem));
    if (sections.get("role")) return clip(sections.get("role")!);
  }
  if (folder === "competitors") {
    const what = firstSentence(lead);
    const win = firstSentence(sections.get("how we win") ?? "");
    if (what || win) return clip([what, win].filter(Boolean).join(" "));
  }
  if (folder === "icp") {
    const best = /\*\*Best fit:\*\*\s*([^\n]+)/i.exec(t);
    if (best) return clip(best[1]);
    const first = plain(firstItem(lead)).replace(/[.\s]+$/, "");
    const why = firstSentence(sections.get("why they buy") ?? "");
    if (first || why) return clip([first && `${first}.`, why].filter(Boolean).join(" "));
  }
  return clip(lead || [...sections.values()].find(Boolean) || "");
}

/** The file's text with its short line set to `brief` (a `summary:` in the front matter); the rest stays as it is. Pure. */
export function withBrief(text: string | null | undefined, brief: string): string {
  const t = String(text ?? "");
  const line = `summary: ${JSON.stringify(brief.replace(/\s+/g, " ").trim())}`;
  const fm = FM.exec(t);
  if (!fm) return `---\n${line}\n---\n\n${t}`;
  const lines = fm[1].split(/\r?\n/);
  const at = lines.findIndex((l) => /^summary:/.test(l));
  // A multi-line value (a list under summary:) goes with it.
  if (at >= 0) { let end = at + 1; while (end < lines.length && /^\s+/.test(lines[end])) end++; lines.splice(at, end - at, line); } else lines.push(line);
  return `---\n${lines.join("\n")}\n---\n${t.slice(fm[0].length).startsWith("\n") ? "" : "\n"}${t.slice(fm[0].length)}`;
}
