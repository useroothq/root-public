import { getSupabaseClient } from '@useroothq/core';

/**
 * The market this workspace works, and how to filter a ledger query by it (GET-318).
 *
 * The lists and the pipeline tabs honour `workspaces.focus_country`; the reports did not, so a
 * team that told the app they sell in Canada still got a revenue number counting every American
 * deal. One definition, used by every reader, because two derivations of "our market" would
 * disagree the moment someone changes the setting.
 *
 * Unrecorded countries are KEPT, exactly as the lists keep them: a deal whose account has no
 * location in the CRM is unrecorded, not foreign, and dropping it would quietly understate
 * revenue (on the first client: 330 deals, 60 of them won, $309k).
 */
export async function workspaceFocusCountry(supabase, workspaceId) {
  const { data } = await supabase.from('workspaces').select('focus_country').eq('id', workspaceId).maybeSingle();
  return data?.focus_country ?? null;
}

/** Apply the focus to a deal_outcomes query. No focus set = every market, unfiltered. */
export function applyFocusCountry(query, focusCountry) {
  if (!focusCountry) return query;
  return query.or(`country.eq.${focusCountry},country.is.null`);
}
