// The audit interview's answers (GET-1671).
//
// Each answer is a stated observation on the workspace entity: property `audit.answer`, the speaker in
// the value. Nothing new to migrate, append-only like every fact Root keeps, and the latest answer per
// question wins (interview.mjs currentAnswers). The interview reads them back to know which rounds ran.

const PROPERTY = 'audit.answer';
const LOOKBACK_DAYS = 90;

async function workspaceEntityId(supabase, workspaceId) {
  const { data } = await supabase.from('entities').select('id').eq('workspace_id', workspaceId).eq('type', 'workspace').limit(1).maybeSingle();
  return data?.id ?? null;
}

/** The answers on record, newest first: [{ question_id, choice, text, by, at, round }]. Never throws. */
export async function loadAnswers(supabase, workspaceId, { now = Date.now() } = {}) {
  try {
    const entityId = await workspaceEntityId(supabase, workspaceId);
    if (!entityId) return [];
    const since = new Date(now - LOOKBACK_DAYS * 86_400_000).toISOString();
    const { data, error } = await supabase.from('observations').select('value, observed_at')
      .eq('workspace_id', workspaceId).eq('entity_id', entityId).eq('property', PROPERTY).gte('observed_at', since)
      .order('observed_at', { ascending: false }).limit(500);
    if (error) return [];
    return (data ?? []).map(r => ({ ...(r.value ?? {}), at: r.observed_at }));
  } catch {
    return [];
  }
}

/** Record answers as stated observations. Returns how many were kept. */
export async function saveAnswers(supabase, workspaceId, answers, { now = Date.now(), rubricVersion = null } = {}) {
  const entityId = await workspaceEntityId(supabase, workspaceId);
  if (!entityId) throw new Error('no_workspace_entity');
  const at = new Date(now).toISOString();
  const rows = answers.map(a => ({
    workspace_id: workspaceId, entity_id: entityId, kind: 'state', property: PROPERTY,
    value: { question_id: a.question_id, choice: a.choice, text: a.text ?? null, by: a.by ?? null, round: a.round, rubric_version: rubricVersion },
    source: 'agent', method: 'user_input', observed_at: at,
  }));
  const { error } = await supabase.from('observations').insert(rows);
  if (error) throw new Error(`answers not kept: ${error.message}`);
  return rows.length;
}
