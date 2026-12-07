// One written brief (GET-1800), rendered. The body is the light Markdown the writer was asked for
// (## headings, "- " lists, pipe tables, paragraphs) with markers the api resolved to real ids:
//   [[f:<claim id>]]  the facts a sentence rests on: the sentence opens their quote card on hover
//   [[p:<id>]] [[c:<id>]] [[d:<id>]]  a person, an account, a deal: a chip with their face, logo or
//                     stage that links to their page
// A marker for a fact or record the page does not have is dropped, never shown as text.
import { Fragment, useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CiteMark, type Cite } from "@/components/record/Profile";
import { EntityAvatar } from "@/components/EntityAvatar";
import { AccountLogo } from "@/components/pipeline/DealBits";

export interface BriefEntity { kind: "person" | "company" | "deal"; name: string; detail?: string | null; photo_url?: string | null; email?: string | null; domain?: string | null }

type Inline = { t: "text"; s: string } | { t: "fact"; ids: string[] } | { t: "ent"; kind: "p" | "c" | "d"; id: string };

const MARK = /\[\[(f|p|c|d):([^\]\s]+)\]\]/g;

/** A fact marker is invisible, so the space the writer put before it must go too: "now [[f:a]], and"
 *  reads "now, and", not "now , and". */
export function tightenFacts(line: string): string {
  return line.replace(/[ \t]+(?=\[\[f:[^\]\s]+\]\])/g, "");
}

function tokens(raw: string): Inline[] {
  const line = tightenFacts(raw);
  const out: Inline[] = [];
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    if (m.index! > at) out.push({ t: "text", s: line.slice(at, m.index) });
    at = m.index! + m[0].length;
    if (m[1] === "f") {
      const last = out[out.length - 1];
      // [[f:a]][[f:b]] or [[f:a]] [[f:b]]: one run of facts behind one sentence.
      if (last?.t === "fact") last.ids.push(m[2]);
      else if (last?.t === "text" && !last.s.trim() && out[out.length - 2]?.t === "fact") { out.pop(); (out[out.length - 1] as { ids: string[] }).ids.push(m[2]); }
      else out.push({ t: "fact", ids: [m[2]] });
    } else out.push({ t: "ent", kind: m[1] as "p" | "c" | "d", id: m[2] });
  }
  if (at < line.length) out.push({ t: "text", s: line.slice(at) });
  return out;
}

function Chip({ id, kind, e }: { id: string; kind: "p" | "c" | "d"; e: BriefEntity | undefined }) {
  if (!e) return null;
  const href = kind === "p" ? `/people/${id}` : kind === "c" ? `/companies/${id}` : `/deals/${id}`;
  return (
    <Link to={href} title={e.detail ?? undefined}
      className="mx-px inline-flex max-w-full items-center gap-1 rounded-md border border-hairline bg-card px-1.5 align-middle text-[12.5px] font-medium leading-[18px] text-foreground no-underline transition-colors hover:bg-hover">
      {kind === "p" ? <EntityAvatar kind="person" name={e.name} email={e.email ?? null} photoUrl={e.photo_url ?? null} className="h-3.5 w-3.5 flex-shrink-0 rounded-full" textClassName="text-[7px] font-semibold" />
        : kind === "c" ? <AccountLogo name={e.name} domain={e.domain ?? null} size={14} />
        : <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary/70" />}
      <span className="truncate">{e.name}</span>
      {kind === "d" && e.detail && <span className="truncate font-normal text-muted-foreground">{e.detail}</span>}
    </Link>
  );
}

/** A line's text: chips in place, and every stretch that ends on facts opens their quote card. */
function Line({ text, cites, entities }: { text: string; cites: Map<string, Cite>; entities: Record<string, BriefEntity> }) {
  const parts = tokens(text);
  const out: ReactNode[] = [];
  let run: ReactNode[] = [];
  parts.forEach((p, i) => {
    if (p.t === "text") run.push(<Fragment key={i}>{p.s}</Fragment>);
    else if (p.t === "ent") run.push(<Chip key={i} id={p.id} kind={p.kind} e={entities[p.id]} />);
    else {
      const cite = p.ids.map((id) => cites.get(id)).find(Boolean);
      const body = run;
      run = [];
      if (!body.length) return;
      out.push(cite
        ? <CiteMark key={i} cite={cite}><span className="cursor-default rounded-sm decoration-muted-foreground/40 decoration-dotted underline-offset-[3px] transition-colors hover:bg-hover/70 hover:underline">{body}</span></CiteMark>
        : <Fragment key={i}>{body}</Fragment>);
    }
  });
  out.push(...run.map((n, i) => <Fragment key={`t${i}`}>{n}</Fragment>));
  return <>{out}</>;
}

type Block = { t: "h"; s: string } | { t: "p"; s: string } | { t: "ul"; items: string[] } | { t: "table"; rows: string[][] };

function blocks(body: string): Block[] {
  const out: Block[] = [];
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  for (const raw of body.split("\n")) {
    const l = raw.trimEnd();
    const last = out[out.length - 1];
    if (!l.trim()) { out.push({ t: "p", s: "" }); continue; }
    if (/^#{1,4}\s/.test(l)) out.push({ t: "h", s: l.replace(/^#{1,4}\s+/, "") });
    else if (/^\s*[-*]\s+/.test(l)) {
      const item = l.replace(/^\s*[-*]\s+/, "");
      if (last?.t === "ul") last.items.push(item); else out.push({ t: "ul", items: [item] });
    } else if (/^\s*\|/.test(l)) {
      if (/^\s*\|?[\s:|-]+\|?\s*$/.test(l)) continue;       // the |---|---| line
      if (last?.t === "table") last.rows.push(cells(l)); else out.push({ t: "table", rows: [cells(l)] });
    } else if (last?.t === "p" && last.s) last.s += ` ${l.trim()}`;
    else out.push({ t: "p", s: l.trim() });
  }
  return out.filter((b) => b.t !== "p" || b.s);
}

/** The blocks under each heading: the text before the first heading is a section with no title. */
function sections(bs: Block[]): { title: string | null; blocks: Block[] }[] {
  const out: { title: string | null; blocks: Block[] }[] = [];
  for (const b of bs) {
    if (b.t === "h") out.push({ title: b.s.replace(/\[\[[fpcd]:[^\]]+\]\]/g, "").trim(), blocks: [] });
    else if (out.length) out[out.length - 1].blocks.push(b);
    else out.push({ title: null, blocks: [b] });
  }
  return out.filter((s) => s.title || s.blocks.length);
}

export function BriefBody({ body, cites, entities }: { body: string; cites: Map<string, Cite>; entities: Record<string, BriefEntity> }) {
  const secs = useMemo(() => sections(blocks(body)), [body]);
  const L = (s: string) => <Line text={s} cites={cites} entities={entities} />;
  const block = (b: Block, i: number) => b.t === "ul" ? (
    <ul key={i} className="space-y-1.5 pl-4">
      {b.items.map((it, j) => <li key={j} className="list-disc marker:text-muted-foreground/60">{L(it)}</li>)}
    </ul>
  ) : b.t === "table" ? (
    <div key={i} className="overflow-x-auto rounded-lg border border-hairline">
      <table className="w-full text-left text-[12.5px]">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>{b.rows[0].map((c, j) => <th key={j} className="px-3 py-1.5 font-medium">{c}</th>)}</tr>
        </thead>
        <tbody>
          {b.rows.slice(1).map((r, j) => (
            <tr key={j} className="border-t border-hairline align-top">{r.map((c, k) => <td key={k} className="px-3 py-1.5">{L(c)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : b.t === "p" ? <p key={i}>{L(b.s)}</p> : null;
  // Every section is spaced the same: a quiet grey title, then its text (GET-1810).
  return (
    <div className="min-w-0 space-y-8 px-3 text-[13.5px] leading-[1.65] text-foreground/90">
      {secs.map((sec, i) => (
        <section key={i} className="min-w-0">
          {sec.title && <h3 className="mb-2 text-[13px] font-semibold text-foreground/75">{sec.title}</h3>}
          <div className="space-y-3">{sec.blocks.map(block)}</div>
        </section>
      ))}
    </div>
  );
}
