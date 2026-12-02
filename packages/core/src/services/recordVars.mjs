// What a workflow on a record reads (GET-1212, GET-1213, GET-1214). Pure, shared by the step runner
// (automationRun.mjs) and the record runner (recordWorkflows.mjs), so neither imports the other's file.

/** A value as text: a list joined, nothing as null. Pure. */
export function fmtValue(v) {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return v.map(x => String(x)).join(', ') || null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** {{record.name}}, {{record.<field key>}}, {{record.id}}, {{record.object}}: the record the run is on. */
export function recordVars(record) {
  if (!record?.id) return {};
  const out = { 'record.id': record.id, 'record.name': record.name ?? null, 'record.object': record.object_label ?? record.object ?? null };
  for (const [k, v] of Object.entries(record.values ?? {})) {
    if (/^[A-Za-z_][\w-]*$/.test(k) && !(`record.${k}` in out)) out[`record.${k}`] = fmtValue(v);
  }
  return out;
}

const MAX_PAYLOAD_VARS = 300;
const PAYLOAD_TEXT = 8000;

/**
 * What a webhook sent, as variables (GET-1212): {{payload}} is the whole body as JSON, and every
 * leaf is {{payload.a.b}}; a list of plain values reads as one comma-separated value. Pure.
 */
export function payloadVars(payload) {
  if (payload === null || payload === undefined) return {};
  const out = { payload: JSON.stringify(payload).slice(0, PAYLOAD_TEXT) };
  let n = 0;
  const walk = (v, path, depth) => {
    if (n >= MAX_PAYLOAD_VARS || depth > 6) return;
    if (Array.isArray(v)) {
      if (v.every(x => x === null || typeof x !== 'object')) { out[path] = fmtValue(v.filter(x => x !== null)); n++; return; }
      v.slice(0, 20).forEach((x, i) => walk(x, `${path}.${i}`, depth + 1));
      return;
    }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) if (/^[\w-]+$/.test(k)) walk(x, `${path}.${k}`, depth + 1);
      return;
    }
    out[path] = fmtValue(v);
    n++;
  };
  if (payload && typeof payload === 'object') walk(payload, 'payload', 0);
  return out;
}

/** The value at a dotted path in a payload ("lead.email", "items.0.id"), or undefined. Pure. */
export function valueAtPath(payload, path) {
  const parts = String(path ?? '').replace(/^payload\./, '').split('.').filter(Boolean);
  if (!parts.length) return undefined;
  let v = payload;
  for (const p of parts) {
    if (v === null || v === undefined || typeof v !== 'object') return undefined;
    v = v[p];
  }
  return v;
}

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
/** The longest a Wait may hold a run. */
export const MAX_WAIT_MS = 90 * 86_400_000;

/** A Wait's duration in ms, at most 90 days; null for a wait for a reply or no duration. Pure. */
export function waitMs(c) {
  if (c?.mode === 'until_reply') return null;
  const n = Number(c?.amount);
  const unit = UNIT_MS[c?.unit] ?? UNIT_MS.days;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(n * unit, MAX_WAIT_MS);
}

/** "1 day", "3 hours". Pure. */
export function waitWords(c) {
  const n = Number(c?.amount) || 0;
  const unit = UNIT_MS[c?.unit] ? c.unit : 'days';
  return `${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`;
}

/** The record as an AI step reads it when nothing else was read first. Pure. */
export function recordContextText(record) {
  if (!record) return '';
  const lines = [`${record.object_label ?? record.object ?? 'Record'}: ${record.name || 'Untitled'}`];
  for (const [k, v] of Object.entries(record.values ?? {})) {
    const t = fmtValue(v);
    if (t !== null) lines.push(`  ${record.labels?.[k] ?? k}: ${t}`);
  }
  return lines.join('\n');
}
