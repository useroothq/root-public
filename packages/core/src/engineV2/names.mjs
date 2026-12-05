// Is a spoken name a name worth a record (GET-1172)? Shared by Identity's "Not on file yet" and
// engine v2's filing, which decides what becomes a mention. Pure.


import { isGenericSpeaker } from '../memory/lines.js';

// Words that come up as a "name" but are no one in particular.
const GENERIC = new Set([
  'friend', 'friends', 'lawyer', 'lawyers', 'girlfriend', 'boyfriend', 'wife', 'husband', 'family', 'mom', 'dad', 'mother', 'father',
  'brother', 'sister', 'boss', 'manager', 'team', 'client', 'clients', 'customer', 'customers', 'investor', 'investors', 'founder',
  'founders', 'cofounder', 'co-founder', 'someone', 'somebody', 'everyone', 'people', 'guy', 'guys', 'contact', 'partner', 'partners',
  'agency', 'company', 'startup', 'the company', 'the client', 'the team', 'speaker', 'prospect', 'prospects', 'lead', 'leads',
]);
const STOP_START = /^(the|a|an|my|our|his|her|their|some|this|that|x|y)\b/i;

// Small words a real name can hold in lowercase ("Ludwig van Beethoven", "Banco do Brasil").
const PARTICLES = new Set(['de', 'da', 'do', 'dos', 'das', 'del', 'della', 'di', 'du', 'la', 'le', 'van', 'von', 'der', 'den', 'ter', 'bin', 'al', 'el', 'of', 'y', 'e', 'and']);
// Roles and relations: "Immigration Lawyer", "Student Advisor" are someone, not a name.
const ROLE_WORDS = /\b(advisor|adviser|lawyer|attorney|accountant|cpa|mentor|mentors|father|mother|dad|mom|brother|sister|stepdad|stepmom|girlfriend|boyfriend|wife|husband|son|daughter|uncle|aunt|cousin|friend|colleague|boss|manager|assistant|recruiter|teacher|professor|doctor|landlord|neighbou?r|roommate|client|customer|investor|founder|team)s?\b/i;

/**
 * Is this a name worth a record: proper-noun-like, short, not a generic word, a pair, a possessive
 * ("Bennet's girlfriend", "Claire's CPA") or a role ("Immigration lawyer"). Only a specific name
 * gets a row; "my girlfriend Kylie" later is Kylie. Pure.
 */
export function isNameLike(spoken) {
  const s = String(spoken ?? '').trim();
  if (!s || s.length > 60) return false;
  if (GENERIC.has(s.toLowerCase())) return false;
  if (isGenericSpeaker(s)) return false;                                   // "Speaker 2", "Them", "Me" (GET-1808)
  if (/[()[\]]/.test(s)) return false;                                      // "Prospect (unnamed)": a description, not a name
  if (/['’]s\b/i.test(s)) return false;                                   // a possessive: someone's someone
  if (ROLE_WORDS.test(s)) return false;
  // Every word capitalised (or a particle, a number, an acronym): "International student advisor" is not.
  if (s.split(/\s+/).slice(1).some(w => /^\p{Ll}/u.test(w) && !PARTICLES.has(w.toLowerCase()))) return false;
  if (/\band\b|&|,|\//i.test(s) && !/^[A-Z][\w.]*( ?& ?[A-Z][\w.]*)+$/.test(s)) return false;   // "X and Y", "girlfriend and family"
  if (STOP_START.test(s) && s.split(/\s+/).length > 1) return false;
  const words = s.split(/\s+/);
  if (words.length > 5) return false;
  return /^\p{Lu}/u.test(words[0]) || /^[a-z0-9-]+\.[a-z]{2,}$/i.test(s);   // "Michael", "YHA", "rarecraft.com"
}
