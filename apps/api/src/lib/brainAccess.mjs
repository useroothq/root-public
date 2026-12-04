// The GTM brain, as an agent reads and writes it (GET-442, GET-460). One set of rules shared by
// the MCP's route (/v2/brains) and the in-app agent's read_brain / write_brain tools, so the two
// can never disagree about what a page says or which pages an agent may write.
//
// The page logic itself lives in packages/core/src/db/brains.ts. This file adds only the two
// things the API owns: the viewer's read boundary and the playbook write, which goes through the
// GTM profile (writeWorkspaceFact, routes/v2/workspaceFacts.mjs).

import { can } from '@useroothq/core';
import {
  readContextFromReq, getBrain, ensureGtmBrain, brainTree, readBrainPage,
  writeBrainPage, isWritablePath, playbookSectionFor,
} from '@useroothq/core';
import { writeWorkspaceFact } from '../routes/v2/workspaceFacts.mjs';
import { getVisibilityScope } from './visibility.mjs';

const appUrl = () => (process.env.APP_URL || 'https://app.useroothq.com').replace(/\/$/, '');
export const brainPageUrl = (slug, path) => `${appUrl()}/brain/${encodeURIComponent(slug)}/${path.split('/').map(encodeURIComponent).join('/')}`;

const flatten = (nodes) => nodes.flatMap(n => (n.kind === 'folder' ? flatten(n.children ?? []) : [n]));

/**
 * Who is reading, for the raw-visibility rule an internal meeting's notes follow (GET-443): an
 * open workspace (the default) lets every member read them, a closed one the host and admins.
 * `viewer` carries { memberUserId, viewerScope } as the auth middleware or the agent's read
 * context has them.
 */
export async function brainReadContext(supabase, workspaceId, viewer = {}) {
  const { open } = await getVisibilityScope(supabase, workspaceId, viewer);
  return readContextFromReq({ workspaceId, memberUserId: viewer.memberUserId ?? null, viewerScope: viewer.viewerScope, openVisibility: open });
}

/** The brain by slug; the GTM brain is made the first time anyone asks. Null when missing or archived. */
export async function loadBrain(supabase, workspaceId, slug = 'gtm') {
  const s = String(slug || 'gtm');
  const brain = s === 'gtm' ? await ensureGtmBrain(supabase, workspaceId) : await getBrain(supabase, workspaceId, s);
  if (!brain || brain.archived_at) return null;
  return brain;
}

/** The first read: the index (the catalog of every page and where a new page goes) plus every page path. */
export async function readBrainIndex(supabase, workspaceId, brain, readCtx) {
  const [index, tree] = await Promise.all([
    readBrainPage(supabase, workspaceId, brain, 'index', readCtx),
    brainTree(supabase, workspaceId, brain),
  ]);
  return {
    brain: { slug: brain.slug, name: brain.name, charter: brain.charter },
    index: index?.body_md ?? '',
    pages: flatten(tree).map(n => ({
      path: n.path,
      kind: n.page,
      writable: n.page === 'playbook' || (n.page === 'written' && isWritablePath(n.path)),
      updated: n.updated_at ?? null,
    })),
    url: brainPageUrl(brain.slug, 'index'),
  };
}

/** Why a path cannot be written, in a sentence the agent can pass on. Null when it can. */
export function brainWriteRefusal(path) {
  if (playbookSectionFor(path) || isWritablePath(path)) return null;
  if (path.startsWith('Insights') || path === 'Customer Insights') {
    return 'Customer insights live on the Insights page, not in the brain; the extractor writes them from calls.';
  }
  if (path.startsWith('Internal Meetings')) {
    return 'Internal Meetings are the recorded calls with only the team on them; they come from the recordings, not from a write.';
  }
  return 'That page is built from the rest of the brain. Write to Decisions, a playbook (Playbooks/Positioning, ICP, Market, Distribution, Pricing), Playbooks/Competitors/<name>, Working Documents/<name> or Archive/<name>.';
}

/**
 * Save the next version of a brain page. Playbooks go through the GTM profile (source 'agent');
 * Decisions, competitors, working documents and the archive are written pages (writtenBy 'agent').
 * Returns { path, version, url } or { error, detail } for a refused path.
 */
export async function writeBrainPageAsAgent(supabase, workspaceId, brain, { path: rawPath, markdown, authorUserId, principal = null }, readCtx) {
  if (!can(principal, 'write_brain.use')) return { error: 'role_required' };
  const path = String(rawPath ?? '').trim().replace(/\/+$/, '');
  const body = String(markdown ?? '');
  if (!path) return { error: 'path_required' };
  if (!body.trim()) return { error: 'markdown_required' };
  const refusal = brainWriteRefusal(path);
  if (refusal) return { error: 'path_not_writable', detail: refusal };

  const section = playbookSectionFor(path);
  if (section) {
    await writeWorkspaceFact(supabase, workspaceId, { section, content: body, mode: 'replace', source: 'agent' });
  } else {
    await writeBrainPage(supabase, workspaceId, brain, { path, body, writtenBy: 'agent', authorUserId });
  }
  const page = await readBrainPage(supabase, workspaceId, brain, path, readCtx);
  return { path, version: page?.version ?? null, url: brainPageUrl(brain.slug, path) };
}
