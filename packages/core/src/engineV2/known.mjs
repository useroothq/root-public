// The known companies and people a conversation names (GET-1900): the records we already have whose
// name is said in the text, so Read can point at one by ref ("k1") instead of writing a bare name that
// code matches afterwards. Never the whole CRM: only names that appear, at most KNOWN_MAX.
//
// A name counts when it is said whole (a full name, a company name, a domain, a confirmed alias). A
// company is also found by its first word ("Wyndrel" for "Wyndrel Data") when exactly one company
// starts with it and the word is said capitalised. A first name alone ("Dana") counts only when the
// person's own company is named in the text too and nobody else there has that first name. A name two
// records share is left out: never a guess between them. Our own members are "us", never known.
// Someone excluded (on the call) still holds their name: a namesake of theirs at another company is
// never listed, nor anyone by a first name one of them or one of us has (their name is all over the
// transcript, starting with the speaker labels).
//
// Pure: the caller loads the records.

export const KNOWN_MAX = 30;

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const flat = (s) => norm(s).replace(/ /g, '');
const MAX_GRAM = 6;
const MATCH_RANK = { name: 0, alias: 1, prefix: 2, first_name: 3 };
/** A known record found by its whole name or a confirmed alias is certain; by a prefix or a first name it is likely. */
export const knownIsCertain = (k) => k?.match === 'name' || k?.match === 'alias';

/** Every run of 1..MAX_GRAM words in the text, with the first word index it starts at. */
function gramsOf(text) {
  const words = norm(text).split(' ').filter(Boolean);
  const at = new Map();
  for (let i = 0; i < words.length; i++) {
    let g = '';
    for (let n = 0; n < MAX_GRAM && i + n < words.length; n++) {
      g = n ? `${g} ${words[i + n]}` : words[i];
      if (!at.has(g)) at.set(g, i);
    }
  }
  return at;
}

/** The words said with a capital first letter, normalised, with where each is first said. */
function capitalsOf(text, grams) {
  const caps = new Set();
  for (const m of String(text ?? '').matchAll(/\p{Lu}[\p{L}\p{N}]*/gu)) caps.add(norm(m[0]));
  return (w) => caps.has(w) && grams.has(w);
}

/**
 * The records a conversation names. `text` the transcript; `companies` [{ id, name, domain, industry }];
 * `people` [{ id, first_name, last_name, email, job_title, company, company_id }]; `aliases` confirmed
 * [{ entity_id, spoken }]; `members` our people [{ name, email }]; `exclude` ids never to list (the
 * people on the call, teammates). Returns at most `max` [{ ref, id, name, kind, role, match }] in the
 * order they are first said; ref is k1, k2, …; match is name | alias | prefix | first_name. Pure.
 */
export function pickKnown(text, { companies = [], people = [], aliases = [], members = [], exclude = [], max = KNOWN_MAX } = {}) {
  if (!String(text ?? '').trim()) return [];
  const grams = gramsOf(text);
  const capital = capitalsOf(text, grams);
  const skip = new Set(exclude);
  const own = new Set(members.flatMap(m => [m.email, m.name, m.email?.split('@')[0]]).filter(Boolean).map(flat));
  const isOwn = (p) => [p.email, [p.first_name, p.last_name].filter(Boolean).join(' '), p.email?.split('@')[0]].filter(Boolean).some(x => own.has(flat(x)));
  // Excluded records stay in, marked: they still hold their names, so a namesake is never taken for them.
  const records = new Map();
  for (const c of companies) if (c?.id && (c.name || c.domain)) records.set(c.id, { id: c.id, kind: 'company', name: c.name || c.domain, role: c.industry ? String(c.industry) : null, excluded: skip.has(c.id) });
  for (const p of people) {
    if (!p?.id || isOwn(p)) continue;
    const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
    if (!name) continue;
    const role = [p.job_title, p.company && `at ${p.company}`].filter(Boolean).join(' ') || null;
    records.set(p.id, { id: p.id, kind: 'person', name, role, first: norm(p.first_name), companyName: norm(p.company), companyId: p.company_id ?? null, excluded: skip.has(p.id) });
  }
  // First names said for someone on the call or one of us: never a third party's first name here.
  const takenFirsts = new Set([...[...records.values()].filter(r => r.kind === 'person' && r.excluded).map(r => r.first),
    ...members.map(m => norm(String(m.name ?? '').split(/\s+/)[0]))].filter(Boolean));

  // Each spoken form → the records it names. A form two records share names neither.
  const forms = new Map();
  const add = (form, rec, match) => {
    const k = norm(form);
    if (k.length < 3) return;
    const list = forms.get(k) ?? [];
    if (!list.some(x => x.rec.id === rec.id)) list.push({ rec, match });
    forms.set(k, list);
  };
  for (const r of records.values()) {
    if (r.kind === 'company') {
      add(r.name, r, 'name');
      const c = companies.find(x => x.id === r.id);
      if (c?.domain && /\./.test(c.domain)) add(c.domain, r, 'name');
    } else if (r.name.includes(' ')) add(r.name, r, 'name');   // a person by their full name only
  }
  for (const a of aliases) { const r = records.get(a?.entity_id); if (r && a.spoken) add(a.spoken, r, 'alias'); }

  const found = new Map();   // id → { rec, match, at }
  const take = (rec, match, at) => {
    // Where it is first said; how it was matched, the surest way it was (a full name beats its prefix).
    const had = found.get(rec.id);
    found.set(rec.id, { rec, match: had && MATCH_RANK[had.match] <= MATCH_RANK[match] ? had.match : match, at: had ? Math.min(had.at, at) : at });
  };
  for (const [form, list] of forms) {
    if (list.length !== 1 || list[0].rec.excluded || !grams.has(form)) continue;
    // A one-word name is said as a name (capitalised), never as the common word it may also be.
    if (!form.includes(' ') && !capital(form)) continue;
    take(list[0].rec, list[0].match, grams.get(form));
  }

  // A company by its first word: exactly one company starts with it, no record is named it whole.
  const firstWords = new Map();
  for (const r of records.values()) {
    if (r.kind !== 'company') continue;
    const words = norm(r.name).split(' ');
    if (words.length < 2 || words[0].length < 4) continue;
    firstWords.set(words[0], [...(firstWords.get(words[0]) ?? []), r]);
  }
  for (const [w, list] of firstWords) {
    if (list.length !== 1 || list[0].excluded || forms.has(w) || !capital(w)) continue;
    take(list[0], 'prefix', grams.get(w));
  }

  // A person by their first name, when their company is named here too and nobody else there shares it.
  const companiesSaid = new Set([...found.values()].filter(f => f.rec.kind === 'company').map(f => f.rec.id));
  const namesSaid = new Set([...found.values()].filter(f => f.rec.kind === 'company').map(f => norm(f.rec.name)));
  const byFirst = new Map();
  for (const r of records.values()) {
    if (r.kind !== 'person' || r.excluded || !r.first || r.first.length < 3 || found.has(r.id) || takenFirsts.has(r.first)) continue;
    if (!(companiesSaid.has(r.companyId) || (r.companyName && namesSaid.has(r.companyName)))) continue;
    const key = `${r.companyId ?? r.companyName}|${r.first}`;
    byFirst.set(key, [...(byFirst.get(key) ?? []), r]);
  }
  const allFirst = new Map();
  for (const r of records.values()) if (r.kind === 'person' && r.first) allFirst.set(`${r.companyId ?? r.companyName}|${r.first}`, (allFirst.get(`${r.companyId ?? r.companyName}|${r.first}`) ?? 0) + 1);
  for (const [key, list] of byFirst) {
    const w = key.split('|')[1];
    if (list.length !== 1 || allFirst.get(key) !== 1 || !capital(w)) continue;
    take(list[0], 'first_name', grams.get(w));
  }

  return [...found.values()].sort((a, b) => a.at - b.at).slice(0, max)
    .map(({ rec, match }, n) => ({ ref: `k${n + 1}`, id: rec.id, name: rec.name, kind: rec.kind, role: rec.role ?? null, match }));
}

/** The KNOWN block's lines: "k1 Wyndrel Data · company · logistics software". Pure. */
export function renderKnown(known = []) {
  return known.map(k => [`${k.ref} ${k.name}`, k.kind, k.role].filter(Boolean).join(' · ')).join('\n');
}

/** The promises on file, as the PROMISES block's lines. `promises` [{ id, deliverable, fact, to, by, when, on }]. Pure. */
export function renderPromises(promises = []) {
  return promises.map(p => {
    const by = [p.by, p.when && p.when !== p.by ? `(${p.when})` : null].filter(Boolean).join(' ');
    return [`${p.id} ${p.deliverable || p.fact}`, p.to && `to ${p.to}`, by && `by ${by}`, p.on && `made ${p.on}`].filter(Boolean).join(' · ');
  }).join('\n');
}
