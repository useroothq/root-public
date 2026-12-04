// Self-integration: hit our own public API so every signup/plan-change lands
// in our own Root workspace as a person + timeline event. Same code path as
// any external customer — best-effort, never blocks the caller.
import { HAS_HOSTED } from './hosted.mjs';

const API_URL = process.env.ROOT_INTERNAL_API_URL || 'https://api.useroothq.com';
const API_KEY = process.env.ROOT_INTERNAL_API_KEY || null;

function configured() {
  // Never phone home from a self-hosted instance — a self-hoster's signups and
  // plan changes must not land in our cloud Root workspace, even if they happen
  // to set ROOT_INTERNAL_API_KEY.
  // An open-source build (no src/hosted/, GET-754) is self-hosted whatever SELF_HOSTED says.
  if (process.env.SELF_HOSTED === 'true' || !HAS_HOSTED) return false;
  return !!API_KEY;
}

async function call(path, init = {}) {
  if (!configured()) return { ok: false, skipped: true };
  const url = `${API_URL.replace(/\/$/, '')}${path}`;
  return fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      ...(init.headers || {}),
    },
  });
}

export async function upsertRootPerson({ email, first_name, last_name, company, stage }) {
  if (!configured() || !email) return;
  try {
    const lookup = await call(`/v2/accounts/${encodeURIComponent(email)}`);
    if (lookup?.skipped) return;
    if (lookup.ok) return;
    if (lookup.status !== 404) {
      const errText = await lookup.text().catch(() => '');
      console.warn(`[ROOT_INTERNAL] lookup ${email} -> ${lookup.status}: ${errText}`);
    }
    const create = await call('/v2/people', {
      method: 'POST',
      body: JSON.stringify({
        email,
        first_name: first_name || null,
        last_name: last_name || null,
        company: company || null,
        stage: stage || 'Free User',
        source: 'app.useroothq.com',
      }),
    });
    if (create?.skipped) return;
    if (create.ok) {
      console.log(`[ROOT_INTERNAL] created person ${email} (stage="${stage || 'Free User'}")`);
    } else {
      const errText = await create.text().catch(() => '');
      console.error(`[ROOT_INTERNAL] person create failed for ${email}: ${create.status} ${errText}`);
    }
  } catch (err) {
    console.error(`[ROOT_INTERNAL] upsertRootPerson error for ${email}:`, err.message);
  }
}

export async function logRootObservation(email, observations) {
  if (!configured() || !email || !observations?.length) return;
  try {
    const res = await call('/v2/observations', {
      method: 'POST',
      body: JSON.stringify({ focus: email, observations }),
    });
    if (res?.skipped) return;
    if (res.ok) {
      console.log(`[ROOT_INTERNAL] logged ${observations.length} observation(s) for ${email}`);
    } else {
      const errText = await res.text().catch(() => '');
      console.error(`[ROOT_INTERNAL] observation log failed for ${email}: ${res.status} ${errText}`);
    }
  } catch (err) {
    console.error(`[ROOT_INTERNAL] logRootObservation error for ${email}:`, err.message);
  }
}
