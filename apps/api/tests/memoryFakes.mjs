// memory_for_entity (migration 2026_11_03_memory_functions.sql) for the fake PostgREST in
// fakeRestTables.mjs: the record, its people if it is a company, and everything merged into them;
// Linked and Probably rows only, no joke, hypothetical or agenda line, a personal row only for its
// owner; newest first. Keep it in step with the SQL.
export function memoryForEntity(db) {
  return ({ p_workspace, p_entity, p_viewer, p_channels, p_limit }) => {
    const t = db.tables;
    const typeOf = new Map((t.entities ?? []).map((e) => [e.id, e.type]));
    const ids = new Set([p_entity]);
    if (typeOf.get(p_entity) === 'company') {
      for (const r of t.relationships ?? []) {
        if (r.workspace_id === p_workspace && r.to_entity_id === p_entity && ['works_at', 'belongs_to'].includes(r.type) && !r.valid_to
          && typeOf.get(r.from_entity_id) === 'person') ids.add(r.from_entity_id);
      }
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const e of t.entities ?? []) if (e.merged_into && ids.has(e.merged_into) && !ids.has(e.id)) { ids.add(e.id); grew = true; }
    }
    const time = (v) => (v ? Date.parse(v) : -Infinity);
    return (t.memory_mentions ?? [])
      .filter((m) => m.workspace_id === p_workspace && ids.has(m.resolved_entity_id)
        && ['linked', 'probably'].includes(m.tier) && !['hypothetical', 'joke', 'agenda'].includes(m.standing)
        && (m.visibility === 'shared' || (p_viewer && m.owner_user_id === p_viewer))
        && (!p_channels || p_channels.includes(m.channel)))
      .sort((a, b) => time(b.said_at) - time(a.said_at) || time(b.created_at) - time(a.created_at))
      .slice(0, Math.min(Math.max(p_limit ?? 100, 1), 200));
  };
}

// update_memory_resolution (migration 2026_11_03_memory_cold_start.sql): a row only moves up a tier,
// never a confirmed row, never onto a record turned down for it; then the retry keys. Keep in step.
const RANK = { unresolved: 0, probably: 1, linked: 2 };
export function updateMemoryResolution(db) {
  return ({ p_workspace, p_rows }) => {
    let changed = 0;
    const open = (m) => m.method !== 'confirmed' && ['probably', 'unresolved'].includes(m.tier) && !['joke', 'hypothetical', 'agenda'].includes(m.standing);
    for (const r of p_rows ?? []) {
      const m = (db.tables.memory_mentions ?? []).find((x) => x.id === r.id && x.workspace_id === p_workspace);
      if (!m || !open(m)) continue;
      if (r.resolve && r.resolved_entity_id && ['linked', 'probably'].includes(r.tier) && ['alias', 'identifier', 'judge', 'history'].includes(r.method)
        && !(m.rejected_entity_ids ?? []).includes(r.resolved_entity_id) && RANK[r.tier] > RANK[m.tier]) {
        Object.assign(m, { resolved_entity_id: r.resolved_entity_id, tier: r.tier, method: r.method, evidence: r.evidence, confidence: r.confidence, retry_key: r.retry_key ?? m.retry_key });
        changed++;
      }
    }
    for (const r of p_rows ?? []) {
      const m = (db.tables.memory_mentions ?? []).find((x) => x.id === r.id && x.workspace_id === p_workspace);
      if (m && r.retry_key && m.retry_key !== r.retry_key && open(m)) m.retry_key = r.retry_key;
    }
    return changed;
  };
}

// replace_memory_review_groups (same migration): one owner's open groups rewritten; an answered group,
// or a group inside it, is not asked again unless it proposes another record. Keep in step.
let gid = 0;
export function replaceMemoryReviewGroups(db) {
  return ({ p_workspace, p_owner, p_groups }) => {
    db.tables.memory_review_groups ??= [];
    const t = db.tables.memory_review_groups;
    const keys = new Set((p_groups ?? []).map((g) => g.group_key));
    db.tables.memory_review_groups = t.filter((g) => !(g.workspace_id === p_workspace && g.owner_user_id === p_owner && g.status === 'open' && !keys.has(g.group_key)));
    const mine = (id) => (db.tables.memory_mentions ?? []).some((m) => m.id === id && m.workspace_id === p_workspace && m.owner_user_id === p_owner);
    for (const r of p_groups ?? []) {
      if (!r.mention_ids.every(mine)) continue;
      const answered = db.tables.memory_review_groups.some((a) => a.workspace_id === p_workspace && a.owner_user_id === p_owner && a.status !== 'open'
        && r.mention_ids.every((id) => a.mention_ids.includes(id))
        && (a.status === 'accepted' || r.candidate_entity_id == null || r.candidate_entity_id === a.candidate_entity_id));
      if (answered) continue;
      const same = db.tables.memory_review_groups.find((g) => g.workspace_id === p_workspace && g.owner_user_id === p_owner && g.group_key === r.group_key);
      if (same) { if (same.status === 'open') Object.assign(same, { descriptors: r.descriptors ?? [], candidate_entity_id: r.candidate_entity_id ?? null }); continue; }
      db.tables.memory_review_groups.push({
        id: `70000000-0000-4000-8000-${String(++gid).padStart(12, '0')}`, workspace_id: p_workspace, owner_user_id: p_owner,
        group_key: r.group_key, mention_kind: r.mention_kind, mention_ids: r.mention_ids, descriptors: r.descriptors ?? [],
        candidate_entity_id: r.candidate_entity_id ?? null, status: 'open', created_at: new Date(Date.now() + gid).toISOString(), answered_at: null,
      });
    }
    return db.tables.memory_review_groups.filter((g) => g.workspace_id === p_workspace && g.owner_user_id === p_owner && g.status === 'open').length;
  };
}
