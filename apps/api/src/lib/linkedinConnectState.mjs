// The LinkedIn connect callback is public: Unipile redirects a browser to it. So the redirect
// carries a signature over who started the connect and until when, and the callback saves
// nothing else (GET-247). Without it anyone could bind their own account to another workspace.

import { createHmac, timingSafeEqual } from 'crypto';

const TTL_MS = 60 * 60 * 1000; // as long as the hosted auth link lives

function sign(workspaceId, ownerUserId, expires) {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error('ENCRYPTION_KEY is required to connect LinkedIn');
  return createHmac('sha256', secret).update(`linkedin-connect|${workspaceId}|${ownerUserId ?? ''}|${expires}`).digest('hex');
}

/** The query string for the callback: workspace, owner, expiry and their signature. */
export function connectStateQuery(workspaceId, ownerUserId, now = Date.now()) {
  const expires = now + TTL_MS;
  const owner = ownerUserId ? `&owner_user_id=${ownerUserId}` : '';
  return `workspace_id=${workspaceId}${owner}&expires=${expires}&sig=${sign(workspaceId, ownerUserId, expires)}`;
}

/** Did we start this connect, and is it still live? */
export function connectStateValid({ workspace_id, owner_user_id, expires, sig }, now = Date.now()) {
  if (typeof sig !== 'string' || typeof expires !== 'string' || typeof workspace_id !== 'string') return false;
  if (!(Number(expires) > now)) return false;
  try {
    const want = Buffer.from(sign(workspace_id, owner_user_id, expires));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  } catch { return false; }
}
