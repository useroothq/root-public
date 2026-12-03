// Who we are, kept by Root (GET-1174): every workspace gets its Company page and every person
// their About you page without setting anything up. Once an hour, for each workspace:
//
//   Company   written from the website (the workspace's own domain) as soon as there is one, and
//             updated from what our people say on calls and the companies named there
//   About you written for each member from their calls once they have two, and updated as calls come
//
// An update runs only when there is something new (a call read since the page last changed, Hindsight's
// staleness check) and at most once a day per page. The page as it stands goes into the prompt, so an
// edit someone made is kept. Every write is a version with a one-line changelog. A page nobody reviewed
// keeps its "new" mark; a reviewed one stays reviewed. The model runs on the workspace's credits; out
// of credits, nothing is written and the next hour tries again.
import {
  createMessage, aboutCompany, companyEvidence, buildCompanyPagePrompt, buildCompetitorPagePrompt, competitorEvidence, notCompetitor, asNotCompetitor, isNotCompetitor, nameKey, COMPETITOR_FOLDER, buildPersonPagePrompt, withoutDraft, pageText, pageTitle,
  PROFILE_FOLDER, recordContextVersion,
} from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

const HOUR = 3_600_000;
const MIN_GAP = 20 * HOUR;   // at most about once a day per page
const env = (k) => (process.env[k] || '').trim();
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

async function write(system, user, feature, meter) {
  const msg = await createMessage({ meter, feature, tier: 'writing', model: env('SELF_PAGES_MODEL') || 'claude-sonnet-5', max_tokens: 4000,
    system, messages: [{ role: 'user', content: user }], fallback: false });
  const text = (msg.content?.find?.((b) => b.type === 'text')?.text ?? '').trim();
  if (!pageTitle(text)) throw new Error('no page in the answer');
  return text;
}

/** The newest Root version of a file, or null. */
async function lastWritten(sb, ws, fileId) {
  return must(await sb.from('workspace_context_file_versions').select('created_at').eq('workspace_id', ws).eq('file_id', fileId)
    .eq('author_kind', 'root').order('created_at', { ascending: false }).limit(1))[0]?.created_at ?? null;
}

/** Save a page: a new file, or a new version of the one there. A reviewed page stays reviewed. */
async function save(sb, ws, { have, insert, md, note, changelog }) {
  // GET-1465: what Root writes is accepted as written; nobody has to confirm it.
  const body = withoutDraft(md);
  const title = pageTitle(md);
  const file = have
    ? must(await sb.from('workspace_context_files').update({ title, body, updated_at: new Date().toISOString() }).eq('id', have.id).select('*').single())
    : must(await sb.from('workspace_context_files').insert({ workspace_id: ws, title, body, ...insert }).select('*').single());
  await recordContextVersion(sb, ws, file, { kind: 'root', name: 'Root', changelog });
  return file;
}

/** Calls read since `since` (engine v2), for the staleness check. */
async function callsSince(sb, ws, since) {
  return must(await sb.from('engine_v2_runs').select('id').eq('workspace_id', ws).eq('kind', 'conversation').gt('created_at', since ?? '1970-01-01').limit(50)).length;
}

// ── Company ────────────────────────────────────────────────────────────────────────────────────

/**
 * The company's own domain: the website set in General, else a domain the workspace owns. Never a
 * guess from a member's email (GET-1739: a sign-up from a university address got a Company page
 * about the university before the agent had asked for the website). No domain, no Company page yet.
 */
export async function websiteOf(sb, ws) {
  const site = String(must(await sb.from('workspaces').select('website').eq('id', ws).limit(1))[0]?.website ?? '').trim()
    .replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();
  if (site) return site;
  return must(await sb.from('workspace_own_domains').select('domain').eq('workspace_id', ws).limit(1))[0]?.domain ?? null;
}

async function fetchSite(domain) {
  const base = `https://${domain}`;
  const get = async (url) => { try { const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Root' }, signal: AbortSignal.timeout(15_000) }); return r.ok ? await r.text() : ''; } catch { return ''; } };
  const home = await get(base);
  const links = [...new Set([...home.matchAll(/href="([^"#?]+)"/g)].map((m) => m[1]).map((h) => (h.startsWith('/') ? base + h : h))
    .filter((h) => h.startsWith(base) && /about|product|how|pricing|customer|why|platform|features/i.test(h)))].slice(0, 5);
  const pages = [{ url: base, text: pageText(home) }];
  for (const url of links) { const t = pageText(await get(url), 6000); if (t.length > 200) pages.push({ url, text: t }); }
  return pages.filter((p) => p.text.length > 200);
}

/** Contact ids marked as teammates (is_internal). */
async function teammatesOf(sb, ws) {
  return new Set(must(await sb.from('claims').select('entity_id').eq('workspace_id', ws).eq('property', 'is_internal').is('invalid_at', null).eq('value', true)).map((r) => r.entity_id));
}

/** What our people and teammates said on calls about this company, and the companies named there. */
async function fromCalls(sb, ws, names) {
  return companyEvidence(await companyRuns(sb, ws, names), await teammatesOf(sb, ws));   // newest call first
}

async function companyPage(sb, ws, members) {
  const have = must(await sb.from('workspace_context_files').select('id, body, updated_at').eq('workspace_id', ws).eq('kind', 'about').limit(1))[0] ?? null;
  if (have) {
    const last = await lastWritten(sb, ws, have.id);
    if (last && Date.now() - Date.parse(last) < MIN_GAP) return null;
    if (!(await callsSince(sb, ws, have.updated_at))) return null;   // nothing new since the page last changed
  }
  const domain = await websiteOf(sb, ws);
  // A first Company page needs the company's own domain; an existing one keeps updating from calls.
  if (!domain && !have) return null;
  const pages = domain ? await fetchSite(domain) : [];
  const company = must(await sb.from('workspaces').select('name').eq('id', ws).limit(1))[0]?.name ?? null;
  const titled = have ? /^#\s+(.+)$/m.exec(withoutDraft(have.body))?.[1] ?? null : null;
  const { said, named } = await fromCalls(sb, ws, [titled, company, domain].filter(Boolean));
  if (!pages.length && !said.length) return null;
  const p = buildCompanyPagePrompt({ company, domain: domain ?? company ?? '', pages, said, named, current: have ? withoutDraft(have.body) : '' });
  const md = await write(p.system, p.user, 'self-page-company', { workspaceId: ws });
  const owner = members[0]?.user_id;
  await save(sb, ws, { have, md, note: `written from ${domain ?? 'your calls'}.`, changelog: have ? 'Updated from new calls' : `Written from ${domain ?? 'your calls'}`,
    insert: { kind: 'about', visibility: 'workspace', visibility_before_icp: 'workspace', icp_marked_at: new Date().toISOString(), created_by: owner, updated_by: owner } });
  return 'company';
}

// ── Competitors ──────────────────────────────────────────────────────────────────────────────

/** The latest read of each call about this company, with its date. */
async function companyRuns(sb, ws, names) {
  const seen = new Set();
  return must(await sb.from('engine_v2_runs').select('source_ref, occurred_at, created_at, output').eq('workspace_id', ws).eq('kind', 'conversation')
    .order('created_at', { ascending: false }).limit(300))
    .filter((r) => !r.source_ref || (!seen.has(r.source_ref) && seen.add(r.source_ref)))
    .filter((r) => aboutCompany(r.output?.frame?.venture, names))
    .map((r) => ({ date: String(r.occurred_at ?? r.created_at).slice(0, 10), output: r.output }));
}

/** One page per competitor named on calls about this company; updated when a newer call names them. */
async function competitorPages(sb, ws, names, ourCompany, about, owner) {
  const found = competitorEvidence(await companyRuns(sb, ws, names));
  if (!found.length) return 0;
  const files = must(await sb.from('workspace_context_files').select('id, title, body, updated_at').eq('workspace_id', ws).eq('folder', COMPETITOR_FOLDER));
  let n = 0;
  for (const c of found.slice(0, 15)) {
    const have = files.find((f) => nameKey(f.title) === c.key) ?? null;
    if (have && isNotCompetitor(have.body)) continue;   // found, or set by someone, to be no competitor: stays so
    if (have) {
      const last = await lastWritten(sb, ws, have.id);
      if (last && Date.now() - Date.parse(last) < MIN_GAP) continue;
      if (!c.calls.some((d) => d > String(have.updated_at).slice(0, 10))) continue;
    }
    try {
      const p = buildCompetitorPagePrompt({ ourCompany, about, competitor: c, current: have ? withoutDraft(have.body) : '' });
      const md = await write(p.system, p.user, 'self-page-competitor', { workspaceId: ws });
      const why = notCompetitor(md);
      if (why) {
        // No competitor: no page. One written earlier is kept with its versions, marked so it is not shown.
        if (have) {
          const file = must(await sb.from('workspace_context_files').update({ body: asNotCompetitor(have.body, why), updated_at: new Date().toISOString() }).eq('id', have.id).select('*').single());
          await recordContextVersion(sb, ws, file, { kind: 'root', name: 'Root', changelog: `Not a competitor: ${why}` });
        }
        continue;
      }
      await save(sb, ws, { have, md, note: `written from ${c.calls.length} call${c.calls.length === 1 ? '' : 's'}.`,
        changelog: have ? 'Updated from new calls' : `Written from ${c.calls.length} call${c.calls.length === 1 ? '' : 's'}`,
        insert: { kind: 'reference', folder: COMPETITOR_FOLDER, visibility: 'workspace', created_by: owner, updated_by: owner } });
      n++;
    } catch (err) { console.warn(`[SELF_PAGES] ${ws} competitor ${c.name}: ${err.message}`); }
  }
  return n;
}

// ── A person ───────────────────────────────────────────────────────────────────────────────────

async function callsOf(sb, ws, userId) {
  const docs = must(await sb.from('claims').select('value, valid_from').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .in('value->metadata->>doc_type', ['transcript', 'meeting_notes']).eq('value->metadata->>owner_user_id', userId).limit(500));
  const byRef = new Map();
  for (const d of docs) { const ref = d.value?.metadata?.source_ref; if (ref && !byRef.has(ref)) byRef.set(ref, d); }
  if (!byRef.size) return [];
  const runs = new Map();
  for (const r of must(await sb.from('engine_v2_runs').select('source_ref, output, created_at').eq('workspace_id', ws).eq('kind', 'conversation')
    .in('source_ref', [...byRef.keys()].slice(0, 300)).order('created_at', { ascending: false }))) if (!runs.has(r.source_ref)) runs.set(r.source_ref, r.output);
  return [...byRef.entries()].map(([ref, d]) => {
    const o = runs.get(ref);
    return {
      date: String(d.value?.metadata?.date ?? d.valid_from ?? '').slice(0, 10),
      title: String(d.value?.metadata?.title ?? d.value?.metadata?.source_title ?? '').replace(/^Meeting notes\s*[—-]\s*/i, ''),
      with: (o?.roster ?? []).filter((p) => p.side !== 'us' && p.onCall !== false && !/^speaker \d+$/i.test(p.name)).map((p) => ({ name: p.name, company: p.company ?? null })),
      frame: o?.frame?.type ?? null, about: o?.frame?.about ?? null, summary: o?.call?.summary ? String(o.call.summary).slice(0, 400) : null,
    };
  }).sort((a, b) => a.date.localeCompare(b.date)).slice(-40);
}

async function personPage(sb, ws, member) {
  const have = must(await sb.from('workspace_context_files').select('id, body, updated_at').eq('workspace_id', ws).eq('folder', PROFILE_FOLDER)
    .contains('shared_user_ids', [member.user_id]).limit(1))[0] ?? null;
  const calls = await callsOf(sb, ws, member.user_id);
  if (calls.length < 2) return null;
  if (have) {
    const last = await lastWritten(sb, ws, have.id);
    if (last && Date.now() - Date.parse(last) < MIN_GAP) return null;
    if (!calls.some((c) => c.date > String(have.updated_at).slice(0, 10))) return null;
  }
  const company = must(await sb.from('workspaces').select('name').eq('id', ws).limit(1))[0]?.name ?? null;
  const p = buildPersonPagePrompt({ name: member.name || member.email, email: member.email, company, calls, current: have ? withoutDraft(have.body) : '' });
  const md = await write(p.system, p.user, 'self-page-person', { workspaceId: ws, userId: member.user_id });
  await save(sb, ws, { have, md: md.replace(/^#\s+(.+)$/m, (_l, n) => `# ${n.replace(/^About\s+/i, '')}`), note: `written from ${calls.length} of your calls. Only you can see it.`,
    changelog: have ? 'Updated from new calls' : `Written from ${calls.length} calls`,
    insert: { kind: 'reference', folder: PROFILE_FOLDER, visibility: 'people', shared_user_ids: [member.user_id], created_by: member.user_id, updated_by: member.user_id } });
  return 'person';
}

/**
 * The pages of one person's own-plan read (GET-1316): the Company page and their About you page,
 * written inside the read so the model calls go to their plan. A workspace reading on its people's
 * plans is refused by the hourly pass below (it would spend our model), so without this its pages
 * never changed again. Same rules as the hourly pass: only when new calls came in, at most daily.
 */
export async function selfPagesForOwner(sb, ws, ownerUserId) {
  if (!ws || !ownerUserId) return 0;
  const rows = must(await sb.from('workspace_members').select('user_id, users(name, email)').eq('workspace_id', ws));
  const members = rows.map((r) => ({ user_id: r.user_id, name: r.users?.name ?? null, email: r.users?.email ?? null }));
  const me = members.find((m) => m.user_id === ownerUserId);
  if (!me) return 0;
  let written = 0;
  try { if (await companyPage(sb, ws, members)) written++; }
  catch (err) { console.warn(`[SELF_PAGES] ${ws} company (own plan): ${err.message}`); }
  try { if (await personPage(sb, ws, me)) written++; }
  catch (err) { console.warn(`[SELF_PAGES] ${ws} ${ownerUserId} (own plan): ${err.message}`); }
  return written;
}

/** One pass over every workspace. Returns how many pages were written. */
export async function keepSelfPages(sb) {
  const rows = must(await sb.from('workspace_members').select('workspace_id, user_id, users(name, email)').limit(5000));
  const byWs = new Map();
  for (const r of rows) byWs.set(r.workspace_id, [...(byWs.get(r.workspace_id) ?? []), { user_id: r.user_id, name: r.users?.name ?? null, email: r.users?.email ?? null }]);
  let written = 0;
  for (const [ws, members] of byWs) {
    const gate = await mayReadWorkspace(ws).catch(() => ({ allowed: true }));
    if (gate?.allowed === false) continue;
    try { if (await companyPage(sb, ws, members)) written++; }
    catch (err) { console.warn(`[SELF_PAGES] ${ws} company: ${err.message}`); }
    try {
      const about = must(await sb.from('workspace_context_files').select('body').eq('workspace_id', ws).eq('kind', 'about').limit(1))[0]?.body ?? null;
      const company = must(await sb.from('workspaces').select('name, website').eq('id', ws).limit(1))[0] ?? {};
      const titled = about ? pageTitle(withoutDraft(about))?.replace(/^About\s+/i, '') ?? null : null;
      written += await competitorPages(sb, ws, [titled, company.name, company.website].filter(Boolean), titled ?? company.name ?? null,
        about ? withoutDraft(about).slice(0, 3000) : '', members[0]?.user_id);
    } catch (err) { console.warn(`[SELF_PAGES] ${ws} competitors: ${err.message}`); }
    for (const m of members) {
      try { if (await personPage(sb, ws, m)) written++; }
      catch (err) { console.warn(`[SELF_PAGES] ${ws} ${m.user_id}: ${err.message}`); }
    }
  }
  return written;
}
