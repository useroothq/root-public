// Email and Phone fields (GET-1217). One check for every path that writes a value: a person in a
// table, a CSV import, an agent, the AI filling a field from a call. An email is refused when it is
// malformed; a phone number is stored one way (E.164 when it has a country, its digits when it
// doesn't, `;ext=` for an extension) so the app can show it one way and dial it. Pure.

// Dot-atom local part (RFC 5322, no quoted forms), at most 64 characters.
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
// Domain labels: letters, digits, inner hyphens; a top-level label of two or more letters.
const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TLD = /^[A-Za-z]{2,63}$/;

/** { value } with the domain lowercased, or { error: 'not_an_email' }. */
export function checkEmail(raw) {
  const s = String(raw ?? '').trim().replace(/^mailto:/i, '');
  if (s.length > 254) return { error: 'not_an_email' };
  const at = s.lastIndexOf('@');
  if (at < 1 || s.indexOf('@') !== at) return { error: 'not_an_email' };
  const local = s.slice(0, at);
  const labels = s.slice(at + 1).split('.');
  if (local.length > 64 || !LOCAL.test(local)) return { error: 'not_an_email' };
  if (labels.length < 2 || !labels.every(l => LABEL.test(l)) || !TLD.test(labels[labels.length - 1])) return { error: 'not_an_email' };
  return { value: `${local}@${labels.join('.').toLowerCase()}` };
}

// What a phone number may be written with: digits and the usual separators, one leading + (or 00),
// and an extension at the end ("ext. 42", "x42", "#42").
const PHONE = /^(\+|00)?[\d\s().\-/]+$/;
const EXT = /\s*(?:;\s*ext=|(?:ext\.?|extension|x|#)\s*)(\d{1,6})$/i;

/** { value } as E.164 (+ and digits) or national digits, `;ext=N` kept, or { error: 'not_a_phone' }. */
export function checkPhone(raw) {
  let s = String(raw ?? '').trim().replace(/^tel:/i, '');
  let ext = '';
  const e = s.match(EXT);
  if (e) { ext = `;ext=${e[1]}`; s = s.slice(0, e.index).trim(); }
  if (!PHONE.test(s)) return { error: 'not_a_phone' };
  const international = s.startsWith('+') || s.startsWith('00');
  let digits = s.replace(/\D/g, '');
  if (s.startsWith('00')) digits = digits.slice(2);
  if (digits.length < 7 || digits.length > 15) return { error: 'not_a_phone' };
  if (international) return { value: `+${digits}${ext}` };
  // The North American shape: ten digits with an area code that starts 2 to 9, or the same after a 1.
  if (/^[2-9]\d{9}$/.test(digits)) return { value: `+1${digits}${ext}` };
  if (/^1[2-9]\d{9}$/.test(digits)) return { value: `+${digits}${ext}` };
  return { value: `${digits}${ext}` };
}
