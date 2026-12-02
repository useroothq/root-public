/**
 * Proposed playbook updates (GET-470).
 *
 * A proposed update to a playbook is a PROPOSAL. Nothing is overwritten: the playbook page shows
 * "proposed update waiting", a person reviews the diff and applies it, or dismisses it. The weekly
 * routine that drafted them is off since 2026-11-17 and its code was removed (GET-1482); the
 * brain page still reads and closes any that exist.
 *
 * A proposal is a hidden brain page (`_proposals/Playbooks/<Name>`) with three sections: the
 * proposed playbook, what changed and why (each change linked to its evidence), and the open
 * questions. A newer draft replaces the older one as its next version.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { sectionText, type DocumentRow, type DocumentSection } from './documents.js';

export const PROPOSAL_PREFIX = '_proposals/';
export const proposalPath = (playbook: string) => `${PROPOSAL_PREFIX}Playbooks/${playbook}`;

export interface PlaybookProposal { proposed: string; why: string; open: string }

/** A stored proposal's parts. */
export function proposalParts(doc: DocumentRow): PlaybookProposal {
  const secs = (doc.sections ?? []) as DocumentSection[];
  const body = (label: string) => sectionText(secs.find(s => s.label === label) ?? { label, body: '' });
  return { proposed: body('Proposed playbook'), why: body('What changed and why'), open: body('Open questions') };
}

/** Close a proposal: applied or dismissed, it stops showing. The row is kept. */
export async function closeProposal(supabase: SupabaseClient, workspaceId: string, documentId: string): Promise<void> {
  const { error } = await supabase.from('documents').update({ status: 'superseded', updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('id', documentId).eq('kind', 'brain_page');
  if (error) throw error;
}
