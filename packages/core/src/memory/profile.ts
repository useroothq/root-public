/**
 * A record's short profile (GET-1152): what resolution reads to tell two "Alistairs" apart.
 *
 * Deterministic, no model call: names, aliases, title, company, city, and the topics of the newest
 * claims on file. The judge sees one line per candidate, so a line must carry exactly the
 * attributes a speaker uses to point at someone ("the CRO at Harborline", "the London team").
 *
 * The same profile is meant to become the top of the record's living page later (roadmap Phase 5);
 * keep it short and factual.
 */
import { normalizeName, soundKey } from './names.js';
import { extractDescriptors } from './descriptors.js';
import { companyNameFromDomain, domainLabel } from '../utils/identity.js';

export type MemoryEntityKind = 'person' | 'company';

/** What is on file for one record. Every field but id, kind and name is optional. */
export interface RecordFacts {
  id: string;
  kind: MemoryEntityKind;
  name: string;
  aliases?: string[] | null;
  title?: string | null;
  /** A person's company name, as on file. */
  company?: string | null;
  /** A person's company record id, for scope ("people on this account"). */
  companyId?: string | null;
  city?: string | null;
  country?: string | null;
  /** A company's location claim ("London, UK"). */
  location?: string | null;
  industry?: string | null;
  domain?: string | null;
  /** Topics of recent claims, newest first. */
  topics?: string[] | null;
  /**
   * What is on file about who they are, learned from the corpus (GET-1152, cold start): short lines
   * from claims ("Fernway is based in London") and from why the record came up in the owner's own
   * linked mentions ("CRO at Harborline, owns the renewal"). Only lines that say something a speaker
   * points at someone by (a place, a role, a company, a term) are kept; the caller filters them.
   */
  facts?: string[] | null;
  /** A company's leaders on file: its people with a leading title ("CEO", "Theo Lind"). */
  leaders?: { name: string; title: string }[] | null;
  /**
   * A person's email domain. When no company is on file, its label stands in for one ("Fernway"
   * from ana@fernway.io), marked as derived. Free mailboxes give nothing.
   */
  emailDomain?: string | null;
  /**
   * Conversations the reader had with this person, newest first: a short title or a date
   * ("Renewal sync 2026-10-01"). Only ever the reader's own; the caller filters them.
   */
  met?: string[] | null;
  /** Someone else's personal record, hidden from the reader this profile is built for (GET-1143). */
  private?: boolean;
}

export interface RecordProfile {
  id: string;
  kind: MemoryEntityKind;
  name: string;
  /** The name was made from the domain ("Fernway" from fernway.io): shown, matched, never stored. */
  nameDerived: boolean;
  /** Every form the record goes by: the name first, then aliases. Deduplicated by compare shape. */
  names: string[];
  /** Compare shapes of `names`, same order. */
  normalized: string[];
  /** Sound-alike keys of `names`, same order. */
  soundKeys: string[];
  title: string | null;
  company: string | null;
  /** The person's company is their email domain's label, not a company on file. */
  companyDerived: boolean;
  companyId: string | null;
  /** City or location, as one short phrase. */
  place: string | null;
  industry: string | null;
  domain: string | null;
  /** The domain's label as one compare word ("saltmerecap"). */
  domainLabel: string | null;
  topics: string[];
  /** Facts on file about who they are, short (see RecordFacts.facts). */
  facts: string[];
  /** "CEO Theo Lind": a company's leaders on file. */
  leaders: string[];
  /** "Renewal sync 2026-10-01": the reader's latest conversations with this person (see RecordFacts.met). */
  met: string[];
  /** Descriptor tags of everything on file but the names (descriptors.ts): what a description matches. */
  descriptors: string[];
  private: boolean;
  /** The one line the judge reads. */
  line: string;
}

const MAX_TOPICS = 4;
const MAX_ALIASES = 6;
const MAX_FACTS = 2;
const MAX_LEADERS = 2;
const MAX_MET = 3;
const FACT_CHARS = 80;
/** A fact, one short line: its first sentence, clipped at a word. */
const shortFact = (v: string) => {
  const first = v.split(/(?<=[.!?])\s/)[0] ?? v;
  if (first.length <= FACT_CHARS) return first.replace(/[.\s]+$/, '');
  return `${first.slice(0, FACT_CHARS).replace(/\s+\S*$/, '')}…`;
};
const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);

/** Build one record's profile from what is on file. Pure. */
export function buildRecordProfile(f: RecordFacts): RecordProfile {
  // A company with a domain and no name goes by the domain's label, the way the app names one.
  const given = clean(f.name);
  const derivedName = !given && f.kind === 'company' ? companyNameFromDomain(clean(f.domain)) : null;
  const name = given ?? derivedName ?? '';
  // A person with no company on file: their email domain's label, when it is a company's.
  const givenCompany = f.kind === 'person' ? clean(f.company) : null;
  const derivedCompany = f.kind === 'person' && !givenCompany ? companyNameFromDomain(clean(f.emailDomain)) : null;
  const company = givenCompany ?? derivedCompany;
  const names: string[] = [];
  const normalized: string[] = [];
  for (const n of [name, ...(f.aliases ?? [])].map(clean)) {
    if (!n) continue;
    const k = normalizeName(n, f.kind);
    if (!k || normalized.includes(k)) continue;
    names.push(n);
    normalized.push(k);
    if (names.length > MAX_ALIASES) break;
  }
  const place = [clean(f.city), clean(f.kind === 'company' ? f.location : null), clean(f.country)]
    .filter((x): x is string => !!x)
    .filter((x, i, all) => all.findIndex(y => y.toLowerCase() === x.toLowerCase()) === i)
    .join(', ') || clean(f.location);
  const topics = [...new Set((f.topics ?? []).map(clean).filter((x): x is string => !!x))].slice(0, MAX_TOPICS);
  const facts = [...new Set((f.facts ?? []).map(clean).filter((x): x is string => !!x).map(shortFact))].slice(0, MAX_FACTS);
  const met = f.kind === 'person' ? [...new Set((f.met ?? []).map(clean).filter((x): x is string => !!x))].slice(0, MAX_MET) : [];
  const leaders = f.kind === 'company'
    ? [...new Set((f.leaders ?? []).map(l => [clean(l.title), clean(l.name)].filter(Boolean).join(' ')).filter(Boolean))].slice(0, MAX_LEADERS)
    : [];
  const p: Omit<RecordProfile, 'line'> = {
    id: f.id,
    kind: f.kind,
    name,
    nameDerived: !!derivedName,
    names,
    normalized,
    soundKeys: names.map(n => soundKey(n, f.kind)),
    title: clean(f.title),
    company,
    companyDerived: !!derivedCompany,
    companyId: f.kind === 'person' ? (f.companyId ?? null) : null,
    place: place || null,
    industry: clean(f.industry),
    domain: clean(f.domain),
    domainLabel: domainLabel(clean(f.domain)),
    topics,
    facts,
    leaders,
    met,
    // Everything a description can point at, the record's own names left out.
    descriptors: extractDescriptors(
      [clean(f.title), company, place, clean(f.industry), ...leaders, ...facts]
        .filter(Boolean).join('. '),
      { exclude: names, looseOrgs: true },
    ),
    private: !!f.private,
  };
  return { ...p, line: profileLine(p) };
}

/** "person · Thea Rask (aka Tia) · CRO · Harborline · London · met: Renewal sync 2026-10-01 · recent: renewal, pricing".
 *  A company adds its leaders and what is on file: "company · Fernway · London · CEO Theo Lind · known: builds a PE OS".
 *  A name or company made from a domain says so: "Fernway (name from domain)", "Fernway (from email)". */
export function profileLine(p: Omit<RecordProfile, 'line'>): string {
  const aka = p.names.slice(1);
  return [
    p.kind,
    `${p.name}${p.nameDerived ? ' (name from domain)' : ''}${aka.length ? ` (aka ${aka.join(', ')})` : ''}`,
    p.title,
    p.kind === 'person' ? (p.company && p.companyDerived ? `${p.company} (from email)` : p.company) : p.industry,
    p.place,
    p.kind === 'company' ? p.domain : null,
    ...(p.leaders ?? []),
    p.facts?.length ? `known: ${p.facts.join('; ')}` : null,
    p.met?.length ? `met: ${p.met.join('; ')}` : null,
    p.topics.length ? `recent: ${p.topics.join(', ')}` : null,
  ].filter(Boolean).join(' · ');
}
