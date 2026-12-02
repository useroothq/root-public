// The AI fills a workspace's own fields (GET-1113, GET-1115). A field marked "filled by AI" in
// Settings > Data model is read from every call: its description is the instruction, its options
// are the only answers, and every value carries the words from the call that support it. A value a
// person set is theirs and is never overwritten (an asserted claim is sticky); nothing said,
// nothing written. Pure: the prompt and the checked answer. The worker reads and writes.

import { checkEmail, checkPhone } from './contactFields.mjs';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const TYPE_HELP = {
  text: 'short text',
  number: 'a number, digits only',
  currency: 'an amount, digits only, no currency sign',
  date: 'a date as YYYY-MM-DD',
  boolean: 'true or false',
  select: 'exactly one of the options',
  multi_select: 'a list of the options',
  url: 'a web address',
  email: 'an email address',
  phone: 'a phone number, with its country code when the call gives one',
};
const OBJECT_NAME = { company: 'Company', person: 'Person', deal: 'Deal' };

/** A value checked to its field's type: { value } or { error }. The API's own check, for the worker. */
export function checkAiValue(field, raw) {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { error: 'empty' };
  switch (field.type) {
    case 'number':
    case 'currency': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,\s$€£]/g, ''));
      return Number.isFinite(n) ? { value: n } : { error: 'not_a_number' };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { value: raw };
      const s = String(raw).toLowerCase().trim();
      if (['true', 'yes'].includes(s)) return { value: true };
      if (['false', 'no'].includes(s)) return { value: false };
      return { error: 'not_a_boolean' };
    }
    case 'date': {
      const s = String(raw).trim().slice(0, 10);
      return ISO_DATE.test(s) && !Number.isNaN(Date.parse(s)) ? { value: s } : { error: 'not_a_date' };
    }
    case 'url': {
      const s = String(raw).trim();
      if (/\s/.test(s) || !s.includes('.')) return { error: 'not_a_url' };
      try { return { value: new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).toString().replace(/\/$/, '') }; }
      catch { return { error: 'not_a_url' }; }
    }
    case 'email': return checkEmail(raw);
    case 'phone': return checkPhone(raw);
    case 'select': {
      const s = String(Array.isArray(raw) ? raw[0] : raw).trim().toLowerCase();
      const hit = (field.options ?? []).find(o => o.toLowerCase() === s);
      return hit ? { value: hit } : { error: 'not_an_option' };
    }
    case 'multi_select': {
      const out = [];
      for (const v of Array.isArray(raw) ? raw : String(raw).split(',')) {
        const hit = (field.options ?? []).find(o => o.toLowerCase() === String(v).trim().toLowerCase());
        if (hit && !out.includes(hit)) out.push(hit);
      }
      return out.length ? { value: out } : { error: 'not_an_option' };
    }
    default: {
      const s = String(raw).replace(/\s+/g, ' ').trim().slice(0, 500);
      return s ? { value: s } : { error: 'empty' };
    }
  }
}

/**
 * The prompt. `records` are the call's records, each { ref, object, name }; `fields` maps an object
 * to its AI fields [{ key, label, type, options, description }]. Pure.
 */
export function buildAiFieldsPrompt({ records, fields, transcript, title = null, occurredAt = null }) {
  const blocks = [];
  for (const r of records) {
    const fs = fields[r.object] ?? [];
    if (!fs.length) continue;
    blocks.push([
      `${OBJECT_NAME[r.object] ?? r.label ?? String(r.object).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} "${r.name || 'unnamed'}" (record ${r.ref}):`,
      ...fs.map(f => `- ${f.key} (${f.label}): ${TYPE_HELP[f.type] ?? 'short text'}${f.options?.length ? `; options: ${f.options.join(' | ')}` : ''}${f.description ? `. ${f.description}` : ''}`),
    ].join('\n'));
  }
  const head = [title ? `Call: ${title}` : null, occurredAt ? `Date: ${String(occurredAt).slice(0, 10)}` : null].filter(Boolean).join('\n');
  return {
    system:
      'You fill fields on CRM records from a sales call. Give a value ONLY when the call states it plainly; never guess, ' +
      'estimate or carry over what was not said. Each value needs the exact words from the call that support it, copied ' +
      'verbatim. Use only the records and fields listed. Leave out every field the call does not answer: an empty list ' +
      'is a good answer.\n\n' + blocks.join('\n\n') +
      '\n\nAnswer ONLY with JSON: {"values":[{"record":"<record>","field":"<field key>","value":<value>,"quote":"<words from the call>"}]}',
    user: `${head ? `${head}\n\n` : ''}Transcript:\n${String(transcript ?? '').slice(0, 60_000)}`,
  };
}

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The model's answer, checked: known records and fields only, one value per field and record,
 * typed to the field, and a quote that is really in the transcript. Pure.
 * Returns [{ ref, key, value, quote }].
 */
export function parseAiFieldsAnswer(text, { records, fields, transcript }) {
  let obj = null;
  try { const t = String(text ?? ''); obj = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch { return []; }
  const byRef = new Map(records.map(r => [r.ref, r]));
  const said = squash(transcript);
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(obj?.values) ? obj.values : []) {
    const record = byRef.get(String(v?.record ?? '').trim());
    if (!record) continue;
    const field = (fields[record.object] ?? []).find(f => f.key === String(v?.field ?? '').trim());
    if (!field) continue;
    const tag = `${record.ref}|${field.key}`;
    if (seen.has(tag)) continue;
    const quote = String(v?.quote ?? '').trim();
    const q = squash(quote);
    if (q.length < 3 || !said.includes(q)) continue;   // words the call never had are no evidence
    const checked = checkAiValue(field, v?.value);
    if (checked.error) continue;
    seen.add(tag);
    out.push({ ref: record.ref, key: field.key, value: checked.value, quote });
  }
  return out;
}

// ---- One field, one record, its past calls (GET-1165): the test run and the backfill ----

const CALL_CHARS = 16_000;
const ALL_CHARS = 60_000;

/**
 * The prompt for one field on one record, read over that record's past calls, newest first.
 * `calls` are [{ title, date, text }]. The model answers from the newest call that states it. Pure.
 */
export function buildFieldFillPrompt({ field, record, calls }) {
  let budget = ALL_CHARS;
  const blocks = [];
  calls.forEach((c, i) => {
    if (budget <= 0) return;
    const text = String(c.text ?? '').slice(0, Math.min(CALL_CHARS, budget));
    budget -= text.length;
    blocks.push(`=== Call ${i + 1}: ${c.title || 'Call'}${c.date ? ` (${String(c.date).slice(0, 10)})` : ''} ===\n${text}`);
  });
  const what = `${OBJECT_NAME[record.object] ?? record.label ?? 'Record'} "${record.name || 'unnamed'}"`;
  return {
    system:
      `You fill one field on a CRM record from its past sales calls. The record: ${what}.\n` +
      `The field: ${field.label} — ${TYPE_HELP[field.type] ?? 'short text'}` +
      `${field.options?.length ? `; options: ${field.options.join(' | ')}` : ''}.\n` +
      `${field.description ? `How to fill it: ${field.description}\n` : ''}` +
      'The calls are listed newest first. Answer from the NEWEST call that states it plainly; never guess, estimate ' +
      'or carry over what was not said. Copy the exact words from that call that support it. If no call answers it, ' +
      'say so: no answer is a good answer.\n\n' +
      'Answer ONLY with JSON: {"value":<value or null>,"call":<call number>,"quote":"<words from that call>","reason":"<one short sentence>"}',
    user: blocks.join('\n\n') || '(no calls)',
  };
}

/**
 * The model's answer for one field, checked: typed to the field, from a listed call, and a quote
 * that is really in that call. Pure. Returns { value, quote, call (0-based), reason } or
 * { value: null, reason } when nothing was found or the answer didn't hold up.
 */
export function parseFieldFillAnswer(text, { field, calls }) {
  let obj = null;
  try { const t = String(text ?? ''); obj = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch { return { value: null, reason: 'The answer could not be read.' }; }
  const reason = String(obj?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  if (obj?.value === null || obj?.value === undefined || obj?.value === '') return { value: null, reason: reason ?? 'No call says it.' };
  const i = Number(obj?.call) - 1;
  const call = Number.isInteger(i) ? calls[i] : null;
  if (!call) return { value: null, reason: 'The answer named no call.' };
  const quote = String(obj?.quote ?? '').trim();
  const q = squash(quote);
  if (q.length < 3 || !squash(call.text).includes(q)) return { value: null, reason: 'The words it quoted are not in the call.' };
  const checked = checkAiValue(field, obj.value);
  if (checked.error) return { value: null, reason: `The answer didn't fit the field (${checked.error.replace(/_/g, ' ')}).` };
  return { value: checked.value, quote, call: i, reason };
}
