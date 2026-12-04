// A closed workspace with two accounts (GET-1757): Mina (u-mina, a member) is in touch with
// Harborline and its buyer; Fernpoint and its buyer are a teammate's. Ada (u-ada) is the workspace's
// admin. Mina is also the owner of a second, open workspace of her own, so a request can carry admin
// rights from there.
import { memDb } from './memDb.mjs';

export const WS = '11111111-1111-4111-8111-111111111111';
export const OTHER_WS = '22222222-2222-4222-8222-222222222222';
export const MINE = { company: 'c0000000-0000-4000-8000-00000000000a', person: 'p0000000-0000-4000-8000-00000000000a', deal: 'd0000000-0000-4000-8000-00000000000a' };
export const THEIRS = { company: 'c0000000-0000-4000-8000-00000000000b', person: 'p0000000-0000-4000-8000-00000000000b', deal: 'd0000000-0000-4000-8000-00000000000b' };
export const RECORD = 'e0000000-0000-4000-8000-00000000000c';

const owner = (userId) => ({ primary: userId, members: [{ user_id: userId, label: null, last_touch: '2026-11-01T00:00:00Z', touches: 3 }] });

export function closedWorld({ open = false } = {}) {
  return memDb({
    workspaces: [{ id: WS, open_account_visibility: open }, { id: OTHER_WS, open_account_visibility: true }],
    workspace_members: [
      { workspace_id: WS, user_id: 'u-mina', role: 'member' },
      { workspace_id: WS, user_id: 'u-ada', role: 'admin' },
      { workspace_id: WS, user_id: 'u-rex', role: 'member' },
      { workspace_id: OTHER_WS, user_id: 'u-mina', role: 'owner' },
    ],
    entities: [
      { id: MINE.company, workspace_id: WS, type: 'company', name: 'Harborline' },
      { id: MINE.person, workspace_id: WS, type: 'person', name: 'Iris Vale' },
      { id: MINE.deal, workspace_id: WS, type: 'deal', name: 'Harborline renewal' },
      { id: THEIRS.company, workspace_id: WS, type: 'company', name: 'Fernpoint' },
      { id: THEIRS.person, workspace_id: WS, type: 'person', name: 'Otto Lind' },
      { id: THEIRS.deal, workspace_id: WS, type: 'deal', name: 'Fernpoint pilot' },
      { id: RECORD, workspace_id: WS, type: 'record', name: 'Lumen Pro' },
    ],
    claims: [
      { workspace_id: WS, entity_id: MINE.company, property: 'relationship_owner', value: owner('u-mina') },
      { workspace_id: WS, entity_id: MINE.person, property: 'relationship_owner', value: owner('u-mina') },
      { workspace_id: WS, entity_id: THEIRS.company, property: 'relationship_owner', value: owner('u-rex') },
      { workspace_id: WS, entity_id: THEIRS.person, property: 'relationship_owner', value: owner('u-rex') },
    ],
    relationships: [
      { workspace_id: WS, from_entity_id: MINE.deal, to_entity_id: MINE.company, type: 'belongs_to', valid_to: null },
      { workspace_id: WS, from_entity_id: THEIRS.deal, to_entity_id: THEIRS.company, type: 'belongs_to', valid_to: null },
    ],
    contacts: [
      { id: MINE.person, workspace_id: WS, first_name: 'Iris', last_name: 'Vale', email: 'iris@harborline.example', company_id: MINE.company },
      { id: THEIRS.person, workspace_id: WS, first_name: 'Otto', last_name: 'Lind', email: 'otto@fernpoint.example', company_id: THEIRS.company },
    ],
    companies: [
      { id: MINE.company, workspace_id: WS, name: 'Harborline', domain: 'harborline.example' },
      { id: THEIRS.company, workspace_id: WS, name: 'Fernpoint', domain: 'fernpoint.example' },
    ],
  });
}

/** A signed-in request as auth leaves it for `ws` (the book itself is worked out on first use). */
export function sessionReq(userId, { ws = WS, role = 'member', open = false } = {}) {
  const admin = role === 'admin' || role === 'owner';
  return { internalUserId: userId, memberUserId: userId, workspaceId: ws, workspaceRole: role, viewerScope: admin ? 'admin' : 'member', openVisibility: open };
}

export const mina = () => sessionReq('u-mina');
export const ada = () => sessionReq('u-ada', { role: 'admin' });
/** Mina, signed in to her own workspace, where she is the owner. */
export const minaFromElsewhere = () => sessionReq('u-mina', { ws: OTHER_WS, role: 'owner', open: true });
