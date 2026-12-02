// Home (GET-1361): what the workspace's memory holds, a small picture of it, and what changed this
// week. Everything here is read for one viewer with the Memory page's own rules (viewerScope): a point
// shows only when the viewer may read the facts behind it, a record only when it is not hidden.
import { factVisible } from '@useroothq/core';
import { memoryTopics, affiliations } from '@useroothq/core';

const { beliefVisible } = memoryTopics;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const DAY = 86_400_000;
export const CHANGES_SHOWN = 12;
export const GRAPH_COMPANIES = 7;
export const GRAPH_PEOPLE_PER = 3;

/**
 * Points whose words changed in the window, newest first, one row per point: what it said before and
 * what it says now. A point the viewer may not read, or on a hidden record, is left out. Pure.
 * `history` rows { belief_id, text, changed_at }; `beliefs` Map id → current belief; `topics` Map id → name.
 */
export function changesOf({ history, beliefs, topics, scope, limit = CHANGES_SHOWN }) {
  return allChangesOf({ history, beliefs, topics, scope }).slice(0, limit);
}

/** Every change in the window, newest first (Home shows how many there were). Pure. */
export function allChangesOf({ history, beliefs, topics, scope }) {
  const newest = new Map();
  for (const h of history ?? []) {
    const cur = newest.get(h.belief_id);
    if (!cur || String(h.changed_at) > String(cur.changed_at)) newest.set(h.belief_id, h);
  }
  const out = [];
  for (const h of newest.values()) {
    const b = beliefs.get(h.belief_id);
    if (!b || !topics.has(b.topic_id)) continue;
    if (!beliefVisible(b, scope.visibleFacts, scope.currentFacts, scope.blockedFacts)) continue;
    if (b.scope_entity_id && scope.hidden.has(b.scope_entity_id)) continue;
    const before = String(h.text ?? '').trim(), now = String(b.text ?? '').trim();
    if (!before || !now || before === now) continue;
    out.push({
      belief_id: b.id, topic_id: b.topic_id, topic: topics.get(b.topic_id),
      record: b.scope_entity_id ? { id: b.scope_entity_id, name: scope.names.get(b.scope_entity_id) ?? null, kind: scope.kinds?.get(b.scope_entity_id) ?? null } : null,
      before, now, changed_at: h.changed_at,
    });
  }
  return out.sort((a, b) => String(b.changed_at).localeCompare(String(a.changed_at)));
}

/**
 * The picture: the most recently worked companies, each with its most recent people, and the lines
 * between them. Hidden records stay out. Pure. Rows from entity_list_rows.
 */
export function graphOf({ companies, people, hidden }) {
  const cos = (companies ?? []).filter(c => !hidden.has(c.entity_id)).slice(0, GRAPH_COMPANIES);
  const ids = new Set(cos.map(c => c.entity_id));
  const per = new Map();
  for (const p of people ?? []) {
    if (hidden.has(p.entity_id) || !ids.has(p.company_id)) continue;
    const list = per.get(p.company_id) ?? [];
    if (list.length < GRAPH_PEOPLE_PER) list.push(p);
    per.set(p.company_id, list);
  }
  const nodes = cos.map(c => ({ id: c.entity_id, kind: 'company', name: c.name ?? null, domain: c.domain ?? null }));
  const edges = [];
  for (const [co, list] of per) for (const p of list) {
    nodes.push({ id: p.entity_id, kind: 'person', name: p.name ?? null });
    edges.push({ from: p.entity_id, to: co });
  }
  return { nodes, edges };
}

/**
 * The week's shifts as chips (GET-1363): one per shared topic, or per record for a record's own
 * points, with how many points changed and when last. Newest first. Pure.
 */
export function shiftedOf(changes, limit = 12) {
  const by = new Map();
  for (const c of changes) {
    const key = c.record ? `record:${c.record.id}` : `topic:${c.topic_id}`;
    const g = by.get(key) ?? (c.record
      ? { kind: 'record', id: c.record.id, name: c.record.name ?? c.topic, record_kind: c.record.kind ?? null, count: 0, last_at: c.changed_at }
      : { kind: 'topic', id: c.topic_id, name: c.topic, count: 0, last_at: c.changed_at });
    g.count++;
    if (String(c.changed_at) > String(g.last_at)) g.last_at = c.changed_at;
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => String(b.last_at).localeCompare(String(a.last_at))).slice(0, limit);
}

/** Everything Home needs. `scope` from memoryTopics' viewerScope; `ctx` the viewer read context. */
export async function homeMemory(db, ws, { scope, ctx, userId, now = Date.now(), days = 7 }) {
  const since = new Date(now - days * DAY).toISOString();
  const count = async (q) => { const { count: n, error } = await q; if (error) throw error; return n ?? 0; };
  const mine = (q) => (userId ? q.or(`owner_user_id.is.null,owner_user_id.eq.${userId}`) : q.is('owner_user_id', null));

  const [companies, people, deals, meetings, emails, topicRows, history, newTopics] = await Promise.all([
    // Counted, not read: a read stops at 1,000 rows.
    count(db.from('entity_list_rows').select('entity_id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('kind', 'account')),
    count(db.from('entity_list_rows').select('entity_id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('kind', 'person')),
    count(db.from('entity_list_rows').select('entity_id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('kind', 'deal')),
    count(mine(db.from('observations').select('id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('kind', 'event').eq('property', 'interaction.meeting_held'))),
    count(mine(db.from('observations').select('id', { count: 'exact', head: true }).eq('workspace_id', ws).eq('kind', 'event').in('property', ['interaction.email_sent', 'interaction.email_received']))),
    db.from('memory_topics').select('id, name, kind').eq('workspace_id', ws).limit(5000).then(must),
    db.from('memory_belief_history').select('belief_id, text, changed_at').eq('workspace_id', ws).gte('changed_at', since).order('changed_at', { ascending: false }).limit(300).then(must),
    db.from('memory_topics').select('id, name, kind, fact_count, created_at').eq('workspace_id', ws).gte('created_at', since).neq('kind', 'record').order('created_at', { ascending: false }).limit(20).then(must),
  ]);

  const beliefIds = [...new Set(history.map(h => h.belief_id))];
  const beliefs = new Map();
  for (let i = 0; i < beliefIds.length; i += 200) {
    const rows = must(await db.from('memory_beliefs').select('id, topic_id, scope_entity_id, text, source_claim_ids, status, audience')
      .eq('workspace_id', ws).eq('status', 'current').in('id', beliefIds.slice(i, i + 200)));
    for (const b of rows) beliefs.set(b.id, b);
  }
  const topics = new Map(topicRows.map(t => [t.id, t.name]));
  const every = allChangesOf({ history, beliefs, topics, scope });
  const changes = every.slice(0, CHANGES_SHOWN);

  // Who left, joined or moved this week, as this viewer may see it (GET-1359).
  let moves = [];
  try {
    const rows = must(await db.from('entity_affiliations').select('*').eq('workspace_id', ws).is('archived_at', null).gte('said_at', since).order('said_at', { ascending: false }).limit(50));
    moves = rows.filter(r => factVisible({ visibility: r.visibility, owner_user_id: r.owner_user_id }, ctx) && !scope.hidden.has(r.person_entity_id))
      .slice(0, 6).map(r => ({ person: { id: r.person_entity_id, name: scope.names.get(r.person_entity_id) ?? null }, company: r.company_name,
        change: r.change, status: r.status, label: affiliations.affiliationLabel({ ...r, ended_at: r.status === 'former' ? r.said_at : null, started_at: r.status === 'current' ? r.said_at : null, changed_at: r.said_at }), said_at: r.said_at }));
  } catch { moves = []; }   // before the GET-1359 migration

  // Less the records hidden from this viewer, by kind.
  const hiddenOf = (kind) => [...scope.hidden].filter(id => scope.kinds?.get(id) === kind).length;
  const visibleCount = (total, kind) => Math.max(0, total - hiddenOf(kind));
  // Points and topics the viewer can read in the workspace's Memory.
  const shared = await memoryTopics.topicList(db, ws, scope).catch(() => []);
  return {
    counts: {
      companies: visibleCount(companies, 'company'), contacts: visibleCount(people, 'person'), deals, meetings, emails,
      topics: shared.length, points: shared.reduce((n, t) => n + (t.beliefs ?? 0), 0),
    },
    changes,
    changes_total: every.length,
    shifted: shiftedOf(every),
    new_topics: newTopics.filter(t => shared.some(s => s.id === t.id)).slice(0, 4).map(t => ({ id: t.id, name: t.name, created_at: t.created_at, points: shared.find(s => s.id === t.id)?.beliefs ?? 0 })),
    moves,
    since,
  };
}
