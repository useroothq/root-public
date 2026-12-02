// "Pick and save posts" (GET-1261): the step after a monitor that does the reading a person would.
//
// A monitor pass hands the workflow every new post it kept. This step reads them all at once: it skips
// vendor posts, fishing, link-only cross-posts and seeded questions, says in one line what problem each
// remaining post describes, and scores SOLUTION FIT: how well what we sell solves that problem, 0-10.
// It keeps the posts at or above the line (no fixed number: a quiet day keeps none), and for each one
// writes how we help and a short direct message to the poster (on by default), plus a public reply when
// asked. Each kept post becomes a row in the monitor's table ("Reddit threads", a record object Root
// makes for it). Stage starts at Suggested; people move it on and write Feedback.
//
// The table is also the memory: before scoring, the step reads the last rows' stages and Feedback, so
// the verdicts people gave shape the next pick, and a link already in the table is never picked again.
//
// What it leaves for the steps after it: {{picked.count}} and {{picked.list}} (one block per post, best
// fit first, with its message and the link to its row), so one Slack step is the digest.

const DEFAULT_MIN = 6;
const MAX_POSTS = 60;
const POST_CHARS = 1500;
const VERDICTS = 40;

export const MONITOR_TABLE = Object.freeze({
  key: 'reddit_thread', label: 'Reddit thread', plural: 'Reddit threads', icon: 'target',
  description: 'Posts a monitor workflow picked as worth answering. Move the stage as you go and leave feedback: the next pick reads it.',
  fields: [
    { key: 'link', label: 'Link', type: 'url' },
    { key: 'community', label: 'Community', type: 'text' },
    { key: 'posted_by', label: 'Posted by', type: 'text' },
    { key: 'problem', label: 'Problem', type: 'text' },
    { key: 'fit', label: 'Fit', type: 'number' },
    { key: 'how_we_help', label: 'How we help', type: 'text' },
    { key: 'message', label: 'Message', type: 'text' },
    { key: 'draft_reply', label: 'Draft reply', type: 'text' },
    { key: 'stage', label: 'Stage', type: 'select', options: ['Suggested', 'Replied', 'Messaged', 'Lead', 'Not relevant'],
      config: { option_colors: { Suggested: 'gray', Replied: 'blue', Messaged: 'purple', Lead: 'green', 'Not relevant': 'red' } } },
    { key: 'feedback', label: 'Feedback', type: 'text' },
    { key: 'posted_at', label: 'Posted', type: 'date' },
  ],
});

/**
 * The monitor's table in this workspace, made when it is missing (a system object, like the built-in
 * ones: it does not wait for the new-objects switch). Missing fields are added; nothing is renamed or
 * removed. -> the object key.
 */
export async function ensureMonitorTable(supabase, workspaceId, def = MONITOR_TABLE) {
  const { data: obj } = await supabase.from('object_definitions').select('key, archived_at').eq('workspace_id', workspaceId).eq('key', def.key).maybeSingle();
  if (!obj) {
    const { error } = await supabase.from('object_definitions').insert({ workspace_id: workspaceId, key: def.key, label: def.label, plural: def.plural, icon: def.icon, description: def.description });
    if (error && error.code !== '23505') throw new Error(`monitor table: ${error.message}`);
  } else if (obj.archived_at) {
    await supabase.from('object_definitions').update({ archived_at: null }).eq('workspace_id', workspaceId).eq('key', def.key);
  }
  const { data: have } = await supabase.from('field_definitions').select('key').eq('workspace_id', workspaceId).eq('object', def.key);
  const keys = new Set((have ?? []).map(f => f.key));
  const missing = def.fields.map((f, i) => ({ ...f, position: i })).filter(f => !keys.has(f.key));
  if (missing.length) {
    const { error } = await supabase.from('field_definitions').insert(missing.map(f => ({
      workspace_id: workspaceId, object: def.key, key: f.key, label: f.label, type: f.type, options: f.options ?? [], config: f.config ?? {},
      description: '', filled_by: ['problem', 'fit', 'how_we_help', 'message', 'draft_reply'].includes(f.key) ? 'ai' : 'person', edit_policy: 'editable', position: f.position,
    })));
    if (error && error.code !== '23505') throw new Error(`monitor table fields: ${error.message}`);
  }
  return def.key;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** The rows already in the table: their links, and the latest verdicts people gave. */
export async function tableMemory(supabase, workspaceId, object) {
  const { data: ents } = await supabase.from('entities').select('id, created_at').eq('workspace_id', workspaceId)
    .eq('type', 'record').eq('object', object).order('created_at', { ascending: false }).limit(300);
  const ids = (ents ?? []).map(e => e.id);
  if (!ids.length) return { links: new Set(), verdicts: [] };
  const { data: claims } = await supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId)
    .in('entity_id', ids).in('property', ['name', 'field.link', 'field.stage', 'field.feedback', 'field.fit', 'field.community', 'field.problem']).is('invalid_at', null);
  const by = new Map();
  const un = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  for (const c of claims ?? []) (by.get(c.entity_id) ?? by.set(c.entity_id, {}).get(c.entity_id))[c.property.replace(/^field\./, '')] = un(c.value);
  const rows = ids.map(id => by.get(id)).filter(Boolean);
  const links = new Set(rows.map(r => String(r.link ?? '').trim()).filter(Boolean));
  const verdicts = rows.filter(r => (r.stage && r.stage !== 'Suggested') || r.feedback).slice(0, VERDICTS)
    .map(r => ({ title: r.name ?? '', community: r.community ?? '', problem: r.problem ?? '', stage: r.stage ?? 'Suggested', feedback: r.feedback ?? '', score: r.fit ?? null }));
  return { links, verdicts };
}

/** The scoring prompt. Pure. */
export function pickPrompt({ context = null, criteria = '', posts = [], verdicts = [], minScore = DEFAULT_MIN, message = true, reply = false }) {
  const list = posts.map((p, i) => [
    `[${i + 1}] id=${p.id} · ${p.where} · u/${p.author ?? 'unknown'} · ${String(p.created_at).slice(0, 16).replace('T', ' ')} UTC · ${p.comments ?? '?'} comments`,
    `Title: ${clip(p.title, 300)}`,
    p.text ? `Body: ${clip(p.text, POST_CHARS)}` : 'Body: (none, a link or title-only post)',
    p.account ? `Names our account: ${p.account}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
  const told = verdicts.length ? verdicts.map(v => `- "${clip(v.title, 120)}" (${v.community}${v.score != null ? `, fit ${v.score}` : ''}): ${v.stage}${v.feedback ? `. Feedback: ${clip(v.feedback, 200)}` : ''}`).join('\n') : '(none yet)';
  const fields = [
    '"id": "<post id>"',
    '"problem": "<the problem the poster describes, in their terms, one line>"',
    '"fit": <0-10>',
    '"how_we_help": "<which part of what we sell solves that problem, one line, concrete>"',
    ...(message ? ['"message": "<a direct message to the poster, 2 to 4 short sentences, plain and human: name their exact problem, one concrete thing that helps with it, and one easy question. No link, no pitch, no flattery.>"'] : []),
    ...(reply ? ['"reply": "<a short public reply: answer their question first, be useful, name us only if it truly helps>"'] : []),
  ];
  return [
    'You read Reddit posts for the company below and find the people whose problem it solves.',
    '',
    context ? `ABOUT US (what we sell, who it is for):\n${context}` : 'ABOUT US: not set up. Judge only by the criteria.',
    '',
    `WHAT WE ARE LOOKING FOR (the user's words): ${criteria || 'people who have the problem we solve, or are comparing tools in our space.'}`,
    '',
    'Skip, whatever the topic: vendor posts and ads, "help me test my tool" posts, surveys and fishing for leads or opinions, link-only cross-posts, seeded questions that name a product inside the question, career talk, and AI slop.',
    '',
    'For each remaining post, name the problem it describes, then score SOLUTION FIT out of 10: how well what we sell solves THAT problem for THIS poster.',
    '  9-10: our product is a direct answer to exactly what they describe.',
    '  6-8: it solves a real part of it.',
    '  3-5: related, but they need something else first.',
    '  0-2: not our problem.',
    'A fresh post with few comments is worth slightly more than an old crowded one, but fit decides.',
    `Keep only posts with fit ${minScore} or more. There is no fixed number: on a quiet run keep none.`,
    '',
    `WHAT PEOPLE SAID ABOUT EARLIER PICKS (follow these verdicts):\n${told}`,
    '',
    `THE POSTS:\n${list}`,
    '',
    `Answer with JSON only, no prose: {"picks": [{${fields.join(', ')}}]}`,
    'Best fit first. Use only facts from ABOUT US; never invent features, customers or experience.',
  ].join('\n');
}

/** The model's answer as picks on known posts, at or above the line, best first. Pure. */
export function parsePicks(text, posts = [], { minScore = DEFAULT_MIN } = {}) {
  const raw = String(text ?? '');
  let json = null;
  try { json = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? raw); } catch { return null; }
  const byId = new Map(posts.map(p => [String(p.id), p]));
  const seen = new Set();
  const out = [];
  for (const x of Array.isArray(json?.picks) ? json.picks : []) {
    const post = byId.get(String(x?.id ?? ''));
    const score = Math.max(0, Math.min(10, Math.round(Number(x?.fit ?? x?.score))));
    if (!post || seen.has(post.id) || !Number.isFinite(score) || score < minScore) continue;
    seen.add(post.id);
    out.push({
      post, score, problem: clip(x.problem, 300), help: clip(x.how_we_help ?? x.angle, 400),
      message: x.message ? String(x.message).trim().slice(0, 1200) : null, reply: x.reply ? String(x.reply).trim().slice(0, 3000) : null,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** A pick as the record writer's values. Pure. */
export function pickValues(p) {
  return [
    { field: 'link', value: p.post.url },
    { field: 'community', value: p.post.where },
    { field: 'posted_by', value: p.post.author ? `u/${p.post.author}` : null },
    { field: 'problem', value: p.problem || null },
    { field: 'fit', value: p.score },
    { field: 'how_we_help', value: p.help || null },
    { field: 'message', value: p.message || null },
    { field: 'draft_reply', value: p.reply || null },
    { field: 'stage', value: 'Suggested' },
    { field: 'posted_at', value: String(p.post.created_at).slice(0, 10) },
  ].filter(v => v.value !== null && v.value !== '');
}

/** {{picked.list}}: one block per pick, best fit first. Pure. */
export function pickedList(picks, { appUrl = '', object = MONITOR_TABLE.key } = {}) {
  return picks.map((p, i) => [
    `${i + 1}. ${p.post.where} · "${clip(p.post.title, 140)}" · fit ${p.score}/10`,
    `   ${p.post.url}`,
    p.problem ? `   Problem: ${p.problem}` : '',
    p.help ? `   How we help: ${p.help}` : '',
    p.message ? `   Message${p.post.author ? ` to u/${p.post.author}` : ''}: "${p.message}"` : (p.post.author ? `   DM: u/${p.post.author}` : ''),
    p.recordId && appUrl ? `   Row: ${appUrl}/objects/${object}/${p.recordId}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
}

/**
 * The step. `rc` = { supabase, workspaceId, automation, ctx, hold, generate, write, loadContext }.
 * -> { picks, vars, detail } | { stop: reason }
 */
export async function runPickStep(s, rc) {
  const { supabase, workspaceId, automation, ctx, hold, generate, write, loadContext } = rc;
  const c = s?.config ?? {};
  const posts = (Array.isArray(ctx?.findings) ? ctx.findings : []).slice(0, MAX_POSTS);
  if (!posts.length) return { stop: 'pick_no_posts' };
  const minScore = Number.isFinite(Number(c.min_score)) ? Math.max(1, Math.min(10, Number(c.min_score))) : DEFAULT_MIN;
  const object = c.object || MONITOR_TABLE.key;
  if (!hold && !ctx?.test) await ensureMonitorTable(supabase, workspaceId);
  const memory = await tableMemory(supabase, workspaceId, object).catch(() => ({ links: new Set(), verdicts: [] }));
  const fresh = posts.filter(p => !memory.links.has(p.url));
  const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
  const empty = { picks: [], vars: { 'picked.count': '0', 'picked.list': '' }, detail: `Read ${posts.length} post${posts.length === 1 ? '' : 's'}, none worth answering` };
  if (!fresh.length) return { ...empty, detail: `Read ${posts.length} post${posts.length === 1 ? '' : 's'}, all already in the table` };
  const context = await Promise.resolve(loadContext?.(supabase, workspaceId)).catch(() => null);
  // A message to the poster is on unless turned off; a public reply only when asked (`drafts`, its old name).
  const message = c.message !== false;
  const reply = c.reply === true || c.drafts === true;
  const msg = await generate({
    meter: { workspaceId, runId: ctx?.runId ?? null }, feature: 'monitor-pick', max_tokens: 2500 + (message ? 2000 : 0) + (reply ? 3000 : 0),
    accept: (t) => /\{[\s\S]*\}/.test(t),
    messages: [{ role: 'user', content: pickPrompt({ context, criteria: String(c.criteria ?? '').slice(0, 1500), posts: fresh, verdicts: memory.verdicts, minScore, message, reply }) }],
  });
  const picks = parsePicks(msg?.text ?? msg, fresh, { minScore });
  if (!picks) return { stop: 'pick_unreadable' };
  if (!picks.length) return { ...empty, detail: `Read ${fresh.length} post${fresh.length === 1 ? '' : 's'}, none with fit ${minScore} or more` };
  if (!hold && !ctx?.test) {
    for (const p of picks) {
      const r = await Promise.resolve(write({
        supabase, workspaceId, action: 'create', object, name: clip(p.post.title, 200) || p.post.url, values: pickValues(p),
        source: { routineId: automation?.id ?? null, routineName: automation?.name ?? null, runId: ctx?.runId ?? null, depth: (ctx?.chainDepth ?? 0) + 1 },
      })).catch(e => ({ ok: false, reason: String(e?.message ?? e) }));
      if (r?.ok) p.recordId = r.id;
    }
  }
  const saved = picks.filter(p => p.recordId).length;
  const detail = hold || ctx?.test
    ? `Picked ${picks.length} of ${fresh.length}: would add ${picks.length === 1 ? 'it' : 'them'} to ${MONITOR_TABLE.plural}`
    : `Picked ${picks.length} of ${fresh.length}, added ${saved} to ${MONITOR_TABLE.plural}`;
  return { picks, vars: { 'picked.count': String(picks.length), 'picked.list': pickedList(picks, { appUrl, object }) }, detail };
}
