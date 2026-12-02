// Who is asking (GET-1060): one value built from what the auth middleware already set, whichever
// way they came in. Live role and capability, because the middleware reads them on every request.

export type PrincipalKind = 'person' | 'workspace_key' | 'oauth_app' | 'system';

export interface Principal {
  kind: PrincipalKind;
  workspaceId: string | null;
  /** The person acted for. Null for a workspace key and the system. */
  userId: string | null;
  role: 'owner' | 'admin' | 'member' | 'viewer' | null;
  capability: 'read_only' | 'read_write';
}

type AuthedRequest = {
  workspaceId?: string;
  memberUserId?: string | null;
  internalUserId?: string | null;
  workspaceRole?: string;
  viewerScope?: string;
  keyCapability?: string;
  isApiKeyAuth?: boolean;
  isOAuth?: boolean;
  noContent?: boolean;
};

const ROLES = new Set(['owner', 'admin', 'member', 'viewer']);

export function principalFromReq(req: AuthedRequest): Principal {
  const workspaceId = req.workspaceId ?? null;
  const capability = req.keyCapability === 'read_only' ? 'read_only' : 'read_write';
  if (req.isApiKeyAuth && req.noContent) {
    // Made by an admin to act for the team, so it has an admin's role and nobody's content.
    return { kind: 'workspace_key', workspaceId, userId: null, role: 'admin', capability };
  }
  const known = req.workspaceRole && ROLES.has(req.workspaceRole) ? req.workspaceRole as Principal['role'] : null;
  // A key's scope is a ceiling: an admin's member-scoped key acts as a member.
  const role = known && (known === 'owner' || known === 'admin') && req.viewerScope !== 'admin' ? 'member' : known;
  return {
    kind: req.isOAuth ? 'oauth_app' : 'person',
    workspaceId,
    userId: req.memberUserId ?? req.internalUserId ?? null,
    role,
    capability,
  };
}

/** Background work with nobody behind it. Never built from a request. */
export function systemPrincipal(workspaceId: string): Principal {
  return { kind: 'system', workspaceId, userId: null, role: null, capability: 'read_write' };
}
