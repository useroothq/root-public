// The self-host sidebar's version line (GET-1727). Pure, so tests/versionStatus.test.ts pins it.

/** "v0.3.0" → [0, 3, 0]; null for anything that is not a plain release number. */
export function parseVersion(v: string | null | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec((v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The running release against the newest published one. "unknown" when either is missing or
 *  not a release number; "ahead" for a build newer than the newest release (never "update"). */
export function releaseStatus(running: string | null | undefined, latest: string | null | undefined): "current" | "update" | "ahead" | "unknown" {
  const a = parseVersion(running);
  const b = parseVersion(latest);
  if (!a || !b) return "unknown";
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return "update";
    if (a[i] > b[i]) return "ahead";
  }
  return "current";
}

/** What the sidebar prints: "0.3.0" for a release, the short commit for a source build. */
export function versionLabel(appVersion: string | null | undefined, appCommit: string | null | undefined): string | null {
  const v = parseVersion(appVersion);
  if (v) return v.join(".");
  const c = (appCommit ?? "").trim().slice(0, 7);
  return c || null;
}
