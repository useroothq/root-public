// Sandbox artifacts — where the files a skill produces actually go.
//
// A sandbox skill writes to /skill/output. Text comes back inline, but a rendered
// image, a PDF, a CSV — anything binary or large — has nowhere useful to live as
// base64 in a chat payload. This uploads each produced file to a private Storage
// bucket and hands back a time-limited signed URL, so the agent can give the user a
// real download link instead of a blob. Path is workspace/skill/run-scoped.

const BUCKET = 'sandbox-artifacts';
const SIGNED_URL_TTL = 60 * 60 * 24 * 7;      // 7 days
export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;   // don't push absurdly large files

let bucketEnsured = false;

// Create the private bucket on first use (idempotent) so there's no manual setup /
// migration step. Best-effort: if Storage is unavailable, uploads just return null
// and the run still succeeds with inline text.
async function ensureBucket(supabase) {
  if (bucketEnsured) return true;
  try {
    const { data } = await supabase.storage.getBucket(BUCKET);
    if (!data) await supabase.storage.createBucket(BUCKET, { public: false });
    bucketEnsured = true;
    return true;
  } catch {
    return false;
  }
}

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf',
  md: 'text/markdown', txt: 'text/plain', json: 'application/json',
  csv: 'text/csv', html: 'text/html', xml: 'application/xml',
  mp4: 'video/mp4', webm: 'video/webm', zip: 'application/zip',
};
export function contentTypeFor(path) {
  const ext = String(path).split('.').pop()?.toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

/**
 * Upload one produced file and return a signed URL (or null on failure / too large).
 * key = <workspaceId>/<skillId>/<runId>/<relative path>. `buffer` is the raw bytes.
 */
export async function uploadArtifact(supabase, { workspaceId, skillId, runId, path, buffer }) {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_ARTIFACT_BYTES) return null;
  if (!(await ensureBucket(supabase))) return null;
  const safePath = String(path).split('/').map((s) => s.replace(/[^a-zA-Z0-9._-]/g, '_')).join('/');
  const key = `${workspaceId || 'builtin'}/${skillId}/${runId}/${safePath}`;
  try {
    const up = await supabase.storage.from(BUCKET).upload(key, buffer, { contentType: contentTypeFor(path), upsert: true });
    if (up.error) return null;
    const signed = await supabase.storage.from(BUCKET).createSignedUrl(key, SIGNED_URL_TTL);
    return signed.data?.signedUrl ?? null;
  } catch {
    return null;
  }
}

// ── Dependency cache (a skill's installed node_modules, keyed by package.json hash) ──
// Same bucket, an internal _deps/ prefix. A gzipped node_modules tarball is built once
// and reused across runs until the skill's dependencies change.

const depsPath = (skillId, key) => `_deps/${skillId}/${key}.tgz`;

export async function getDepsCache(supabase, skillId, key) {
  if (!(await ensureBucket(supabase))) return null;
  try {
    const { data, error } = await supabase.storage.from(BUCKET).download(depsPath(skillId, key));
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  } catch {
    return null;
  }
}

export async function putDepsCache(supabase, skillId, key, buffer) {
  if (!(await ensureBucket(supabase))) return false;
  try {
    const { error } = await supabase.storage.from(BUCKET).upload(depsPath(skillId, key), buffer, { contentType: 'application/gzip', upsert: true });
    return !error;
  } catch {
    return false;
  }
}
