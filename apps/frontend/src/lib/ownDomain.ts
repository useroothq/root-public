// The company domain to offer when the workspace has no website yet (GET-1087): the work domain its
// connected tools sign in on most. Never free mail, and never a school: a founder's student address
// is not where the company is.

const FREE = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com",
  "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net",
  "web.de", "t-online.de", "mail.com", "zoho.com", "fastmail.com",
]);

/** The domain to suggest from connections' account emails, or null. Most connections wins. Pure. */
export function suggestedDomain(conns: { account_email?: string | null }[]): string | null {
  const counts = new Map<string, number>();
  for (const c of conns ?? []) {
    const domain = String(c.account_email ?? "").trim().toLowerCase().split("@")[1];
    if (!domain || FREE.has(domain) || /\.edu$|\.ac\.[a-z]{2}$/.test(domain)) continue;
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
