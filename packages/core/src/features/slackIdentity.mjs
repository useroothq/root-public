// Slack identity is a transport adapter to the canonical entity/claim substrate.
// Never match a display name, channel name or Slack workspace membership to an employer.
import { createHash } from 'node:crypto';
import { resolveEntity, getOrCreateEntity, upsertIdentifier } from '../db/entities.js';
import { getInternalEmails } from '../db/teamMembers.js';
import { loadOwnDomains, isOwnEmail } from '../db/workspaceDomains.js';
import { recordObservation } from '../db/observations.js';
import { recomputeClaim } from '../db/claims.js';
import { companyDomainFromEmail, companyNameFromDomain } from '../utils/identity.js';

async function rows(query) { const { data, error } = await query; if (error) throw error; return data ?? []; }

/** A Slack member's own photo, or null for the coloured default Slack draws for everyone who
 *  never set one (`is_custom_image` false). Slack's avatar links do not expire. Pure. */
export function slackPhotoUrl(user) {
  const p = user?.profile ?? {};
  if (!p.is_custom_image) return null;
  const url = p.image_512 || p.image_192 || p.image_original || null;
  return typeof url === 'string' && /^https:\/\//.test(url) ? url : null;
}

export async function slackIdentityContext(db, workspaceId) {
  const [emails, domains] = await Promise.all([getInternalEmails(db, workspaceId), loadOwnDomains(db, workspaceId)]);
  // The workspace's website is an explicit company declaration, not an inference
  // from one seat (a contractor may sign in with a customer's work address).
  const workspaces = await rows(db.from('workspaces').select('website').eq('id', workspaceId));
  const website = workspaces[0]?.website;
  if (typeof website === 'string' && website.trim()) {
    try {
      const host = new URL(website.includes('://') ? website : `https://${website}`).hostname.replace(/^www\./, '').toLowerCase();
      const domain = companyDomainFromEmail(`identity@${host}`);
      if (domain) domains.add(domain);
    } catch { /* an invalid workspace site is not identity evidence */ }
  }
  return { internalEmails: new Set(emails), ownDomains: domains };
}

async function readPerson(db, workspaceId, id) {
  const entities = await rows(db.from('entities').select('id,type,status').eq('workspace_id', workspaceId).eq('id', id));
  if (entities[0]?.type !== 'person' || entities[0].status !== 'active') return null;
  const claims = await rows(db.from('claims').select('property,value').eq('workspace_id', workspaceId).eq('entity_id', id)
    .in('property', ['first_name', 'last_name', 'job_title', 'is_internal']).is('invalid_at', null));
  const relationships = await rows(db.from('relationships').select('to_entity_id').eq('workspace_id', workspaceId)
    .eq('from_entity_id', id).eq('type', 'works_at').is('valid_to', null));
  return { id, fields: Object.fromEntries(claims.map(c => [c.property, c.value])), companyIds: [...new Set(relationships.map(r => r.to_entity_id))] };
}

async function companyDomains(db, workspaceId, id) {
  return (await rows(db.from('entity_identifiers').select('value').eq('workspace_id', workspaceId)
    .eq('entity_id', id).eq('kind', 'domain').eq('status', 'active'))).map(i => i.value);
}

async function companyCandidates(db, workspaceId, domain) {
  // Same brand on another domain is a research candidate, never an automatic alias.
  const name = companyNameFromDomain(domain);
  if (!name) return [];
  return rows(db.from('companies').select('id,name,domain').eq('workspace_id', workspaceId).ilike('name', name).limit(10));
}

async function persist(db, row) {
  const { error } = await db.from('slack_identity_resolutions').upsert({ ...row, checked_at: new Date().toISOString() },
    { onConflict: 'workspace_id,slack_team_id,slack_user_id' });
  if (error) throw error;
}
async function link(db, workspaceId, personId, companyId) {
  const externalId = `employment/${personId}/${companyId}`;
  await recordObservation(db, { workspaceId, entityId: personId, kind: 'state', property: 'company_id', value: companyId,
    source: 'slack_identity', method: 'api', sourceConfidence: 0.9, externalId,
    sourceRef: `source://slack-identity/${externalId}` });
  const evidence = await rows(db.from('observations').select('id').eq('workspace_id', workspaceId)
    .eq('source', 'slack_identity').eq('external_id', externalId));
  const evidenceId = evidence[0]?.id;
  if (!evidenceId) throw new Error('slack_employment_evidence_missing');
  const { error } = await db.from('relationships').upsert({ workspace_id: workspaceId, from_entity_id: personId,
    to_entity_id: companyId, type: 'works_at', confidence: 0.9, supporting_observation_ids: [evidenceId] },
  { onConflict: 'workspace_id,from_entity_id,to_entity_id,type', ignoreDuplicates: true });
  if (error) throw error;
}

const DEFAULTS = { resolve: resolveEntity, entity: getOrCreateEntity, attach: upsertIdentifier, readPerson,
  companyDomains, companyCandidates, persist, link, observe: recordObservation, derive: recomputeClaim };

/** Resolve one Slack profile; dryRun is genuinely read-only (including the review queue). */
export async function resolveSlackIdentity({ db, workspaceId, teamId, user, context, dryRun = false }, overrides = {}) {
  const d = { ...DEFAULTS, ...overrides };
  const profile = user?.profile ?? {};
  const rawEmail = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const email = /^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(rawEmail) ? rawEmail : null;
  const name = String(user?.real_name || profile.real_name || profile.display_name || user?.name || '').trim();
  if (!/^[TE][A-Z0-9]+$/.test(teamId ?? '')) throw new Error('slack_team_id_required');
  const key = `${teamId}:${user?.id}`;
  const finish = async (side, reason, extra = {}) => {
    const result = { side, reason, name, ...extra };
    if (!dryRun && user?.id) await d.persist(db, { workspace_id: workspaceId, slack_team_id: teamId,
      slack_user_id: user.id, entity_id: extra.contactId ?? null, status: side, reason,
      details: { email, name, profileTitle: profile.title ?? null, ...extra } });
    return result;
  };
  if (!/^[UW][A-Z0-9]+$/.test(user?.id ?? '') || user.deleted || user.is_bot || user.is_app_user) return finish('unknown', 'not_active_human');
  if ((email && context.internalEmails.has(email)) || isOwnEmail(email, context.ownDomains)) return finish('internal', 'team_identity');
  const slackId = await d.resolve(db, workspaceId, { kind: 'slack_user', value: key });
  const emailId = email ? await d.resolve(db, workspaceId, { kind: 'email', value: email }) : null;
  if (slackId && emailId && slackId !== emailId) return finish('unknown', 'identifier_conflict');
  let contactId = slackId || emailId;
  const person = contactId ? await d.readPerson(db, workspaceId, contactId) : null;
  if (contactId && !person) return finish('unknown', 'person_not_active');
  if (person?.fields.is_internal === true) return finish('internal', 'internal_person');
  for (const employer of person?.companyIds ?? []) {
    const known = await d.companyDomains(db, workspaceId, employer);
    if (known.some(domain => context.ownDomains.has(domain))) return finish('internal', 'own_company');
  }
  const domain = companyDomainFromEmail(email);
  const domainCompany = domain ? await d.resolve(db, workspaceId, { kind: 'domain', value: domain }) : null;
  if (person?.companyIds.length > 1 && (!domainCompany || !person.companyIds.includes(domainCompany))) return finish('unknown', 'multiple_employers');
  let companyId = domainCompany && person?.companyIds.includes(domainCompany) ? domainCompany : person?.companyIds[0] ?? null;
  if (companyId) {
    const knownDomains = await d.companyDomains(db, workspaceId, companyId);
    if (knownDomains.some(v => context.ownDomains.has(v))) return finish('internal', 'own_company');
    if (domainCompany && domainCompany !== companyId) return finish('unknown', 'employer_conflict');
    // A new address on a bound Slack identity is not permission to silently change its employer.
    if (slackId && !emailId && domain && !knownDomains.includes(domain)) return finish('unknown', 'changed_email_requires_research');
  }
  if (!email && !slackId) return finish('unknown', 'email_hidden');
  if (!companyId && !domain) return finish('unknown', 'employer_not_known');
  if (!companyId && !context.ownDomains.size) return finish('unknown', 'workspace_domains_not_known');
  if (!companyId && !domainCompany) {
    const candidates = await d.companyCandidates(db, workspaceId, domain);
    if (candidates.length) return finish('unknown', 'company_alias_requires_research', { candidateCompanyIds: candidates.map(c => c.id) });
  }
  if (!companyId) companyId = domainCompany;
  if (dryRun) return { side: 'external', reason: contactId ? 'matched' : 'will_create', name,
    contactId, companyId, domain, createCompany: !companyId };
  if (!contactId) contactId = await d.entity(db, workspaceId, 'person', [{ kind: 'email', value: email }], { source: 'slack_identity' });
  // Recheck the shared resolver's selected entity before creating an employer.
  const landed = await d.readPerson(db, workspaceId, contactId);
  if (!landed) throw new Error('slack_person_resolution_failed');
  if (landed.fields.is_internal === true) return finish('internal', 'internal_person');
  if (landed.companyIds.length && (!companyId || !landed.companyIds.includes(companyId))) return finish('unknown', 'employer_conflict');
  if (!companyId) {
    companyId = await d.entity(db, workspaceId, 'company', [{ kind: 'domain', value: domain }], { source: 'slack_identity' });
    for (const [property, value] of Object.entries({ name: companyNameFromDomain(domain), domain })) {
      await saveField(companyId, property, value);
    }
  }
  if (!await d.attach(db, workspaceId, contactId, 'slack_user', key)) return finish('unknown', 'identifier_conflict');
  if (email && !await d.attach(db, workspaceId, contactId, 'email', email)) return finish('unknown', 'identifier_conflict');
  const first = profile.first_name?.trim() || name.split(/\s+/)[0];
  const last = profile.last_name?.trim() || name.split(/\s+/).slice(1).join(' ');
  for (const [property, value] of Object.entries({ first_name: first, last_name: last, job_title: profile.title?.trim() })) {
    // Existing names/titles keep their authority; profile evidence remains available in the resolution record.
    if (!landed?.fields[property]) await saveField(contactId, property, value);
  }
  // Their face (GET-1010). Unlike a name it is kept current: the newest photo wins, so a Slack
  // photo replaces a LinkedIn link that has since expired.
  const photo = slackPhotoUrl(user);
  if (photo) await saveField(contactId, 'photo_url', photo);
  if (!landed?.companyIds.length) await d.link(db, workspaceId, contactId, companyId);
  return finish('external', slackId ? 'slack_identifier' : emailId ? 'email_identifier' : 'created_from_work_email',
    { contactId, companyId, name: [landed?.fields.first_name || first, landed?.fields.last_name || last].filter(Boolean).join(' ') || name });

  async function saveField(entityId, property, value) {
    if (!value || typeof value !== 'string' || (['first_name', 'last_name'].includes(property) && value.includes('@'))) return;
    const externalId = `profile/${key}/${entityId}/${property}/${createHash('sha256').update(value).digest('hex')}`;
    await d.observe(db, { workspaceId, entityId, kind: 'state', property, value, source: 'slack_identity', method: 'api',
      sourceConfidence: 0.9, externalId, sourceRef: `source://slack-profile/${key}`,
      raw: { slack_team_id: teamId, slack_user_id: user.id, profile_updated: user.updated ?? null, property, value } });
    await d.derive(db, workspaceId, entityId, property);
  }
}

/**
 * Display names for Slack mentions across the workspace (GET-976): `{ [slackUserId]: { name,
 * personId } }` for every member the resolver placed on a side. Display metadata only, beside the
 * original text, never in it. A member it could not place is left out, so a mention of them reads
 * as a Slack member rather than a guessed person; only a resolved customer links to a Person.
 */
export async function slackMemberNames(db, workspaceId) {
  const { data, error } = await db.from('slack_identity_resolutions')
    .select('slack_user_id, entity_id, status, details, checked_at')
    .eq('workspace_id', workspaceId).in('status', ['internal', 'external'])
    .order('checked_at', { ascending: true }).limit(2000);
  if (error) throw error;
  const out = {};
  for (const r of data || []) {
    const name = typeof r.details?.name === 'string' ? r.details.name.trim() : '';
    if (!name || !/^[UW][A-Z0-9]+$/.test(r.slack_user_id ?? '')) continue;
    out[r.slack_user_id] = { name, personId: r.status === 'external' ? r.entity_id ?? null : null };
  }
  return out;
}

/**
 * What the resolver last decided for each member of one Slack team: `{ userId: { status, entityId,
 * checkedAt } }`. The personal DM reader (GET-985) reads this before asking Slack about anyone, so a
 * teammate already placed is not looked up again every five minutes.
 */
export async function slackIdentityStatuses(db, workspaceId, teamId) {
  const { data, error } = await db.from('slack_identity_resolutions')
    .select('slack_user_id, entity_id, status, checked_at')
    .eq('workspace_id', workspaceId).eq('slack_team_id', teamId).limit(5000);
  if (error) throw error;
  const out = {};
  for (const r of data || []) out[r.slack_user_id] = { status: r.status, entityId: r.entity_id ?? null, checkedAt: r.checked_at ?? null };
  return out;
}
