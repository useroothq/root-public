// Workspace secrets for sandbox skills — stored encrypted, injected as env vars.
//
// A skill's files live in the clear (and can sync to GitHub), so a credential can't
// live there. A workspace stores named secrets encrypted at rest (same AES-GCM the
// provider credentials use), a skill declares which names it needs, and the executor
// injects ONLY those into the run container's environment. Values are never returned
// to a client — the editor sees names, never secrets.

import { encryptValue, decrypt } from '../providers/crypto.mjs';

// Env var names: UPPER_SNAKE, starting with a letter. This is what the skill reads.
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export function normalizeSecretName(name) {
  return String(name ?? '').trim().toUpperCase();
}

/** Create or replace a workspace secret (encrypted). Returns { ok, name } or { error }. */
export async function setWorkspaceSecret(supabase, workspaceId, userId, name, value) {
  const n = normalizeSecretName(name);
  if (!SECRET_NAME.test(n)) return { error: 'bad_secret_name' };
  if (value == null || !String(value).length) return { error: 'empty_value' };
  let encrypted_value;
  try { encrypted_value = encryptValue(String(value)); }
  catch { return { error: 'encryption_unavailable' }; }   // ENCRYPTION_KEY missing
  const { data: ex } = await supabase.from('workspace_secrets')
    .select('id').eq('workspace_id', workspaceId).eq('name', n).maybeSingle();
  if (ex) await supabase.from('workspace_secrets').update({ encrypted_value, updated_at: new Date().toISOString() }).eq('id', ex.id);
  else await supabase.from('workspace_secrets').insert({ workspace_id: workspaceId, name: n, encrypted_value, created_by: userId });
  return { ok: true, name: n };
}

/** The names (never values) of a workspace's secrets. */
export async function listWorkspaceSecretNames(supabase, workspaceId) {
  const { data } = await supabase.from('workspace_secrets')
    .select('name, updated_at').eq('workspace_id', workspaceId).order('name');
  return data ?? [];
}

export async function deleteWorkspaceSecret(supabase, workspaceId, name) {
  await supabase.from('workspace_secrets')
    .delete().eq('workspace_id', workspaceId).eq('name', normalizeSecretName(name));
  return { ok: true };
}

/**
 * Resolve a skill's DECLARED secret names to { NAME: plaintext } for injection —
 * only the names it listed that also exist in the workspace (least privilege). A
 * declared-but-missing secret is simply absent, so the skill can detect it.
 */
export async function resolveSkillSecrets(supabase, workspaceId, requiredNames = []) {
  const names = (requiredNames || []).map(normalizeSecretName).filter((n) => SECRET_NAME.test(n));
  if (!names.length) return {};
  const { data } = await supabase.from('workspace_secrets')
    .select('name, encrypted_value').eq('workspace_id', workspaceId).in('name', names);
  const env = {};
  for (const row of data ?? []) {
    try { const v = decrypt(row.encrypted_value); if (v != null) env[row.name] = String(v); } catch { /* skip a bad row */ }
  }
  return env;
}
