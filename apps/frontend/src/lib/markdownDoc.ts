// Markdown <-> the rich-text editor's document (TipTap / ProseMirror JSON), for the GTM Brain's file
// editor (GET-1416). The brain keeps plain markdown as the truth; the editor only ever shows it. So
// this converts both ways and a file read and written back without an edit comes out byte for byte
// the same, for the markdown the brain writes: # headings, paragraphs, - and 1. lists (nested),
// > quotes, ``` code, --- rules, | tables |, **bold**, *italic*, `code`, ~~strike~~, [links](x.md).
// The YAML front matter never reaches the editor: splitFrontMatter keeps it aside, joined back on save.
// Pure, so node --test runs it (tests/markdownDoc.test.ts).

export type Mark = { type: "bold" | "italic" | "code" | "strike" | "link"; attrs?: { href: string } };
export type PMNode = { type: string; attrs?: Record<string, unknown>; content?: PMNode[]; text?: string; marks?: Mark[] };

const FM = /^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)\s*/;
/** { front, body }: the front matter as it stands (with the blank line after it) and the markdown. Pure. */
export function splitFrontMatter(text: string): { front: string; body: string } {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  const m = FM.exec(t);
  return m ? { front: m[0], body: t.slice(m[0].length) } : { front: "", body: t };
}
/** The file's text from its front matter and a new body: one trailing newline, like the brain writes. Pure. */
export function joinFrontMatter(front: string, body: string): string {
  const b = String(body ?? "").replace(/\s+$/, "");
  return `${front}${b}\n`;
}

// ── Inline ──────────────────────────────────────────────────────────────────

const ORDER: Mark["type"][] = ["link", "bold", "italic", "strike", "code"];
const withMark = (marks: Mark[], m: Mark) => [...marks.filter((x) => x.type !== m.type), m].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));

/** Inline markdown as text nodes with marks. Unmatched markers stay text. Pure. */
export function parseInline(src: string, marks: Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  let buf = "";
  const flush = () => { if (buf) { out.push(marks.length ? { type: "text", text: buf, marks } : { type: "text", text: buf }); buf = ""; } };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if (rest[0] === "\\" && /^\\[\\`*_[\]()#+\-.!~|>]/.test(rest)) { buf += rest.slice(0, 2); i += 2; continue; }
    if ((m = /^`([^`\n]+)`/.exec(rest))) { flush(); out.push({ type: "text", text: m[1], marks: withMark(marks, { type: "code" }) }); i += m[0].length; continue; }
    if (!marks.some((x) => x.type === "link") && (m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(rest)) && !src.slice(0, i).endsWith("!")) {
      flush(); out.push(...parseInline(m[1], withMark(marks, { type: "link", attrs: { href: m[2] } }))); i += m[0].length; continue;
    }
    if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest))) { flush(); out.push(...parseInline(m[1], withMark(marks, { type: "bold" }))); i += m[0].length; continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { flush(); out.push(...parseInline(m[1], withMark(marks, { type: "strike" }))); i += m[0].length; continue; }
    if ((m = /^\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/.exec(rest))) { flush(); out.push(...parseInline(m[1], withMark(marks, { type: "italic" }))); i += m[0].length; continue; }
    if (/[\s(]$|^$/.test(src.slice(Math.max(0, i - 1), i)) && (m = /^_(?=\S)([^_\n]*?\S)_(?![A-Za-z0-9])/.exec(rest))) {
      flush(); out.push(...parseInline(m[1], withMark(marks, { type: "italic" }))); i += m[0].length; continue;
    }
    buf += rest[0]; i++;
  }
  flush();
  return out;
}

const sameMark = (a: Mark, b: Mark) => a.type === b.type && (a.attrs?.href ?? null) === (b.attrs?.href ?? null);
const openOf = (m: Mark) => (m.type === "bold" ? "**" : m.type === "italic" ? "*" : m.type === "strike" ? "~~" : m.type === "code" ? "`" : "[");
const closeOf = (m: Mark) => (m.type === "link" ? `](${m.attrs?.href ?? ""})` : openOf(m));

/** Text nodes with marks back to inline markdown, the marks nested in one order. Pure. */
export function serializeInline(nodes: PMNode[] = []): string {
  let out = "";
  const open: Mark[] = [];
  for (const n of nodes) {
    if (n.type === "hardBreak") { while (open.length) out += closeOf(open.pop()!); out += "\n"; continue; }
    if (n.type !== "text") continue;
    const want = [...(n.marks ?? [])].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
    let keep = 0;
    while (keep < open.length && keep < want.length && sameMark(open[keep], want[keep])) keep++;
    while (open.length > keep) out += closeOf(open.pop()!);
    for (const m of want.slice(keep)) { out += openOf(m); open.push(m); }
    out += n.text ?? "";
  }
  while (open.length) out += closeOf(open.pop()!);
  return out;
}

// ── Blocks ──────────────────────────────────────────────────────────────────

const para = (text: string): PMNode => {
  const content: PMNode[] = [];
  text.split("\n").forEach((line, i) => { if (i) content.push({ type: "hardBreak" }); content.push(...parseInline(line)); });
  return content.length ? { type: "paragraph", content } : { type: "paragraph" };
};
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isTableSep = (l: string) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l);
const cellsOf = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const startsBlock = (l: string) => /^\s*(#{1,6}\s|```|>\s?|(-{3,}|\*{3,}|_{3,})\s*$)/.test(l) || LIST.test(l) || isTableRow(l);

/** Markdown (no front matter) as the editor's document. Pure. */
export function markdownToDoc(md: string): PMNode {
  const content = parseBlocks(String(md ?? "").replace(/\r\n/g, "\n").split("\n"));
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

function parseBlocks(lines: string[]): PMNode[] {
  const out: PMNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { out.push({ type: "heading", attrs: { level: m[1].length }, content: parseInline(m[2]) }); i++; continue; }
    if ((m = /^```(.*)$/.exec(line))) {
      const body: string[] = []; i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ type: "codeBlock", attrs: { language: m[1].trim() || null }, ...(body.length ? { content: [{ type: "text", text: body.join("\n") }] } : {}) });
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push({ type: "horizontalRule" }); i++; continue; }
    if (/^>\s?/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) inner.push(lines[i++].replace(/^>\s?/, ""));
      out.push({ type: "blockquote", content: parseBlocks(inner) });
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cellsOf(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) rows.push(cellsOf(lines[i++]));
      const cell = (type: string, t: string): PMNode => ({ type, content: [para(t)] });
      out.push({ type: "table", content: [
        { type: "tableRow", content: head.map((c) => cell("tableHeader", c)) },
        ...rows.map((r) => ({ type: "tableRow", content: head.map((_, k) => cell("tableCell", r[k] ?? "")) })),
      ] });
      continue;
    }
    if ((m = LIST.exec(line))) { const r = parseList(lines, i); out.push(r.node); i = r.next; continue; }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && (buf.length === 0 || !startsBlock(lines[i]))) buf.push(lines[i++]);
    out.push(para(buf.join("\n")));
  }
  return out;
}

/** A list starting at line `at`: its items (each with its own nested blocks) until the indent ends. */
function parseList(lines: string[], at: number): { node: PMNode; next: number } {
  const first = LIST.exec(lines[at])!;
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: PMNode[] = [];
  let i = at;
  while (i < lines.length) {
    const m = LIST.exec(lines[i]);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
    const pad = indent + m[2].length + 1;
    const body: string[] = [m[3]];
    i++;
    while (i < lines.length && lines[i].trim() && !(LIST.exec(lines[i]) && LIST.exec(lines[i])![1].length <= indent)) {
      const l = lines[i];
      const lead = /^\s*/.exec(l)![0].length;
      if (lead < pad && !LIST.test(l) && startsBlock(l)) break;
      body.push(lead >= pad ? l.slice(pad) : l.replace(/^\s+/, ""));
      i++;
    }
    items.push({ type: "listItem", content: parseItem(body) });
  }
  const start = ordered ? Number(/\d+/.exec(first[2])![0]) : null;
  return { node: ordered ? { type: "orderedList", attrs: { start }, content: items } : { type: "bulletList", content: items }, next: i };
}
/** An item's lines: its text first, then any nested list. */
function parseItem(body: string[]): PMNode[] {
  const k = body.findIndex((l, n) => n > 0 && LIST.test(l));
  const text = (k < 0 ? body : body.slice(0, k)).join("\n");
  const blocks: PMNode[] = [para(text)];
  if (k >= 0) blocks.push(...parseBlocks(body.slice(k)));
  return blocks;
}

/** The editor's document back to markdown: blocks one blank line apart, lists tight. Pure. */
export function docToMarkdown(doc: PMNode): string {
  return blocks(doc.content ?? []).replace(/\s+$/, "");
}
function blocks(nodes: PMNode[]): string {
  return nodes.map(block).filter((x) => x != null).join("\n\n");
}
function block(n: PMNode): string {
  switch (n.type) {
    case "heading": return `${"#".repeat(Number(n.attrs?.level ?? 1))} ${serializeInline(n.content)}`;
    case "paragraph": return serializeInline(n.content);
    case "horizontalRule": return "---";
    case "codeBlock": return `\`\`\`${n.attrs?.language ?? ""}\n${(n.content ?? []).map((t) => t.text ?? "").join("")}\n\`\`\``;
    case "blockquote": return blocks(n.content ?? []).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
    case "bulletList": return list(n, () => "- ");
    case "orderedList": { const s = Number(n.attrs?.start ?? 1); return list(n, (k) => `${s + k}. `); }
    case "table": {
      const rows = (n.content ?? []).map((r) => (r.content ?? []).map((c) => (c.content ?? []).map((p) => serializeInline(p.content).replace(/\n/g, " ")).join(" ")));
      if (!rows.length) return "";
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      return [line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n");
    }
    default: return n.content ? blocks(n.content) : "";
  }
}
function list(n: PMNode, bullet: (k: number) => string): string {
  return (n.content ?? []).map((item, k) => {
    const b = bullet(k);
    const pad = " ".repeat(b.length);
    const parts = (item.content ?? []).map(block);
    const [head = "", ...rest] = parts;
    const lines = [...head.split("\n").map((l, x) => (x === 0 ? `${b}${l}` : `${pad}${l}`)), ...rest.flatMap((r) => r.split("\n").map((l) => (l ? `${pad}${l}` : l)))];
    return lines.join("\n");
  }).join("\n");
}
