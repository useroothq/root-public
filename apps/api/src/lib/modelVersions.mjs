// Data model history (GET-1173). Every change to a workspace's objects, fields and links is kept as
// one version: each definition it touched, before and after. Undo puts each one back as it was; a
// definition the version added is archived, never deleted, so its values stay. Everything here is
// pure; the router reads and writes the rows.

/** The columns a version keeps, per kind. Anything else (timestamps, who) is not the model. */
export const TRACKED = {
  object: ['label', 'plural', 'icon', 'description', 'archived_at'],
  field: ['label', 'type', 'options', 'description', 'filled_by', 'edit_policy', 'position', 'archived_at', 'config'],
  link: ['from_object', 'to_object', 'label', 'inverse_label', 'cardinality', 'archived_at'],
};
export const KINDS = Object.keys(TRACKED);

/** The tracked columns of a definition row; null for no row. */
export function snap(kind, row) {
  if (!row) return null;
  return Object.fromEntries(TRACKED[kind].map(c => [c, row[c] === undefined ? null : row[c]]));
}

// jsonb hands keys back in its own order, and a timestamp comes back in Postgres's format, so a
// comparison sorts keys and reads an archive time as archived or not.
const stable = (v) => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
const norm = (kind, row) => {
  const s = snap(kind, row);
  if (s) s.archived_at = !!s.archived_at;
  return stable(s);
};

/** Whether two rows hold the same model, on the tracked columns. */
export const sameState = (kind, a, b) => norm(kind, a) === norm(kind, b);

/** Which definition a change is about. */
export const identityOf = (c) => (c.kind === 'field' ? { kind: c.kind, object: c.object, key: c.key } : { kind: c.kind, key: c.key });

/** One step of a version, or null when no tracked column moved. `before` null means it was added. */
export function changeOf(kind, before, after) {
  if (before && after && sameState(kind, before, after)) return null;
  const row = after ?? before;
  return { kind, ...(kind === 'field' ? { object: row.object } : {}), key: row.key, before: snap(kind, before), after: snap(kind, after) };
}

const nameOf = (c) => {
  const s = c.after ?? c.before;
  if (c.kind === 'object') return s.plural || s.label;
  if (c.kind === 'link') return `link ${s.label} (${s.from_object} → ${s.to_object})`;
  return s.label;
};
const verbOf = (c) => {
  if (!c.before) return 'added';
  if (!c.before.archived_at && c.after?.archived_at) return 'archived';
  if (c.before.archived_at && !c.after?.archived_at) return 'restored';
  return 'changed';
};
const listed = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** One line for the history list: "Added Rockets; added Status and Reusable on rocket". */
export function summarize(changes = []) {
  if (!changes.length) return 'No change';
  const groups = new Map();   // "verb|on" → names, in the order they came
  for (const c of changes) {
    const verb = verbOf(c);
    const on = c.kind === 'field' ? c.object : '';
    const g = `${verb}|${on}`;
    if (!groups.has(g)) groups.set(g, []);
    let name = nameOf(c);
    if (verb === 'changed') {
      const moved = TRACKED[c.kind].filter(col => col !== 'archived_at' && stable(c.before?.[col]) !== stable(c.after?.[col]));
      if (moved.length) name += ` (${moved.join(', ')})`;
    }
    groups.get(g).push(name);
  }
  const parts = [...groups].map(([g, names]) => {
    const [verb, on] = g.split('|');
    const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
    return `${verb} ${listed(shown)}${on ? ` on ${on}` : ''}`;
  });
  const line = parts.join('; ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const find = (current, c) => (current[c.kind] ?? []).find(r => r.key === c.key && (c.kind !== 'field' || r.object === c.object));

/**
 * How to undo a version against the model as it is now: { steps, conflicts }. A step is
 * { kind, object?, key, set } to write onto that row. Any conflict means nothing should be written:
 * a definition changed after the version (changed_since) or is not there (missing).
 */
export function undoPlan(version, current, now = new Date().toISOString()) {
  const steps = [];
  const conflicts = [];
  for (const c of [...(version.changes ?? [])].reverse()) {
    const row = find(current, c);
    if (!row) { conflicts.push({ ...identityOf(c), label: (c.after ?? c.before)?.label ?? c.key, reason: 'missing' }); continue; }
    if (!sameState(c.kind, row, c.after)) { conflicts.push({ ...identityOf(c), label: row.label ?? c.key, reason: 'changed_since' }); continue; }
    steps.push({ ...identityOf(c), set: c.before ? { ...c.before } : { archived_at: now } });
  }
  return conflicts.length ? { steps: [], conflicts } : { steps, conflicts };
}
