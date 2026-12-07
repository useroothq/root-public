// Who we are (GET-1174): pages the system writes and keeps about the workspace's own company and each of
// its people, so every read knows what names mean and which of our ventures a conversation is about.
// Borrowed from Hindsight's mental models: a standing answer to one fixed question, built from what we
// already know (the website, the calls), kept current, every change a version with a changelog.
//
//   About us      the company: what we do, for whom, our thesis, who is around us. The workspace's
//                 About us file (kind 'about'), drafted from the website.
//   About <name>  one person: their ventures, each with the people in it and the calls that show it,
//                 the people around them, what they work on now. Private to them (visibility 'people').
//
// Nothing is assumed: a venture, a partner, a role is written only when a source shows it, and every
// venture line cites the calls it comes from. A person can run several companies at once (a co-founded
// startup, a partnership, a side project); each is its own line, never folded into one.
//
// A page Root wrote and nobody has looked at yet starts with DRAFT_MARK. It is read all the same:
// every company and person gets these pages without setting anything up, and a review is a check, never
// a gate (the mark comes off when someone says it looks right).
// Pure, except the builders' callers.

export const DRAFT_MARK = '<!-- root:draft -->';
export const PROFILE_FOLDER = 'Profiles';
// A page that is also a GTM Brain file (GET-1410) starts with YAML front matter; the marks come after it.
const FRONT = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const afterFront = (body) => String(body ?? '').replace(FRONT, '');
export const isDraft = (body) => afterFront(body).trimStart().startsWith(DRAFT_MARK);
export const withoutDraft = (body) => String(body ?? '').replace(DRAFT_MARK, '').replace(/^\s*>\s*Draft[^\n]*\n+/m, '').trimStart();
export const asDraft = (body, note) => `${DRAFT_MARK}\n> Draft by Root: ${note} Check it, fix anything wrong, and confirm.\n\n${String(body).trim()}\n`;

/** A web page as plain text: no scripts, styles or tags, whitespace folded, at most `max` chars. Pure. */
export function pageText(html, max = 12_000) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, max);
}

const SHAPE_COMPANY = `# About <company name>

<One sentence: what the company does and for whom.>

## What we do
<2-5 bullets: the product, how it works, what it replaces.>

## Who it's for
- **Our buyer:** <who pays us, in one line: the role and the kind of company or person. For a firm
  with more than one side (investors and companies, clients and talent), the one we sell to.>
<1-2 bullets: who else uses or benefits.>

## Our thesis
<1-3 bullets: what the company believes that others do not, from the website and from what our own
people say on calls. Only what the sources say or plainly show.>

## Around us
<One bullet per company named on the website or on calls that does a similar or adjacent job:
**Name**: what it is, and how we differ when the sources say. Leave the section out when none is named.>

## Names we're heard as
<Product and company names, and spellings a transcript may hear instead (e.g. "Open News").>`;

/** The company page from its website (and the page as it stands, when updating). */
export function buildCompanyPagePrompt({ company = null, domain, pages = [], current = '', said = [], named = [] }) {
  const system = `You write the "About us" page a sales memory keeps about its own company, so that every
conversation it reads knows who "we" are. Write ONLY what the sources say or plainly show; never guess a
number, a customer or a claim. Short, plain, fact first. English. Markdown in exactly this shape:

${SHAPE_COMPANY}

${current ? 'Update the page below with what the sources add or change. Keep everything still true, word for word.' : 'Write the page from the sources.'}
Answer with the page only.`;
  const user = `Company: ${company ?? '(from the website)'} · ${domain}
${current ? `\nTHE PAGE NOW\n${current}\n` : ''}
SOURCES
${pages.map(p => `--- ${p.url}\n${p.text}`).join('\n\n')}
${said.length ? `\nWHAT OUR OWN PEOPLE SAID ON CALLS (newest first)\n${said.map(x => `- ${x}`).join('\n')}\n` : ''}${named.length ? `\nCOMPANIES NAMED ON CALLS (competitors and similar)\n${named.map(n => `- ${n.name}${n.note ? `: ${n.note}` : ''}`).join('\n')}\n` : ''}`;
  return { system, user };
}

const SHAPE_PERSON = `# <Full name>

<One sentence: who they are and what they spend their time on.>

## Ventures
- **<Venture>**: <what it is, ≤12 words>. With <people, comma separated> (<their company, when it is
  another one>). <Their role, when the calls say it.> *(calls: <YYYY-MM-DD>, <YYYY-MM-DD>)*

## People around them
- **<Name>**: <who they are to this person, and in which venture>. *(calls: <YYYY-MM-DD>)*

## Working on now
<1-4 bullets from the latest calls, each with the date it comes from.>`;

/**
 * A person's page from the calls they were on. `calls` [{ date, title, with: [{ name, company }],
 * frame, about, summary }] newest last.
 */
export function buildPersonPagePrompt({ name, email = null, company = null, calls = [], current = '' }) {
  const system = `You write the private profile a sales memory keeps about one of its own users, so that every
conversation it reads knows which of their ventures the conversation is about and who the people are.

The rule that matters most: one person can run several companies at once (a startup they co-founded, a
partnership with another company, a side project). Each is its OWN venture with its own people. Never
fold them into one company, and never assume a call is about ${company ?? 'their main company'} because
they work there. A venture, a partner or a role is written only when the calls show it, and every line
cites the dates of the calls it comes from. When the calls do not make something clear, leave it out.
Name a venture by its own name, spelled right: a transcript's misspelling ("OpenNoose / Root") is
written once, as the right name.

Short, plain, fact first. English. Markdown in exactly this shape:

${SHAPE_PERSON}

${current ? 'Update the page below with what the calls add or change. Keep everything still true, word for word.' : 'Write the page from the calls.'}
Answer with the page only.`;
  const user = `Person: ${name}${email ? ` <${email}>` : ''}${company ? ` · workspace: ${company}` : ''}
${current ? `\nTHE PAGE NOW\n${current}\n` : ''}
THEIR CALLS (oldest first)
${calls.map(c => `- ${c.date} · ${c.title ?? 'call'} · with ${(c.with ?? []).map(w => `${w.name}${w.company ? ` (${w.company})` : ''}`).join(', ') || 'nobody named'}
  ${c.frame ? `${c.frame}: ` : ''}${c.about ?? ''}${c.summary ? `\n  ${c.summary}` : ''}`).join('\n')}`;
  return { system, user };
}

const key = (s) => String(s ?? '').toLowerCase().replace(/^about\s+/, '').replace(/\.(com|io|ai|cloud|co|app|dev|net|org)$/, '').replace(/[^a-z0-9]/g, '');

/**
 * Whether a conversation counts toward a company's page: its frame's venture names that company
 * (`names`: the company's name, page title, website). A conversation about another of the recorder's
 * ventures (a partnership, a side company) never feeds this company's thesis or competitors. A read
 * from before ventures were tagged (no venture) still counts. Pure.
 */
export function aboutCompany(venture, names = []) {
  if (venture == null || venture === '') return true;
  const v = key(venture);
  return !!v && names.map(key).filter(Boolean).some((n) => n === v || (n.length >= 4 && v.includes(n)) || (v.length >= 4 && n.includes(v)));
}

/**
 * What the calls about this company say about us, for its page: what our people said ("ours") and what
 * a teammate said in a call among ourselves or with a partner (a co-founder on the team who is not a
 * member here is read as "learned" about them; it is still our company talking), plus the companies
 * named there. `runs` [{ output }] latest read per call, already only calls about this company;
 * `teammateIds` contact ids marked as teammates. Pure.
 */
export function companyEvidence(runs = [], teammateIds = new Set(), { maxSaid = 60, maxNamed = 25 } = {}) {
  const said = [];
  const named = new Map();
  for (const r of runs) {
    const o = r.output ?? {};
    const team = new Set((o.roster ?? []).filter((p) => p.side === 'us' || teammateIds.has(p.id)).map((p) => p.ref));
    const ourCall = ['internal', 'partner_planning'].includes(o.frame?.type);
    for (const i of o.items ?? []) {
      if (said.length >= maxSaid) break;
      if (i.kind === 'ours' || (ourCall && i.kind === 'learned' && team.has(i.speaker))) said.push(r.date ? `${i.fact} (${r.date})` : i.fact);
    }
    for (const d of o.frame?.discussed ?? []) {
      if (['competitor', 'company'].includes(d?.what) && d.name && !named.has(d.name)) named.set(d.name, { name: d.name, note: d.note ?? null });
    }
  }
  return { said, named: [...named.values()].slice(0, maxNamed) };
}

// ── Competitors ──────────────────────────────────────────────────────────────────────────────
// One page per competitor named on our calls: what they do, where we heard of them, what people say
// about them, how we compare. Built only from calls about this company (aboutCompany), every line
// citing the call it comes from. Shared with the workspace; kept current as calls come in.

export const COMPETITOR_FOLDER = 'Competitors';

/** The comparable form of a name ("Day AI", "day.ai" → "dayai"). Pure. */
export const nameKey = (s) => key(s);

const PLACEHOLDER_VENDOR = /^(unknown|unnamed|unspecified|undisclosed|other|others|another|none|n\/a|various|several|some|competitors?|vendors?|tools?)$/i;

/**
 * A company's name, not a description the reader wrote in its place ("Inbox management platform",
 * "Signal-based website", "Context graph for every GTM agent"): at most four words, and no plain
 * lowercase word after the first. Pure.
 */
export function isBrandName(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return false;
  // A stand-in for a vendor nobody named ("Unknown", "Unnamed tools", "Other"): no company (GET-1815).
  if (PLACEHOLDER_VENDOR.test(words[0])) return false;
  return !words.slice(1).some((w) => /^[a-z][a-z-]{2,}$/.test(w)) && !(words.length > 1 && /^[a-z]{3,}$/.test(words[0]));
}

/** Two name keys for one company: one a longer form of the other, or one letter apart. Pure. */
function sameName(a, b) {
  if (a.length < 5 || b.length < 5) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Marks a competitor page whose company turned out to be no competitor: kept, with its versions, but not shown. */
export const NOT_COMPETITOR_MARK = '<!-- root:not-competitor -->';
const NOT_COMPETITOR_RE = /^\s*NOT A COMPETITOR:?\s*(.*)$/i;
/** The writer's answer when the calls show they are no competitor: the reason, else null. Pure. */
export const notCompetitor = (md) => { const m = NOT_COMPETITOR_RE.exec(String(md ?? '').trim().split('\n')[0] ?? ''); return m ? (m[1].trim() || 'not a competitor') : null; };
/** The body that keeps a page but marks it as no competitor. Pure. */
export const asNotCompetitor = (body, why) => `${NOT_COMPETITOR_MARK}\n> Not a competitor: ${why}\n\n${withoutDraft(String(body ?? '').replace(NOT_COMPETITOR_MARK, '').replace(/^\s*>\s*Not a competitor:[^\n]*\n+/m, ''))}`;
export const isNotCompetitor = (body) => afterFront(body).trimStart().startsWith(NOT_COMPETITOR_MARK);

/**
 * What our calls say about each competitor. `runs` [{ date, output }] (one per call, latest read),
 * already only calls about this company. A competitor is anyone the frame lists as "competitor";
 * evidence is that note plus every item whose fact, context or quote names them, and every item about
 * them ("x:<Name>"). Returns [{ name, key, calls: [dates], evidence: [{ date, kind, text, quote, from }] }],
 * most-heard first. Pure.
 */
export function competitorEvidence(runs = []) {
  const byKey = new Map();
  for (const r of runs) {
    for (const d of r.output?.frame?.discussed ?? []) {
      if (d?.what !== 'competitor' || !d.name) continue;
      const clean = String(d.name).replace(/\s*\(.*?\)\s*/g, ' ').trim();
      if (!isBrandName(clean)) continue;
      const k0 = key(clean);
      if (!k0) continue;
      // One company under two spellings ("PandaDoc" / "Panadoc", "Athena" / "Athena HQ") is one page.
      const k = byKey.has(k0) ? k0 : [...byKey.keys()].find((x) => sameName(x, k0)) ?? k0;
      const c = byKey.get(k) ?? { name: clean, key: k, calls: [], evidence: [], spellings: {} };
      c.spellings[clean] = (c.spellings[clean] ?? 0) + 1;
      if (!c.calls.includes(r.date)) c.calls.push(r.date);
      if (d.note) c.evidence.push({ date: r.date, kind: 'named', text: d.note, quote: null, from: null });
      byKey.set(k, c);
    }
  }
  for (const c of byKey.values()) {
    c.name = Object.entries(c.spellings).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
    delete c.spellings;
  }
  for (const r of runs) {
    for (const i of r.output?.items ?? []) {
      const hay = `${i.fact ?? ''} ${i.context ?? ''} ${i.quote ?? ''}`;
      const aboutKey = typeof i.about === 'string' && i.about.startsWith('x:') ? key(i.about.slice(2)) : null;
      for (const c of byKey.values()) {
        const named = aboutKey === c.key || new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hay);
        if (!named) continue;
        if (!c.calls.includes(r.date)) c.calls.push(r.date);
        c.evidence.push({ date: r.date, kind: i.kind, text: [i.fact, i.context].filter(Boolean).join(' '), quote: i.quote || null, from: i.from ?? null });
      }
    }
  }
  return [...byKey.values()].map((c) => ({ ...c, calls: c.calls.sort() })).sort((a, b) => b.evidence.length - a.evidence.length || a.name.localeCompare(b.name));
}

const SHAPE_COMPETITOR = `# <Competitor name>

<One sentence: what they do and for whom, as far as the sources show.>

**Why a competitor:** <the call that shows it, in one line. *(call: <YYYY-MM-DD>)*>

## What they do
<1-3 bullets.>

## Where we hear of them
<One bullet per call: who brought them up and why. *(call: <YYYY-MM-DD>)*>

## What people say about them
<What prospects, customers or partners like or dislike about them. Leave the section out when nobody said.>

## How we compare
<Where we differ and how our people answer when they come up, from the calls and our company page.
Only what the sources say. Leave the section out when nothing does.>`;

/** A competitor's page from what our calls say about them (and the page as it stands, when updating). */
export function buildCompetitorPagePrompt({ ourCompany = null, about = '', competitor, current = '' }) {
  const system = `You write the page a sales memory keeps about one competitor, so that everyone on the team and
every agent knows who they are and how we compare. Write ONLY what the sources say; never add what you
know about the company from elsewhere, never guess a price, a customer or a feature. Every bullet cites the
call it comes from. What the sources do not show is left out without a word: never write "the sources do not
say". Short, plain, fact first. English.

First decide from the calls whether they are a competitor at all. A competitor does what OUR COMPANY
does (its "What we do") for OUR buyer (its "Our buyer"), and the calls show it: that buyer uses or
weighs them for the same job or compares us to them, or our people call them a rival or say they do
what we do. A buyer saying they are also talking to them, got an offer, quote or pitch from them, use
them for that job today or tried them is that buyer weighing them; it is enough on its own. Everything else is NOT a competitor, however often it comes up, whatever the industry:
a tool or supplier for another job, even one our buyers use or we work with (their software, their
bank, lawyers or advisers, a service they buy for something else); a company one of our buyers
competes with; a creator, community, publication or person; a company we only take ideas from (their
website, design, writing, pricing); a category rather than a company.
When the calls do not clearly show it, they are not. When they are not, answer with exactly one line:
"NOT A COMPETITOR: <why, in a few words>". Otherwise write the
page, Markdown in exactly this shape:

${SHAPE_COMPETITOR}

${current ? 'Update the page below with what the calls add or change. Keep everything still true, word for word.' : 'Write the page from the calls.'}
Answer with the page only, or with that one line.`;
  const user = `Competitor: ${competitor.name}${ourCompany ? ` · we are ${ourCompany}` : ''}
${about ? `\nOUR COMPANY (for how we compare)\n${about}\n` : ''}${current ? `\nTHE PAGE NOW\n${current}\n` : ''}
WHAT OUR CALLS SAY ABOUT THEM (oldest first)
${competitor.evidence.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 60)
    .map((e) => `- ${e.date} · ${e.kind}${e.from ? ` (from ${e.from})` : ''}: ${e.text}${e.quote ? ` “${e.quote}”` : ''}`).join('\n')}`;
  return { system, user };
}

/** A page's first heading, or null. Pure. */
export const pageTitle = (md) => /^#\s+(.+)$/m.exec(String(md ?? ''))?.[1]?.trim() ?? null;

/** The sections of a page by heading: { '': intro, 'Ventures': '…' }. Pure. */
export function pageSections(md) {
  const out = {};
  let key = '';
  for (const line of withoutDraft(md).split('\n')) {
    const h = /^##\s+(.+)$/.exec(line);
    if (h) { key = h[1].trim(); out[key] = ''; continue; }
    if (/^#\s/.test(line)) continue;
    out[key] = `${out[key] ?? ''}${line}\n`;
  }
  for (const k of Object.keys(out)) out[k] = out[k].trim();
  return out;
}

/**
 * What a read gets about us: the company in a few lines, and the person who recorded the call with
 * their ventures and people. Reviewed or not; at most `max` characters. Pure.
 */
export function whoWeAreDigest({ about = null, profile = null, max = 3200 }) {
  const parts = [];
  if (about) {
    const s = pageSections(about);
    parts.push([`Our company: ${pageTitle(about)?.replace(/^About\s+/i, '') ?? ''}. ${s[''] ?? ''}`.trim(),
      s['What we do'] && `What we do:\n${s['What we do'].split('\n').slice(0, 4).join('\n')}`,
      s["Who it's for"] && `Who it's for:\n${s["Who it's for"].split('\n').slice(0, 3).join('\n')}`,
      s['Our thesis'] && `Our thesis:\n${s['Our thesis']}`,
      s['Around us'] && `Around us (similar or adjacent companies):\n${s['Around us']}`,
      s['Names we\'re heard as'] && `Names we are heard as: ${s['Names we\'re heard as'].replace(/\n/g, ' ')}`].filter(Boolean).join('\n'));
  }
  if (profile) {
    const s = pageSections(profile);
    parts.push([`Who recorded this: ${pageTitle(profile) ?? ''}. ${s[''] ?? ''}`.trim(),
      s.Ventures && `Their ventures (a call can be about any one of them):\n${s.Ventures}`,
      s['People around them'] && `People around them:\n${s['People around them']}`].filter(Boolean).join('\n'));
  }
  const text = parts.join('\n\n').replace(/\s*\*\(calls:[^)]*\)\*/g, '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The confirmed pages for a read: the workspace's About us file and `userId`'s profile (a file in
 * PROFILE_FOLDER shared with them alone), as whoWeAreDigest text, '' when there is neither.
 */
export async function whoWeAreFor(sb, ws, userId = null) {
  const [about, profile] = await Promise.all([
    sb.from('workspace_context_files').select('body').eq('workspace_id', ws).eq('kind', 'about').maybeSingle().then(r => r.data?.body ?? null, () => null),
    userId
      ? sb.from('workspace_context_files').select('body').eq('workspace_id', ws).eq('folder', PROFILE_FOLDER).contains('shared_user_ids', [userId])
        .order('updated_at', { ascending: false }).limit(1).then(r => r.data?.[0]?.body ?? null, () => null)
      : null,
  ]);
  return whoWeAreDigest({ about, profile });
}
