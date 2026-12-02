// A sign-in picture that only looks like a photo (GET-1209). Clerk hands everyone without a photo a
// default image: img.clerk.com/<base64 JSON with "type":"default">, a silhouette. Stored as the
// user's picture it hid their character behind that silhouette everywhere. Gravatar's all zero
// hash is its blank. Mirrors isGenericAvatarUrl in apps/frontend/src/lib/characterAvatar.ts.

/** True for a generic placeholder picture, never worth storing as someone's photo. */
export function isGenericAvatarUrl(v) {
  if (typeof v !== 'string' || !v.trim()) return false;
  let url;
  try { url = new URL(v.trim()); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (host === 'img.clerk.com' || host === 'images.clerk.dev') {
    const segment = url.pathname.split('/').filter(Boolean).pop() ?? '';
    let text;
    try { text = Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return false; }
    try { return JSON.parse(text)?.type === 'default'; } catch { return /"type"\s*:\s*"default"/.test(text); }
  }
  if (host.endsWith('gravatar.com') && /\/avatar\/0{32}\b/.test(url.pathname)) return true;
  return false;
}

/** The picture worth keeping from sign-in: a real photo, else null. */
export function signInPicture(v) {
  return typeof v === 'string' && v.trim() && !isGenericAvatarUrl(v) ? v.trim() : null;
}
