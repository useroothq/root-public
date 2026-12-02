// Re-run one already-received meeting through its note-taker's ingest pipeline, by the id the
// source knows it by. Used by /internal/reingest (an unresolved meeting attached to a contact) and
// by Routing's re-read sweep (GET-1157: a person's relationship changed, or a failed read retried).
//
// Each note-taker's reprocessor takes the id in its own shape, so the mapping lives here rather
// than in the API, which should not have to know how a handler reads its own payload.
import { reprocessFireflies } from './handlers/fireflies.mjs';
import { reprocessGranola } from './handlers/granola.mjs';
import { reprocessWispr } from './handlers/wispr.mjs';
import { reprocessFellow } from './handlers/fellow.mjs';
import { reprocessRingCentral } from './handlers/ringcentral.mjs';

export const REINGEST = {
  fireflies: (id, entityId) => [reprocessFireflies, { meetingId: id, eventType: 'agent_resolve', resolveToEntityId: entityId }],
  granola:   (id, entityId) => [reprocessGranola,   { type: 'agent_resolve', data: { id }, resolveToEntityId: entityId }],
  wispr:     (id, entityId) => [reprocessWispr,     { type: 'agent_resolve', data: { id }, resolveToEntityId: entityId }],
  fellow:    (id, entityId) => [reprocessFellow,    { type: 'resolve', noteId: id, resolveToEntityId: entityId }],
  ringcentral: (id, entityId) => [reprocessRingCentral, { type: 'resolve', callId: id, resolveToEntityId: entityId }],
};
