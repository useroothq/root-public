// "This changed" (GET-1359): a person tells memory something changed ("Registered as a C corp on
// Nov 20"). It enters the pipeline as a newly heard fact from them, so consolidation updates beliefs
// the normal way: the old line goes to history, the topic page marks what it replaced.
//
// The fact is a note.* claim like any extracted one: said now, said by the user (our side), with
// source_kind 'note'. On a record it is filed on that record; on a topic it is filed on the workspace,
// with the topic as context so the topics reader files it there. Who may see it: the user's choice,
// else the record's own (a personal record keeps it personal), else the team.

import { privateHiddenIds, getWorkspaceEntityId, saveNote } from '@useroothq/core';

export const NOTE_MAX = 2000;

/** The saveNote params for a change note. Pure. */
export function changeNoteParams({ text, user, entityId = null, topic = null, visibility = 'shared', now = new Date().toISOString() }) {
  const personal = visibility === 'personal';
  return {
    entityId,
    content: String(text).trim().slice(0, NOTE_MAX),
    category: 'general',
    source: 'note',
    saidAt: now,
    metadata: {
      source_kind: 'note',
      source_title: 'This changed',
      speaker: user?.name || user?.email || null,
      side: 'ours',
      author_user_id: user?.id ?? null,
      visibility: personal ? 'personal' : 'shared',
      ...(personal ? { owner_user_id: user?.id ?? null } : {}),
      ...(topic ? { context: `A change to the topic "${topic.name}"`, topic_id: topic.id } : {}),
    },
  };
}

/** The note's visibility: what the person picked, else the record's (a personal record keeps it theirs). */
export async function noteVisibility(db, ws, { entityId = null, asked = null } = {}) {
  if (asked === 'personal' || asked === 'shared') return asked;
  if (!entityId) return 'shared';
  const priv = await privateHiddenIds(db, ws, null).catch(() => ({ ids: new Set() }));
  return priv.ids.has(entityId) ? 'personal' : 'shared';
}

/**
 * File a change note as a fact. Returns { fact, entityId } (entityId: the record it was filed on, the
 * workspace's own for a topic). `deps.save` and `deps.workspaceEntity` are for tests.
 */
export async function addChangeNote(db, ws, { text, user, entityId = null, topic = null, visibility = null }, deps = {}) {
  const save = deps.save ?? saveNote;
  const target = entityId ?? await (deps.workspaceEntity ?? getWorkspaceEntityId)(db, ws);
  if (!target) throw new Error('workspace entity not found');
  const vis = await (deps.visibility ?? noteVisibility)(db, ws, { entityId, asked: visibility });
  const fact = await save(db, ws, changeNoteParams({ text, user, entityId: target, topic, visibility: vis }));
  return { fact, entityId: target, visibility: vis };
}
