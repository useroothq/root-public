// The network's pure parts live in core (network/graph.mjs), so the worker files fact links the
// same way the API does (GET-1174).
export { RELATIONSHIP_TYPES, relType, relLabel, nameIndex, namesIn, buildNetwork, around, relationshipCue, cueNear, suggestRelationships } from '@useroothq/core';
