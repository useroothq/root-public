// Share with company on the preview (GET-1139). In memory: a restart forgets it.
const shared = new Set();
export const setShared = (id, on) => { if (on) shared.add(id); else shared.delete(id); return { ok: true, is_shared: on }; };
export const isShared = (id) => shared.has(id);
/** Half the mock accounts count as CRM-synced, so both cases show. */
export const accountInCrm = (id) => [...String(id)].reduce((n, c) => n + c.charCodeAt(0), 0) % 2 === 0;

// Personal is private on the preview too (GET-1143). The token names the seat the switch picked
// (manager u1, rep u2). A record not in the CRM and not shared is personal to one of them.
export const viewerOf = (req) => (String(req?.headers?.authorization ?? "").includes("member") ? "u2" : "u1");
export const privateOwner = (id) => ([...String(id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % 3 === 0 ? "u2" : "u1");
export const seesRecord = (req, id, inCrm) => inCrm || shared.has(id) || privateOwner(id) === viewerOf(req);
