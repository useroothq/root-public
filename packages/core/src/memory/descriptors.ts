/**
 * Descriptors (GET-1152, cold start): the attributes a speaker points at someone by, read from text
 * in code. "the London team", "my Icelandic friend building a PE OS", "their CRO" are descriptions,
 * not names; each comes back as a few tags:
 *
 *   place:<x>   a city, country or region; a nationality counts as its country ("Icelandic" → iceland)
 *   role:<x>    a title (ceo, cro, founder, head, vp …); "chief revenue officer" → cro
 *   org:<x>     a company: one on file, a known product, an org-shaped name ("Northwind Labs", "Day AI",
 *               "acme.com"). A capitalised person's name is not one (strict, the default); a record's own
 *               text reads loosely (any capitalised word mid-sentence), see DescriptorOptions.
 *   term:<x>    an acronym or a known phrase ("PE", "private equity" → pe; "OS" → os)
 *   word:<x>    a distinctive lowercase noun ("offer", "seed", "logistics"); weak on its own
 *
 * Deterministic and small on purpose: the tags only ever propose a group or a candidate. Nothing links
 * on them; a person accepts a group, or the judge picks with cited words (resolve.ts).
 */
import { normalizeName, soundKey } from './names.js';

export type DescriptorKind = 'place' | 'role' | 'org' | 'term' | 'word';

/** How much one shared tag counts towards "the same one" (groups.ts). */
export const DESCRIPTOR_WEIGHT: Record<DescriptorKind, number> = { place: 3, org: 3, term: 2, role: 2, word: 1 };

const deaccent = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '');

// Places a speaker names, each to one key. Two-word places are matched on the joined text first.
const PLACES: Record<string, string> = {
  london: 'london', paris: 'paris', berlin: 'berlin', munich: 'munich', hamburg: 'hamburg', frankfurt: 'frankfurt',
  amsterdam: 'amsterdam', rotterdam: 'rotterdam', dublin: 'dublin', madrid: 'madrid', barcelona: 'barcelona',
  lisbon: 'lisbon', porto: 'porto', rome: 'rome', milan: 'milan', zurich: 'zurich', geneva: 'geneva', vienna: 'vienna',
  stockholm: 'stockholm', oslo: 'oslo', copenhagen: 'copenhagen', helsinki: 'helsinki', reykjavik: 'reykjavik',
  warsaw: 'warsaw', krakow: 'krakow', prague: 'prague', budapest: 'budapest', brussels: 'brussels', athens: 'athens',
  tallinn: 'tallinn', riga: 'riga', vilnius: 'vilnius', bucharest: 'bucharest', sofia: 'sofia', istanbul: 'istanbul',
  leeds: 'leeds', manchester: 'manchester', birmingham: 'birmingham', bristol: 'bristol', edinburgh: 'edinburgh',
  glasgow: 'glasgow', cambridge: 'cambridge', oxford: 'oxford', belfast: 'belfast', cardiff: 'cardiff',
  boston: 'boston', chicago: 'chicago', austin: 'austin', seattle: 'seattle', denver: 'denver', miami: 'miami',
  atlanta: 'atlanta', dallas: 'dallas', houston: 'houston', toronto: 'toronto', vancouver: 'vancouver',
  montreal: 'montreal', singapore: 'singapore', sydney: 'sydney', melbourne: 'melbourne', tokyo: 'tokyo',
  dubai: 'dubai', bangalore: 'bangalore', bengaluru: 'bangalore', mumbai: 'mumbai', delhi: 'delhi', 'hong kong': 'hong kong',
  'new york': 'new york', nyc: 'new york', 'san francisco': 'san francisco', 'bay area': 'san francisco',
  'los angeles': 'los angeles', 'tel aviv': 'tel aviv', 'sao paulo': 'sao paulo', 'mexico city': 'mexico city',
  // Countries and regions.
  uk: 'uk', britain: 'uk', 'united kingdom': 'uk', england: 'uk', scotland: 'scotland', wales: 'wales',
  ireland: 'ireland', france: 'france', germany: 'germany', spain: 'spain', portugal: 'portugal', italy: 'italy',
  netherlands: 'netherlands', holland: 'netherlands', belgium: 'belgium', switzerland: 'switzerland', austria: 'austria',
  sweden: 'sweden', norway: 'norway', denmark: 'denmark', finland: 'finland', iceland: 'iceland', poland: 'poland',
  estonia: 'estonia', greece: 'greece', turkey: 'turkey', usa: 'us', 'united states': 'us', america: 'us',
  canada: 'canada', mexico: 'mexico', brazil: 'brazil', argentina: 'argentina', india: 'india', china: 'china',
  japan: 'japan', korea: 'korea', australia: 'australia', israel: 'israel', uae: 'uae', nigeria: 'nigeria',
  kenya: 'kenya', 'south africa': 'south africa', nordics: 'nordics', scandinavia: 'nordics', europe: 'europe',
  emea: 'europe', dach: 'dach', benelux: 'benelux', apac: 'apac', latam: 'latam',
  // Nationalities are their country.
  british: 'uk', english: 'uk', scottish: 'scotland', welsh: 'wales', irish: 'ireland', french: 'france',
  german: 'germany', spanish: 'spain', portuguese: 'portugal', italian: 'italy', dutch: 'netherlands',
  belgian: 'belgium', swiss: 'switzerland', austrian: 'austria', swedish: 'sweden', swede: 'sweden',
  norwegian: 'norway', danish: 'denmark', dane: 'denmark', finnish: 'finland', icelandic: 'iceland', icelander: 'iceland',
  polish: 'poland', estonian: 'estonia', greek: 'greece', turkish: 'turkey', american: 'us', canadian: 'canada',
  mexican: 'mexico', brazilian: 'brazil', indian: 'india', chinese: 'china', japanese: 'japan', korean: 'korea',
  australian: 'australia', israeli: 'israel', nigerian: 'nigeria', kenyan: 'kenya', nordic: 'nordics',
  european: 'europe', londoner: 'london', parisian: 'paris', berliner: 'berlin',
};
/** Said only in capitals, never as the lowercase word ("US" the country, not "us"). */
const PLACES_CAPS: Record<string, string> = { US: 'us', SF: 'san francisco', LA: 'los angeles', NY: 'new york' };

const ROLES: Record<string, string> = {
  ceo: 'ceo', cto: 'cto', cfo: 'cfo', cro: 'cro', coo: 'coo', cmo: 'cmo', cpo: 'cpo', cio: 'cio', ciso: 'ciso',
  founder: 'founder', cofounder: 'founder', 'co founder': 'founder', chairman: 'chair', chair: 'chair',
  president: 'president', vp: 'vp', svp: 'vp', evp: 'vp', 'vice president': 'vp', director: 'director',
  md: 'md', 'managing director': 'md', 'managing partner': 'partner', partner: 'partner', head: 'head',
  owner: 'owner', investor: 'investor', advisor: 'advisor', adviser: 'advisor', recruiter: 'recruiter',
  engineer: 'engineer', developer: 'engineer', designer: 'designer', analyst: 'analyst', consultant: 'consultant',
  'chief executive': 'ceo', 'chief executive officer': 'ceo', 'chief technology officer': 'cto',
  'chief financial officer': 'cfo', 'chief revenue officer': 'cro', 'chief operating officer': 'coo',
  'chief marketing officer': 'cmo', 'chief product officer': 'cpo', 'head of sales': 'head sales',
  'head of growth': 'head growth', 'head of revops': 'head revops', 'head of marketing': 'head marketing',
};
/** A record's title is a leader's: these make a company's profile say "CEO Theo Lind". */
export const LEADER_ROLES: ReadonlySet<string> = new Set(['ceo', 'founder', 'cto', 'cro', 'coo', 'cfo', 'president', 'md', 'chair', 'owner']);
/** How a leading role reads on a profile line. */
export const ROLE_LABEL: Record<string, string> = {
  ceo: 'CEO', founder: 'Founder', cto: 'CTO', cro: 'CRO', coo: 'COO', cfo: 'CFO', president: 'President', md: 'MD', chair: 'Chair', owner: 'Owner',
};

const TERMS: Record<string, string> = {
  'private equity': 'pe', 'venture capital': 'vc', 'real estate': 'realestate', 'operating system': 'os',
  'machine learning': 'ai', 'artificial intelligence': 'ai', 'go to market': 'gtm', 'revenue operations': 'revops',
  'job offer': 'offer', 'series a': 'series a', 'series b': 'series b', 'seed round': 'seed',
};
/** Acronyms that are words, not descriptors. */
const NOT_TERMS = new Set(['I', 'OK', 'AM', 'PM', 'TV', 'ID', 'FYI', 'ASAP', 'EOD', 'ETA', 'TBD', 'QA', 'Q1', 'Q2', 'Q3', 'Q4']);

/** Common words: never a distinctive noun, never an org because a sentence started with it. */
const STOP = new Set(`a about above after again against all also am an and any are as at be because been before being below
between both but by can could did do does doing down during each else even ever every few for from further get gets got had has
have having he her here hers herself him himself his how i if in into is it its itself just let like make made many me might
more most much must my myself no nor not now of off on once one only or other our ours ourselves out over own really said same
say says she should so some still such than that the their theirs them themselves then there these they this those though
through to too under until up upon us very was we well were what when where which while who whom whose why will with would yet
you your yours yourself yourselves yes yeah okay ok sure maybe thing things stuff kind sort lot lots bit way ways time times
today tomorrow yesterday week weeks month months year years day days morning evening next last first second new old good great
big small little long short high low right left back already always never often sometimes again soon later early late call
calls called calling meeting meetings meet talk talked talking speak spoke said tell told ask asked asking think thought know
knew want wanted wants need needed needs going go goes went come came coming see saw seen look looked looking work working
worked works take took taking give gave given use used using try tried trying help helped keep kept start started put find
found feel felt seem seemed mean meant send sent sending email emails mail note notes team teams people person guy guys folks
friend friends client clients customer customers company companies business firm office group someone somebody anyone
everyone nobody something anything everything nothing other others another such whole part side end point case fact idea
question questions answer answers problem issue issues plan plans deal deals update updates thing number numbers place
mentioned mention mentions came wants named name based building builds built build running runs ran run doing does about
their there here pretty quite just really actually basically literally probably definitely totally simply`.split(/\s+/).filter(Boolean));

/** Words a sentence or a list can start with that are not a name, in their capitalised form. */
const OPENERS = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February',
  'March', 'April', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Christmas', 'Easter',
  'The', 'A', 'An', 'And', 'But', 'So', 'Or', 'If', 'When', 'We', 'I', 'He', 'She', 'They', 'You',
  'It', 'This', 'That', 'These', 'Those', 'Our', 'Their', 'His', 'Her', 'My', 'Your', 'Yes', 'No', 'Okay', 'Ok', 'Well',
  'Also', 'Then', 'There', 'Here', 'What', 'Who', 'Why', 'How', 'Where', 'Let', 'Maybe', 'Just', 'Mr', 'Mrs', 'Ms', 'Dr']);

const stem = (w: string) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** A word after a name that makes it a company: "Northwind Labs", "Saltmere Capital", "Day AI". */
const ORG_SUFFIXES = new Set(['inc', 'llc', 'ltd', 'labs', 'lab', 'ai', 'capital', 'ventures', 'gmbh', 'corp', 'holdings', 'plc', 'ag', 'bv', 'technologies', 'partners', 'hq']);
/** "acme.com", "fernway.io": a company by its address. */
const DOMAIN_RE = /\b([a-z0-9][a-z0-9-]{1,40})\.(?:com|io|ai|co|net|org|app|dev|so|xyz|tech|cloud|example)\b/gi;
/** Products a speaker names in passing: always a company or a tool, never a person. */
export const KNOWN_PRODUCTS: ReadonlySet<string> = new Set(`hubspot salesforce slack gmail linkedin apollo notion airtable zoom gong attio
pipedrive clay outreach salesloft instantly smartlead lemlist heyreach fireflies fathom granola fellow calendly chatgpt openai anthropic
claude stripe shopify figma github gitlab jira linear zapier n8n intercom zendesk segment posthog mixpanel snowflake databricks google
microsoft amazon aws meta apple whatsapp telegram discord teams excel sheets supabase vercel retool webflow framer canva miro asana
monday clickup trello dropbox docusign pandadoc chargebee quickbooks xero rippling deel gusto brex ramp mercury`.split(/\s+/).filter(Boolean));

export interface DescriptorOptions {
  /** Words taken out: the record's own name, our own names, our people's names. */
  exclude?: string[];
  /**
   * Company words on file (normalised, one word each). In the default, strict mode a capitalised word
   * is an org only when it is one of these, a known product, or shaped like one ("… Labs", "acme.com").
   * A capitalised person's name ("Kormakur", "Tom") is not an org.
   */
  orgs?: Iterable<string>;
  /** The old reading: any capitalised word mid-sentence is an org. Used where a record describes
   *  itself (its profile, its facts), never for grouping what people said. */
  looseOrgs?: boolean;
}

/** The tags in one piece of text. `exclude` takes words out (the record's own name, our own names). */
export function extractDescriptors(raw: string | null | undefined, opts: DescriptorOptions = {}): string[] {
  const text = deaccent(String(raw ?? ''));
  if (!text.trim()) return [];
  const out = new Set<string>();
  const excluded = new Set((opts.exclude ?? []).flatMap(n => normalizeName(n).split(' ')).filter(Boolean));
  const orgs = new Set([...(opts.orgs ?? [])].map(o => o.toLowerCase()));
  const lower = ` ${text.toLowerCase().replace(/[‘’ʼ']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const taken = new Set<string>();
  // A company by its address: "acme.com" is acme.
  for (const m of text.matchAll(DOMAIN_RE)) {
    const label = m[1].toLowerCase();
    if (!excluded.has(label) && !STOP.has(label)) { out.add(`org:${label}`); taken.add(label); }
  }

  // Phrases first: two- and three-word places, roles and terms.
  const phrase = (table: Record<string, string>, kind: DescriptorKind) => {
    for (const [k, v] of Object.entries(table)) {
      if (!k.includes(' ')) continue;
      if (lower.includes(` ${k} `)) { out.add(`${kind}:${v}`); for (const w of k.split(' ')) taken.add(w); }
    }
  };
  phrase(PLACES, 'place');
  phrase(ROLES, 'role');
  phrase(TERMS, 'term');

  // Word by word, keeping the original case for names and acronyms.
  const tokens = text.split(/[^A-Za-z0-9&'’-]+/).map(t => t.replace(/^[-'’]+|[-'’]+$/g, '')).filter(Boolean);
  let sentenceStart = true;
  const starts = new Set<number>();
  {
    // Positions that start a sentence: the first token, and any after . ! ? : or a line break.
    const parts = text.split(/([.!?:\n]+)/);
    let i = 0;
    for (const p of parts) {
      if (/^[.!?:\n]+$/.test(p)) { sentenceStart = true; continue; }
      const ts = p.split(/[^A-Za-z0-9&'’-]+/).map(t => t.replace(/^[-'’]+|[-'’]+$/g, '')).filter(Boolean);
      for (let j = 0; j < ts.length; j++) { if (sentenceStart && j === 0) starts.add(i); i++; }
      if (ts.length) sentenceStart = false;
    }
  }
  tokens.forEach((tok, i) => {
    const w = tok.toLowerCase().replace(/[‘’ʼ']/g, '');
    if (!w || excluded.has(w)) return;
    if (PLACES_CAPS[tok]) { out.add(`place:${PLACES_CAPS[tok]}`); return; }
    if (taken.has(w)) return;
    if (PLACES[w] && !PLACES[w].includes(' ')) { out.add(`place:${PLACES[w]}`); return; }
    const hy = w.replace(/-/g, ' ');
    if (ROLES[hy] || ROLES[w]) { out.add(`role:${ROLES[hy] ?? ROLES[w]}`); return; }
    // An acronym: two to five capitals (a trailing s allowed: "CROs").
    if (/^[A-Z][A-Z0-9]{1,4}s?$/.test(tok) && !NOT_TERMS.has(tok)) {
      const v = tok.endsWith('s') ? w.slice(0, -1) : w;
      out.add(ROLES[v] ? `role:${ROLES[v]}` : `term:${v}`);
      return;
    }
    // A capitalised word: a name. Loose: any of them mid-sentence is an org (a record's own text).
    // Strict: only a company on file, a known product, or a name followed by "Labs", "Inc", "AI" …;
    // a person's name ("Tom", "Kormakur") is no descriptor at all.
    // A product however it is cased ("HubSpot", "LinkedIn"), when it is written as a name.
    if (/^[A-Z]/.test(tok) && KNOWN_PRODUCTS.has(w)) { out.add(`org:${w}`); return; }
    if (/^[A-Z][a-z0-9&-]{2,}$/.test(tok) && !OPENERS.has(tok) && !STOP.has(w)) {
      const next = (tokens[i + 1] ?? '').toLowerCase();
      if (ORG_SUFFIXES.has(w)) return;
      if (orgs.has(w) || KNOWN_PRODUCTS.has(w) || ORG_SUFFIXES.has(next)) { out.add(`org:${w}`); return; }
      if (opts.looseOrgs && !starts.has(i)) out.add(`org:${w}`);
      return;
    }
    if (/^[a-z][a-z-]{3,}$/.test(tok) && !STOP.has(w)) out.add(`word:${stem(w)}`);
  });
  // A tag that is only filler ("org:the", "word:really") says nothing.
  // (A place or a role is never filler: "US" is the country.)
  return [...out].filter(t => !['org', 'word'].includes(descriptorKind(t)) || descriptorValue(t).split(' ').some(v => v.length >= 2 && !STOP.has(v))).sort();
}

export const descriptorKind = (tag: string): DescriptorKind => tag.slice(0, tag.indexOf(':')) as DescriptorKind;
export const descriptorValue = (tag: string): string => tag.slice(tag.indexOf(':') + 1);
/** Tags strong enough to find a record by on their own: everything but a plain word. */
export const isStrongDescriptor = (tag: string): boolean => descriptorKind(tag) !== 'word';

/** One mention's descriptors: its spoken name (when it is a description), its words and why it came up.
 *  Strict about orgs (see DescriptorOptions.orgs): only companies on file, products and org-shaped names. */
export function mentionDescriptors(m: { spoken_name: string; quote?: string | null; why?: string | null }, opts: { exclude?: string[]; orgs?: Iterable<string> } = {}): string[] {
  // The spoken name's own words are matched by sound (groups.ts), not as descriptors, so "Aron
  // Knowtham" said twice does not count twice.
  const exclude = [...(opts.exclude ?? []), m.spoken_name];
  const orgs = [...(opts.orgs ?? [])];
  const tags = new Set<string>(extractDescriptors([m.quote, m.why].filter(Boolean).join('. '), { exclude, orgs }));
  // A description as the name: "the London team" is a place, "their CRO" a role.
  for (const t of extractDescriptors(m.spoken_name, { exclude: opts.exclude, orgs })) {
    const k = descriptorKind(t);
    if (k === 'place' || k === 'role' || k === 'term') tags.add(t);
  }
  return [...tags].sort();
}

/** Capitalised words in a text, lowercased: what might be a company, to look up on file. */
export function nameLikeWords(raw: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const tok of deaccent(String(raw ?? '')).split(/[^A-Za-z0-9&'’-]+/)) {
    const t = tok.replace(/^[-'’]+|[-'’]+$/g, '');
    if (!/^[A-Z][A-Za-z0-9&-]{2,}$/.test(t) || OPENERS.has(t)) continue;
    const w = t.toLowerCase();
    if (!STOP.has(w) && !PLACES[w] && !ROLES[w] && !ORG_SUFFIXES.has(w)) out.add(w);
  }
  return [...out];
}

/** A name's sound key, only when the name looks like a name (not "the London team"). */
export function nameSoundKey(spoken: string, kind: 'person' | 'company'): string | null {
  const n = normalizeName(spoken, kind);
  if (!n || n.split(' ').some(w => STOP.has(w) || PLACES[w] || ROLES[w])) return null;
  return soundKey(spoken, kind) || null;
}
