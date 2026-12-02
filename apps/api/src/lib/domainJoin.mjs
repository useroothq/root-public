// Join your company's workspace by email domain (GET-1191). Someone signing up as ana@acme.com is
// offered the workspace that already uses acme.com, instead of making a second one.
//
// A workspace matches only when BOTH hold: its website is that domain, and one of its admins signs in
// with an address at that domain. The second is the proof: anyone can type acme.com as their website,
// only acme.com's people have acme.com addresses. Mail providers (gmail.com and the like) never match.
// The person's own address is proven by the auth provider (Clerk verifies it at sign-up).
import { companyDomainFromEmail } from '@useroothq/core';

const ADMIN_ROLES = ['founder', 'owner', 'admin'];

/** A typed website as a bare domain: "https://www.Acme.com/about" → "acme.com". Pure. */
export const siteDomain = (w) => String(w ?? '').trim().toLowerCase()
  .replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] || null;

/** Of these workspaces and their admins' emails, the ones a person at `domain` may join. Pure. */
export function matchingWorkspaces(domain, workspaces, adminEmailsByTeam) {
  if (!domain) return [];
  return workspaces.filter((w) => siteDomain(w.website) === domain
    && (adminEmailsByTeam.get(w.team_id) ?? []).some((e) => companyDomainFromEmail(e) === domain));
}

/** The workspaces this user may join by their email's domain, never their own team's. */
export async function domainMatches(supabase, user) {
  const domain = companyDomainFromEmail(user?.email);
  if (!domain) return { domain: null, matches: [] };
  const { data: candidates } = await supabase.from('workspaces')
    .select('id, name, website, team_id').ilike('website', `%${domain.replace(/[\\%_]/g, '\\$&')}%`).limit(20);
  const others = (candidates ?? []).filter((w) => w.team_id && w.team_id !== user.team_id);
  if (!others.length) return { domain, matches: [] };
  const teamIds = [...new Set(others.map((w) => w.team_id))];
  const { data: admins } = await supabase.from('team_members')
    .select('team_id, role, user:user_id(email)').in('team_id', teamIds).in('role', ADMIN_ROLES);
  const byTeam = new Map();
  for (const a of admins ?? []) {
    if (!a.user?.email) continue;
    byTeam.set(a.team_id, [...(byTeam.get(a.team_id) ?? []), a.user.email]);
  }
  const matches = matchingWorkspaces(domain, others, byTeam);
  // One offer per team: its first workspace names it.
  const seen = new Set();
  return {
    domain,
    matches: matches.filter((w) => !seen.has(w.team_id) && seen.add(w.team_id))
      .map((w) => ({ team_id: w.team_id, workspace_id: w.id, name: w.name, domain })),
  };
}
