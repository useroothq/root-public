// What the agent has learned about a PERSON: whether memory is on for them (memoryEnabled) and the
// profile written from those facts (buildMemoryOverview). The per-turn extraction pass that used to
// fill it went with the playground route (GET-1444) and was removed as dead code (GET-1765).

import { createMessage, messageText } from './llm.mjs';

/** Memory is per-person and opt-out-able. Off = the pass never runs and nothing is written. */
export async function memoryEnabled(supabase, workspaceId, userId) {
  if (!workspaceId || !userId) return false;
  const { data } = await supabase
    .from('workspace_members').select('agent_prefs')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  // Default ON, like every assistant people have used. An explicit false turns it off.
  return data?.agent_prefs?.memory_enabled !== false;
}

// ─── The overview ───────────────────────────────────────────────────────────
//
// A list of atomic facts is a database, not a picture of a person. The overview is
// the picture: a couple of sentences you can read at a glance and disagree with.
//
// GENERATED from the facts, never stored as the source of truth — the facts are the
// record, this is a view over them. Cached on the member (with the fact count it was
// built from) so opening Settings doesn't spend a model call every time, and rebuilt
// only when the underlying facts actually changed.

const OVERVIEW_SYSTEM = `You are writing a profile of a person for the assistant that works with them, from a list of facts it has learned about them.

Return JSON only:
{"bullets":[{"label":"Name","value":"..."}],"sections":[{"title":"...","text":"..."}]}

BULLETS — the at-a-glance identity. 0-5 of them, in this order when the facts support it:
Name, Role, Team, Company, Focus. Short values, a few words, no sentences.
ONLY include a bullet the facts actually state. No guessing, no "unknown", no empty values.

SECTIONS — 0-4, each a title and 1-3 sentences of plain second-person prose ("You...").
Group what is left into whatever sections the facts genuinely support — e.g. "How you like to be answered",
"What you work on", "How you make decisions". Invent the titles from the material; do not force a
fixed set. A section you have only one thin fact for is not a section: leave it out and let that fact
speak for itself in the list below. Never write a section that restates the bullets.

Use ONLY what the facts say. Never invent, never hedge, never pad. If there is too little to say,
return {"bullets":[],"sections":[]}.`;

/** Rebuild the profile from the member's facts. Returns empty bullets/sections when there's too little to say. */
export async function buildMemoryOverview(supabase, workspaceId, userId) {
  if (!workspaceId || !userId) return null;

  const { data } = await supabase
    .from('account_memory').select('text')
    .eq('workspace_id', workspaceId).eq('entity_id', userId).eq('owner_user_id', userId)
    .order('captured_at', { ascending: false }).limit(80);
  const facts = (data ?? []).map((r) => r.text).filter(Boolean);
  const empty = { profile: { bullets: [], sections: [] }, factCount: facts.length };
  // Below three facts a "profile" is just the facts restated in worse prose.
  if (facts.length < 3) return empty;

  try {
    const resp = await createMessage({
      meter: { workspaceId, userId },
      feature: 'memory-overview',
      tier: 'writing',
      max_tokens: 700,
      system: OVERVIEW_SYSTEM,
      accept: (t) => /\{[\s\S]*\}/.test(t),
      messages: [{ role: 'user', content: facts.map(f => `- ${f}`).join('\n') }],
    });
    const raw = messageText(resp).trim();
    const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json);

    // Drop anything half-formed rather than render a bullet with no value or a section
    // with no body — an empty row reads as a bug, and the rule is that a section that
    // doesn't exist yet simply isn't shown.
    const bullets = (Array.isArray(parsed?.bullets) ? parsed.bullets : [])
      .map(b => ({ label: String(b?.label ?? '').trim().slice(0, 40), value: String(b?.value ?? '').trim().slice(0, 120) }))
      .filter(b => b.label && b.value)
      .slice(0, 5);
    const sections = (Array.isArray(parsed?.sections) ? parsed.sections : [])
      .map(sec => ({ title: String(sec?.title ?? '').trim().slice(0, 60), text: String(sec?.text ?? '').trim().slice(0, 900) }))
      .filter(sec => sec.title && sec.text)
      .slice(0, 4);

    return { profile: { bullets, sections }, factCount: facts.length };
  } catch (err) {
    console.warn('[memory] overview failed:', err?.message ?? err);
    return empty;
  }
}
