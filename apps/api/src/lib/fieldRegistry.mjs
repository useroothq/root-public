// Custom data model 1 (GET-1113): which fields a workspace's Company, Person and Deal records have.
// Standard fields ship with the product and are described here; a workspace's own fields are rows
// in `field_definitions`. A custom value is a claim named `field.<key>`, so it carries confidence,
// freshness and history like any other fact. Everything in this file is pure.

import { checkEmail, checkPhone } from '@useroothq/core';

export const OBJECTS = ['company', 'person', 'deal'];
// email and phone (GET-1217): an email is checked on save, a phone number is stored one way.
export const FIELD_TYPES = ['text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url', 'email', 'phone'];
// Fields that read through a relationship, worked out when read (GET-1113, GET-1114).
export const COMPUTED_TYPES = ['lookup', 'rollup'];
export const ROLLUP_FNS = ['count', 'sum', 'avg', 'min', 'max', 'latest', 'earliest'];
export const FILLED_BY = ['person', 'ai', 'crm'];
export const EDIT_POLICIES = ['editable', 'ai_only', 'read_only'];
export const MAX_OPTIONS = 50;
// Option colours (GET-1236): a small palette, readable on light and dark. An option without one gets
// a stable automatic colour in the app. Kept in config.option_colors, so options stay plain strings.
export const TAG_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
const isChoice = (type) => type === 'select' || type === 'multi_select';

// `patch` is the body key the record's existing PATCH route takes, for the standard fields a person
// may change from a table. Name, domain and email resolve identity, so they stay read-only here.
const std = (key, label, type, description, { filled_by = 'crm', edit_policy = 'read_only', patch } = {}) =>
  ({ key, label, type, description, filled_by, edit_policy, ...(patch ? { patch } : {}), standard: true });

export const STANDARD_FIELDS = {
  company: [
    std('name', 'Name', 'text', 'The company\'s name.'),
    std('domain', 'Domain', 'url', 'The company\'s website. It is how a company is recognised.'),
    std('industry', 'Industry', 'text', 'The industry the company sells in.', { edit_policy: 'editable', patch: 'industry' }),
    std('location', 'Location', 'text', 'Where the company is based.', { edit_policy: 'editable', patch: 'location' }),
    std('employee_count', 'Employees', 'number', 'How many people work there.', { edit_policy: 'editable', patch: 'employee_count' }),
    std('people', 'Contacts', 'number', 'People at the company you know.'),
    std('icp_score', 'ICP', 'number', 'How well the company fits your ideal customer.', { filled_by: 'ai', edit_policy: 'ai_only' }),
    std('owner', 'Owner', 'text', 'Who owns the account.'),
    std('last_activity_at', 'Last activity', 'date', 'The latest email, call or meeting.'),
  ],
  person: [
    std('name', 'Name', 'text', 'The person\'s name.'),
    std('email', 'Email', 'text', 'Their work email. It is how a person is recognised.'),
    std('job_title', 'Job title', 'text', 'Their role.', { edit_policy: 'editable', patch: 'jobTitle' }),
    std('company', 'Company', 'text', 'Where they work.'),
    std('linkedin_url', 'LinkedIn', 'url', 'Their LinkedIn profile.', { edit_policy: 'editable', patch: 'linkedinUrl' }),
    std('country', 'Country', 'text', 'Where they are based.', { edit_policy: 'editable', patch: 'country' }),
    std('icp_score', 'ICP', 'number', 'How well they fit your ideal customer.', { filled_by: 'ai', edit_policy: 'ai_only' }),
    std('last_activity_at', 'Last activity', 'date', 'The latest email, call or meeting.'),
  ],
  deal: [
    std('name', 'Name', 'text', 'The deal\'s name.'),
    std('amount', 'Amount', 'currency', 'What the deal is worth.'),
    std('stage', 'Stage', 'select', 'Where the deal is in the pipeline.'),
    std('close_date', 'Close date', 'date', 'When the deal is expected to close.'),
    std('owner', 'Owner', 'text', 'Who owns the deal.'),
  ],
};

export const propertyOf = (key) => `field.${key}`;

const slug = (label) => String(label ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** A key for a new field from its label: never a standard key or one already taken. */
export function fieldKeyFor(label, object, taken = new Set()) {
  let base = slug(label);
  // A key starts with a letter: "2024 budget" becomes "budget_2024".
  const lead = base.match(/^([0-9_]+)(.*)$/);
  if (lead) base = `${lead[2].replace(/^_+/, '')}_${lead[1].replace(/_+$/, '')}`.replace(/^_+|_+$/g, '');
  base = (base || 'field').slice(0, 32);
  if (base.length < 2) base = `${base}_field`;
  const reserved = new Set((STANDARD_FIELDS[object] ?? [{ key: 'name' }]).map(f => f.key));
  let key = base;
  for (let n = 2; taken.has(key) || reserved.has(key); n++) key = `${base}_${n}`;
  return key;
}

const cleanOptions = (options) => {
  const seen = new Set();
  const out = [];
  for (const o of Array.isArray(options) ? options : []) {
    // An option may come as { label, color } (GET-1236); it is stored as its label.
    const v = String((o && typeof o === 'object' ? o.label ?? o.name : o) ?? '').trim().slice(0, 80);
    if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); }
  }
  return out.slice(0, MAX_OPTIONS);
};

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A real ISO 4217 code, upper-cased, or null (GET-1236). */
export function normalizeCurrency(raw) {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(s)) return null;
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : null;
  return !known || known.includes(s) ? s : null;
}

/**
 * The option colours a field keeps: `base` (what it has) pruned to `options`, then colours given as
 * options { label, color }, then an `option_colors` map (null takes one back to automatic).
 * { colors } or { error }: a colour outside the palette, or one for an option the field lacks.
 */
function optionColors(options, { rawOptions, map, base = {} } = {}) {
  const byName = new Map(options.map(o => [o.toLowerCase(), o]));
  const out = Object.fromEntries(Object.entries(base ?? {}).filter(([o, c]) => options.includes(o) && TAG_COLORS.includes(c)));
  const set = (name, color) => {
    const opt = byName.get(String(name ?? '').trim().toLowerCase());
    if (!opt) return 'not_an_option';
    if (color === null || color === '') { delete out[opt]; return null; }
    if (!TAG_COLORS.includes(color)) return 'bad_color';
    out[opt] = color;
    return null;
  };
  for (const o of Array.isArray(rawOptions) ? rawOptions : []) {
    if (o && typeof o === 'object' && o.color !== undefined) { const e = set(o.label ?? o.name, o.color); if (e) return { error: e }; }
  }
  if (map !== undefined && map !== null) {
    if (typeof map !== 'object' || Array.isArray(map)) return { error: 'bad_color' };
    for (const [name, color] of Object.entries(map)) { const e = set(name, color); if (e) return { error: e }; }
  }
  return { colors: out };
}

/**
 * A new field from what an admin typed: { field } or { error }. `taken` holds the object's keys
 * already in use (archived ones too, so an old value is never read as a new field's).
 */
export function normalizeField(input = {}, taken = new Set(), objects = new Set(OBJECTS), ctx = null) {
  const object = input.object;
  if (!objects.has(object)) return { error: 'bad_object' };
  const label = text(input.label, 60);
  if (!label) return { error: 'label_required' };
  const type = input.type;
  if (COMPUTED_TYPES.includes(type)) {
    const { config, error } = computedConfig(object, type, input.config ?? input, ctx);
    if (error) return { error };
    return {
      field: {
        object, key: fieldKeyFor(label, object, taken), label, type, options: [], config,
        description: text(input.description, 500), filled_by: 'person', edit_policy: 'read_only',
      },
    };
  }
  if (!FIELD_TYPES.includes(type)) return { error: 'bad_type' };
  const options = type === 'select' || type === 'multi_select' ? cleanOptions(input.options) : [];
  if ((type === 'select' || type === 'multi_select') && !options.length) return { error: 'options_required' };
  // Option colours and a currency (GET-1236) live in config; a field without either has none, as before.
  const config = {};
  if (isChoice(type)) {
    const { colors, error } = optionColors(options, { rawOptions: input.options, map: input.option_colors ?? input.config?.option_colors });
    if (error) return { error };
    if (Object.keys(colors).length) config.option_colors = colors;
  }
  if (type === 'currency') {
    const raw = input.currency ?? input.config?.currency;
    if (raw !== undefined && raw !== null && raw !== '') {
      const code = normalizeCurrency(raw);
      if (!code) return { error: 'bad_currency' };
      config.currency = code;
    }
  }
  return {
    field: {
      object,
      key: fieldKeyFor(label, object, taken),
      label,
      type,
      options,
      ...(Object.keys(config).length ? { config } : {}),
      description: text(input.description, 2000),
      filled_by: FILLED_BY.includes(input.filled_by) ? input.filled_by : 'person',
      edit_policy: EDIT_POLICIES.includes(input.edit_policy) ? input.edit_policy : 'editable',
    },
  };
}

/** What an admin may change on a field. The type never changes under its values. */
export function fieldPatch(input = {}, current = {}, ctx = null) {
  const patch = {};
  // A rollup's "Only where" condition (GET-1234) changes inside its config; null clears it.
  if ('where' in input && current.type === 'rollup') {
    const cfg = current.config ?? {};
    const { where, error } = rollupWhere(input.where, ctx?.fieldsOf?.(cfg.to) ?? [], cfg.to);
    if (error) return { error };
    const { where: _old, ...rest } = cfg;
    patch.config = where ? { ...rest, where } : rest;
  }
  if ('label' in input) {
    const label = text(input.label, 60);
    if (!label) return { error: 'label_required' };
    patch.label = label;
  }
  if ('description' in input) patch.description = text(input.description, 2000);
  if ('filled_by' in input && FILLED_BY.includes(input.filled_by)) patch.filled_by = input.filled_by;
  if ('edit_policy' in input && EDIT_POLICIES.includes(input.edit_policy)) patch.edit_policy = input.edit_policy;
  if ('options' in input && (current.type === 'select' || current.type === 'multi_select')) {
    const options = cleanOptions(input.options);
    if (!options.length) return { error: 'options_required' };
    patch.options = options;
  }
  // Option colours (GET-1236): set, or taken back with null; renamed or removed options lose theirs.
  if (isChoice(current.type)) {
    const map = input.option_colors ?? input.config?.option_colors;
    const base = current.config?.option_colors ?? {};
    const { colors, error } = optionColors(patch.options ?? current.options ?? [], { rawOptions: patch.options ? input.options : null, map, base });
    if (error) return { error };
    if (map !== undefined || JSON.stringify(colors) !== JSON.stringify(base)) {
      const { option_colors: _old, ...rest } = current.config ?? {};
      patch.config = { ...rest, ...(Object.keys(colors).length ? { option_colors: colors } : {}) };
    }
  }
  if (current.type === 'currency' && ('currency' in input || input.config?.currency !== undefined)) {
    const raw = 'currency' in input ? input.currency : input.config.currency;
    const { currency: _old, ...rest } = current.config ?? {};
    if (raw === null || raw === '') patch.config = rest;
    else {
      const code = normalizeCurrency(raw);
      if (!code) return { error: 'bad_currency' };
      patch.config = { ...rest, currency: code };
    }
  }
  if ('position' in input && Number.isInteger(input.position)) patch.position = input.position;
  return { patch };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

/** A value checked against its field: { value } (null clears it) or { error }. */
export function coerceValue(field, raw) {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { value: null };
  if (Array.isArray(raw) && !raw.length) return { value: null };
  switch (field.type) {
    case 'number':
    case 'currency': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,\s$€£]/g, ''));
      return Number.isFinite(n) ? { value: n } : { error: 'not_a_number' };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { value: raw };
      const s = String(raw).toLowerCase();
      if (['true', 'yes', '1'].includes(s)) return { value: true };
      if (['false', 'no', '0'].includes(s)) return { value: false };
      return { error: 'not_a_boolean' };
    }
    case 'date': {
      const s = String(raw).trim();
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
      const s = String(raw).trim();
      const hit = (field.options ?? []).find(o => o.toLowerCase() === s.toLowerCase());
      return hit ? { value: hit } : { error: 'not_an_option' };
    }
    case 'multi_select': {
      const out = [];
      for (const v of Array.isArray(raw) ? raw : [raw]) {
        const hit = (field.options ?? []).find(o => o.toLowerCase() === String(v).trim().toLowerCase());
        if (!hit) return { error: 'not_an_option' };
        if (!out.includes(hit)) out.push(hit);
      }
      return { value: out.length ? out : null };
    }
    default:
      return { value: String(raw).trim().slice(0, 2000) || null };
  }
}

/** One object's fields: standard first, then the workspace's own in their order. */
export function mergeFields(object, rows = [], { archived = false } = {}) {
  const own = rows
    .filter(r => r.object === object && (archived || !r.archived_at))
    .map(r => ({
      key: r.key, label: r.label, type: r.type, options: r.options ?? [], description: r.description ?? '',
      filled_by: r.filled_by ?? 'person', edit_policy: COMPUTED_TYPES.includes(r.type) ? 'read_only' : r.edit_policy ?? 'editable',
      ...(COMPUTED_TYPES.includes(r.type) ? { config: r.config ?? {} } : styleOf(r.config)),
      position: r.position ?? null, created_by: r.created_by ?? null, created_at: r.created_at ?? null,
      archived_at: r.archived_at ?? null, standard: false,
    }))
    .sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.label.localeCompare(b.label));
  return [...(STANDARD_FIELDS[object] ?? []), ...own];
}

/** A plain field's colours and currency (GET-1236), when it has any: { config } or nothing. */
function styleOf(config) {
  const out = {};
  if (config?.option_colors && Object.keys(config.option_colors).length) out.option_colors = config.option_colors;
  if (config?.currency) out.currency = config.currency;
  return Object.keys(out).length ? { config: out } : {};
}

export const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);

// ---- Objects (GET-1115) and links between them (GET-1114) ----

export const BUILTIN_OBJECTS = [
  { key: 'company', label: 'Company', plural: 'Companies', icon: 'building', description: 'The companies you sell to.', standard: true },
  { key: 'person', label: 'Person', plural: 'People', icon: 'user', description: 'The people at them.', standard: true },
  { key: 'deal', label: 'Deal', plural: 'Deals', icon: 'handshake', description: 'What you are selling them.', standard: true },
];
export const OBJECT_ICONS = ['box', 'package', 'map', 'flag', 'star', 'folder', 'tag', 'briefcase', 'calendar', 'file', 'layers', 'target'];

// The links the product keeps itself (the `relationships` table's types). Read-only in Settings.
export const BUILTIN_LINKS = [
  { key: 'works_at', from_object: 'person', to_object: 'company', label: 'Company', inverse_label: 'People', cardinality: 'one', standard: true },
  { key: 'belongs_to', from_object: 'deal', to_object: 'company', label: 'Company', inverse_label: 'Deals', cardinality: 'one', standard: true },
  { key: 'stakeholder_of', from_object: 'person', to_object: 'deal', label: 'Deals', inverse_label: 'Stakeholders', cardinality: 'many', standard: true },
  { key: 'subsidiary_of', from_object: 'company', to_object: 'company', label: 'Parent company', inverse_label: 'Subsidiaries', cardinality: 'one', standard: true },
];

const pluralOf = (label) => (/[^aeiou]y$/i.test(label) ? `${label.slice(0, -1)}ies` : /(s|x|ch|sh)$/i.test(label) ? `${label}es` : `${label}s`);

/** A key unique among `taken`, from a label, starting with a letter. */
function keyFrom(label, taken, fallback) {
  let base = slug(label);
  const lead = base.match(/^([0-9_]+)(.*)$/);
  if (lead) base = `${lead[2].replace(/^_+/, '')}_${lead[1].replace(/_+$/, '')}`.replace(/^_+|_+$/g, '');
  base = (base || fallback).slice(0, 32);
  if (base.length < 2) base = `${base}_${fallback}`;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/** A new object from what an admin typed: { object } or { error }. */
export function normalizeObject(input = {}, taken = new Set()) {
  const label = text(input.label, 40);
  if (!label) return { error: 'label_required' };
  const all = new Set([...taken, ...BUILTIN_OBJECTS.map(o => o.key), 'workspace']);
  return {
    object: {
      key: keyFrom(label, all, 'object'),
      label,
      plural: text(input.plural, 40) || pluralOf(label),
      icon: OBJECT_ICONS.includes(input.icon) ? input.icon : 'box',
      description: text(input.description, 500),
    },
  };
}

export function objectPatch(input = {}) {
  const patch = {};
  if ('label' in input) { const v = text(input.label, 40); if (!v) return { error: 'label_required' }; patch.label = v; }
  if ('plural' in input) { const v = text(input.plural, 40); if (v) patch.plural = v; }
  if ('icon' in input && OBJECT_ICONS.includes(input.icon)) patch.icon = input.icon;
  if ('description' in input) patch.description = text(input.description, 500);
  return { patch };
}

/** A new link between two known objects: { link } or { error }. */
export function normalizeLink(input = {}, known = new Set(), taken = new Set()) {
  if (!known.has(input.from_object) || !known.has(input.to_object)) return { error: 'bad_object' };
  const label = text(input.label, 40);
  if (!label) return { error: 'label_required' };
  const all = new Set([...taken, ...BUILTIN_LINKS.map(l => l.key)]);
  return {
    link: {
      key: keyFrom(`${input.from_object} ${label}`, all, 'link'),
      from_object: input.from_object,
      to_object: input.to_object,
      label,
      inverse_label: text(input.inverse_label, 40) || pluralOf(input.from_object),
      cardinality: input.cardinality === 'many' ? 'many' : 'one',
    },
  };
}

/** Every object (built-ins, then the workspace's own), each with its fields. A custom object starts
 *  with a Name field, the one every record has. */
export function objectList(objectRows = [], fieldRows = [], { archived = false } = {}) {
  const own = objectRows.filter(o => archived || !o.archived_at).map(o => ({
    key: o.key, label: o.label, plural: o.plural, icon: o.icon ?? 'box', description: o.description ?? '',
    created_at: o.created_at ?? null, archived_at: o.archived_at ?? null, standard: false,
  }));
  const list = [...BUILTIN_OBJECTS, ...own].map(o => ({
    ...o,
    fields: o.standard
      ? mergeFields(o.key, fieldRows, { archived })
      : [std('name', 'Name', 'text', `The ${o.label.toLowerCase()}'s name.`, { filled_by: 'person', edit_policy: 'editable' }),
        ...mergeFields(o.key, fieldRows, { archived }).filter(f => !f.standard)],
  }));
  // A lookup or rollup reads in the currency and colours of the field it reads, as they are now (GET-1236).
  const target = (c) => list.find(o => o.key === c?.to)?.fields.find(f => f.key === c?.field);
  for (const o of list) {
    o.fields = o.fields.map(f => {
      if (!COMPUTED_TYPES.includes(f.type) || !f.config?.field || f.config.fn === 'count') return f;
      const t = target(f.config);
      const extra = {
        ...(f.config.result_type === 'currency' && t?.config?.currency ? { currency: t.config.currency } : {}),
        ...(isChoice(f.config.result_type) && t?.config?.option_colors ? { option_colors: t.config.option_colors } : {}),
      };
      return Object.keys(extra).length ? { ...f, config: { ...f.config, ...extra } } : f;
    });
  }
  return list;
}

export function linkList(rows = [], { archived = false } = {}) {
  return [
    ...BUILTIN_LINKS,
    ...rows.filter(l => archived || !l.archived_at).map(l => ({
      key: l.key, from_object: l.from_object, to_object: l.to_object, label: l.label, inverse_label: l.inverse_label,
      cardinality: l.cardinality, archived_at: l.archived_at ?? null, standard: false,
    })),
  ];
}

// ---- Records of custom objects (GET-1115) and links between records (GET-1114) ----

/** Which object an entity is: a built-in's type, or a record's own object key. */
export function objectOfEntity(entity) {
  if (!entity) return null;
  return entity.type === 'record' ? entity.object ?? null : entity.type;
}

/** A record's name: trimmed text, required, at most 200 characters. */
export function recordName(input) {
  const name = typeof input === 'string' ? input.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return name ? { name } : { error: 'name_required' };
}

/** The relationships.type a custom link's rows carry. */
export const linkType = (key) => `link:${key}`;

/** Whether `from` may link to `to` through this link: null when it may, else the error. */
export function checkLink(link, from, to) {
  if (!link || link.standard || link.archived_at) return 'link_not_found';
  if (!from || !to) return 'not_found';
  if (from.id === to.id) return 'same_record';
  if (objectOfEntity(from) !== link.from_object || objectOfEntity(to) !== link.to_object) return 'wrong_object';
  return null;
}

/** How a linked record reads: a person by first and last name, anything else by its name. */
export function displayName(type, claims = {}) {
  if (type === 'person') {
    const full = [claims.first_name, claims.last_name].filter((v) => typeof v === 'string' && v.trim()).join(' ').trim();
    return full || (typeof claims.name === 'string' ? claims.name : '') || '';
  }
  return typeof claims.name === 'string' ? claims.name : '';
}

/** Which object a name points at, by key, label or plural, any case: its key, or null. Pure. */
export function resolveObjectRef(ref, objects = []) {
  const s = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
  if (!s) return null;
  const hit = objects.find(o => o.key === s) ?? objects.find(o => o.label?.toLowerCase() === s || o.plural?.toLowerCase() === s);
  return hit?.key ?? null;
}


// ---- Lookups and rollups (GET-1113, GET-1114) ----

/**
 * What a lookup or rollup reads: { link, dir, field, fn, to, result_type }, checked against the
 * workspace's links and the other object's fields. `ctx` is { links, fieldsOf(object) }. `link` may
 * be the link's key or its name as this object sees it. Pure.
 */
export function computedConfig(object, type, input = {}, ctx = null) {
  if (!ctx) return { error: 'bad_config' };
  const want = text(input.link ?? input.through, 80).toLowerCase();
  const sides = [];
  for (const l of ctx.links ?? []) {
    if (l.standard || l.archived_at) continue;
    if (l.from_object === object) sides.push({ l, dir: 'out', name: l.label, to: l.to_object, many: l.cardinality === 'many' });
    if (l.to_object === object) sides.push({ l, dir: 'in', name: l.inverse_label, to: l.from_object, many: true });
  }
  const side = sides.find(x => x.l.key === want && (!input.dir || x.dir === input.dir))
    ?? sides.find(x => String(x.name ?? '').toLowerCase() === want);
  if (!side) return { error: 'bad_link' };
  const fn = type === 'rollup' ? (ROLLUP_FNS.includes(input.fn) ? input.fn : 'count') : null;
  // A custom object's Name, any of its own fields, or a standard field with a claim behind it.
  const readable = (f) => !f.standard || f.key === 'name' || !!STANDARD_CLAIM[side.to]?.[f.key];
  const targetFields = (ctx.fieldsOf(side.to) ?? []).filter(readable);
  const fieldWant = text(input.field, 60).toLowerCase();
  let target = null;
  if (fn !== 'count') {
    target = targetFields.find(f => f.key === fieldWant) ?? targetFields.find(f => f.label?.toLowerCase() === fieldWant);
    if (!target || COMPUTED_TYPES.includes(target.type)) return { error: 'bad_field' };
    if (['sum', 'avg'].includes(fn) && !['number', 'currency'].includes(target.type)) return { error: 'not_a_number' };
  }
  // A rollup may count or sum only some linked records: those whose select field is one of the
  // given values (GET-1234), e.g. Status in [Refunded].
  let where = null;
  if (type === 'rollup' && input.where) {
    const w = rollupWhere(input.where, ctx.fieldsOf(side.to) ?? [], side.to);
    if (w.error) return { error: w.error };
    where = w.where;
  }
  const result_type = type === 'lookup' ? target.type
    : fn === 'count' ? 'number'
    : ['sum', 'avg'].includes(fn) ? target.type
    : target.type;   // min, max, latest, earliest keep the field's own type
  return {
    config: {
      link: side.l.key, dir: side.dir, to: side.to, many: side.many,
      field: target?.key ?? null, fn, result_type,
      property: !target ? null : target.key === 'name' ? 'name' : target.standard ? STANDARD_CLAIM[side.to][target.key] : propertyOf(target.key),
      options: target?.options ?? [],
      ...(where ? { where } : {}),
    },
  };
}

/**
 * A rollup's condition from { field, in: [...] }: { where: { field, property, in } }, { where: null }
 * when there is none, or { error: 'bad_where' }. `field` is a select or multi-select field of the
 * linked object, by key or label; each value must be one of its options (any case). Pure.
 */
export function rollupWhere(input, targetFields = [], to = null) {
  if (input === null || input === undefined || input === false) return { where: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'bad_where' };
  const want = text(input.field, 60).toLowerCase();
  const values = (Array.isArray(input.in) ? input.in : input.in != null ? [input.in] : [])
    .map(v => String(v ?? '').trim()).filter(Boolean);
  if (!want && !values.length) return { where: null };
  const f = targetFields.find(x => x.key === want) ?? targetFields.find(x => x.label?.toLowerCase() === want);
  if (!f || !['select', 'multi_select'].includes(f.type)) return { error: 'bad_where' };
  const property = f.standard ? STANDARD_CLAIM[to]?.[f.key] : propertyOf(f.key);
  if (!property || !values.length) return { error: 'bad_where' };
  const options = f.options ?? [];
  const out = [];
  for (const v of values) {
    const hit = options.length ? options.find(o => o.toLowerCase() === v.toLowerCase()) : v.slice(0, 80);
    if (!hit) return { error: 'bad_where' };
    if (!out.includes(hit)) out.push(hit);
  }
  return { where: { field: f.key, property, in: out.slice(0, MAX_OPTIONS) } };
}

/** Whether a linked record's value passes a rollup's condition. No condition passes all. Pure. */
export function passesWhere(where, value) {
  if (!where) return true;
  const want = new Set((where.in ?? []).map(v => String(v).toLowerCase()));
  const have = (Array.isArray(value) ? value : [value]).filter(v => v !== null && v !== undefined).map(v => String(v).toLowerCase());
  return have.some(v => want.has(v));
}

/** The claims behind the standard fields a lookup or rollup may read. `name` is the record's name. */
export const STANDARD_CLAIM = {
  company: { name: 'name', industry: 'industry', location: 'location', employee_count: 'employee_count' },
  person: { name: 'name', job_title: 'job_title', country: 'country' },
  deal: { name: 'name', amount: 'value', stage: 'stage', close_date: 'close_date' },
};

const asNumber = (v) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[,\s$€£]/g, '')));

/**
 * A lookup's or rollup's value from the linked records' values (one entry per linked record,
 * newest link first). Pure. A lookup through a "one" link is that one value; through "many", the
 * list of them.
 */
export function computeValue(config, values = []) {
  const present = values.filter(v => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
  if (!config.fn) {
    if (!config.many) return present[0] ?? null;
    const flat = present.flatMap(v => (Array.isArray(v) ? v : [v]));
    return flat.length ? [...new Set(flat.map(String))] : null;
  }
  switch (config.fn) {
    case 'count': return values.length;
    case 'sum': case 'avg': {
      const nums = present.map(asNumber).filter(Number.isFinite);
      if (!nums.length) return null;
      const sum = nums.reduce((a, b) => a + b, 0);
      return config.fn === 'sum' ? sum : Math.round((sum / nums.length) * 100) / 100;
    }
    case 'min': case 'max': {
      if (!present.length) return null;
      if (['number', 'currency'].includes(config.result_type)) {
        const nums = present.map(asNumber).filter(Number.isFinite);
        return nums.length ? (config.fn === 'min' ? Math.min(...nums) : Math.max(...nums)) : null;
      }
      const sorted = present.map(String).sort();
      return config.fn === 'min' ? sorted[0] : sorted[sorted.length - 1];
    }
    case 'latest': return present[0] ?? null;
    case 'earliest': return present[present.length - 1] ?? null;
    default: return null;
  }
}
