// The server's side of the research setup (GET-1400, PR 2): one step of one run at a time. See
// setup.mjs for the steps and the agent's side. The worker calls advanceRun each pass with what it
// can reach; everything that talks to the outside is passed in, so a test can run a whole setup.
//
//   deps.readSite(domain)      -> [{ url, text }]          the company's site
//   deps.search(query, objective) -> [{ url, title, text }] a web search, or deps.search null: none here
//   deps.emails()              -> [text]                    the starter's own sent business email
//   deps.credits(request)      -> text                      the model on credits
//   deps.queueOwn(request)     -> { id, timeout_at }        the model on the starter's own plan (root runner)
//   deps.ownStatus(own_call)   -> { state, answer? }        answered | pending | failed | timed_out | missing
//   deps.dropOwn(id)                                         the call is done with
//   deps.ownDocs()             -> [{ url, title, text }]    what the company already wrote down (GET-1518), optional

import { stepOf, runSteps, nextStep, serverCan, stepPrompt, parseStepAnswer, markStep, stopRun, dropLookalikes } from './setup.mjs';
import { applySetup, brainDigest } from './files.mjs';
import { ownSourcesFor, ownNote } from './ownSources.mjs';

/**
 * What the company does, in one sentence, from the brain the company step already wrote (MARKET.md's
 * overview in the digest), without the company's name: "a system architecture firm for independent P&C
 * insurance agencies". Null when the brain has none yet. Pure.
 */
export function aboutFromDigest(digest, company = null) {
  const line = String(digest ?? '').split('\n').find(l => l.includes('[brain/MARKET.md]'));
  if (!line) return null;
  let t = line.replace(/^.*?\[brain\/MARKET\.md\](\s*\([^)]*\))?:\s*/, '').replace(/[*_`>]/g, '').replace(/#+\s*(Market profile\s*)?(overview)?\s*/gi, '').trim();
  t = t.split(/(?<=[a-z0-9)])\.\s/)[0].replace(/[.…\s]+$/, '').trim();
  // "Rev-Box is a firm for ..." -> "a firm for ..."; "Rev-Box helps ..." -> "a company that helps ...".
  if (company) {
    const name = String(company).replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    t = t.replace(new RegExp('^' + name + '\\s+is\\s+', 'i'), '').replace(new RegExp('^' + name + '\\s+', 'i'), 'a company that ');
  }
  return t.length >= 20 ? t.slice(0, 220) : null;
}

/**
 * What the web search looks for, per step. Pure. Competitors are searched by what the company does
 * (`about`), not by its name: a name search finds the company's own pages and other companies with a
 * similar name, and the model then has no competitor to cite (rev-box.com, GET-1442).
 */
export function searchQueries(stepId, { company = null, website = null, about = null } = {}) {
  const who = [company, website ? `(${website})` : null].filter(Boolean).join(' ') || website || company || '';
  if (!who) return [];
  // Competitors: the category's best-known leaders first (GET-1463: the research found four tiny lookalikes and missed Gong).
  if (stepId === 'competitors' && about) return [`Best known companies that are ${about}`, `Top software for ${about}: leaders compared`, `Alternatives to ${who}: ${about}`];
  if (stepId === 'competitors') return [`${who} competitors and alternatives`, `${website ?? company} vs`, `Leading companies in ${who}'s category`];
  if (stepId === 'stack') return [`${who} customers tech stack integrations`, `${who} customers hiring`];
  if (stepId === 'keywords') return [`${who} category`, `${who} problem buyers search for`];
  return [];
}

/**
 * What each step's searches are for, sent with every query as Exa's `objective` (one step of a larger
 * task, GET-1424): which pages should rank first, which to leave out, and what to pull. Pure.
 */
export function searchObjective(stepId, { company = null, website = null } = {}) {
  const who = [company, website ? `(${website})` : null].filter(Boolean).join(' ') || 'the company';
  if (stepId === 'competitors') return `Find the competitors buyers compare ${who} with: the best-known market leaders in its category first, then close alternatives. Rank review sites, "best X software" lists, comparison pages and "alternatives to" articles first; leave out ${website ?? 'the company'}'s own pages and job boards. Pull each competitor's name, what it does, for whom, where it is strong and where it is weak.`;
  if (stepId === 'stack') return `Find which hiring and tech stack changes mark a good prospect for ${who}: the roles its customers hire and the tools they adopt or leave. Rank customer stories, integration pages and job descriptions first. Pull role titles and tool names.`;
  if (stepId === 'keywords') return `Find the words buyers use for the problem ${who} solves, its product category and its competitors. Rank buyer-written pages first: forums, reviews, comparison articles. Pull the exact phrases buyers use.`;
  return `Research ${who} for its go-to-market brain.`;
}

/**
 * The results a step reads: look-alike companies dropped, each page once, and for competitors the
 * company's own pages too (they are never a competitor and filled the slots). At most 12. Pure.
 */
export function searchResults(results, website, { ownSite = true } = {}) {
  const host = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
  const own = String(website ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const seen = new Set();
  return dropLookalikes(results, website).filter(r => {
    const key = String(r.url).replace(/\/+$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return ownSite || !own || (host(r.url) !== own && !host(r.url).endsWith(`.${own}`));
  }).slice(0, 12);
}

const NOTES = {
  no_website: 'No website set. Add it in Settings, or ask your agent.',
  needs_web_search: 'Needs a web search. Ask your agent to do this step.',
};

/**
 * Work the run's next step. -> { step, status } where status is the step's new state, or null when the
 * run has nothing left. What it finds is written into the files as the run's starter, a version noted
 * "From setup research" (GET-1425; the ICP, which needs the API's writer, stays a suggestion that the
 * next read of the brain accepts).
 */
// What each step looks for once it has read what it needs, shown on the step while the model works
// (GET-1508), so the screen says something specific before the first answer.
const WORKING = {
  company: 'Looking for your market', icp: 'Shaping your ICP and personas', competitors: 'Comparing your competitors',
  stack: 'Checking hiring and tech stack', voice: 'Learning your voice', keywords: 'Picking your keywords', signals: 'Choosing buying signals',
};
/** The note a step shows while the model works on it. Pure. */
export function workingNote(stepId) { return WORKING[stepId] ?? 'Thinking'; }

export async function advanceRun(db, run, ctx, deps, { stepId = null, signal = null } = {}) {
  const steps = runSteps(run.steps);
  // `stepId`: work that step (the worker runs the steps after the company step at the same time, GET-1463).
  const step = stepId ? steps.find(s => s.id === stepId && ['pending', 'running', 'waiting'].includes(s.status)) ?? null : nextStep(steps);
  if (!step) return null;
  // What the step is doing right now, on the step, so the screen can show it (GET-1463).
  // `signal`: the worker gave up on this step (its time limit) and marked it failed; nothing more is written.
  const doing = (note) => (signal?.aborted ? Promise.resolve(null) : markStep(db, run.workspace_id, run.id, step.id, { status: 'running', note }).catch(() => null));
  const actor = { userId: run.started_by ?? null, kind: 'system' };
  const finish = async (text, allowed) => {
    if (signal?.aborted) return { step: step.id, status: 'failed' };
    const items = parseStepAnswer(step.id, text, { allowed });
    let n = 0;
    const files = [];
    for (const it of items) {
      await doing(`Writing ${it.title ?? 'what it found'}`);
      try {
        const r = await applySetup(db, run.workspace_id, it, actor, { writers: deps.writers ?? {}, reason: it.reason, judge: deps.judge });
        if (r.applied || r.proposal) n++;
        const path = r.path ?? r.proposal?.path ?? null;
        if (path && !files.includes(path)) { files.push(path); await markStep(db, run.workspace_id, run.id, step.id, { status: 'running', files: [...files] }).catch(() => null); }
      }
      catch (e) { if (e?.code !== 'evidence_required') console.warn(`[brain-setup] ${run.id} ${step.id}: ${e?.message ?? e}`); }
    }
    await markStep(db, run.workspace_id, run.id, step.id, { status: 'done', note: n ? null : 'Nothing new found', add: n, own_call: null, ...(files.length ? { files } : {}) });
    return { step: step.id, status: 'done', proposals: n };
  };

  if (step.status === 'waiting' && step.own_call) {
    const s = await deps.ownStatus(step.own_call);
    if (s.state === 'pending') return { step: step.id, status: 'waiting' };
    await deps.dropOwn?.(step.own_call.id);
    if (s.state !== 'answered') {
      await markStep(db, run.workspace_id, run.id, step.id, { status: 'failed', note: s.state === 'timed_out' ? 'No answer from your Claude or Codex in 24 hours.' : 'Your Claude or Codex could not answer.', own_call: null });
      return { step: step.id, status: 'failed' };
    }
    return finish(s.answer?.answer ?? '', step.own_call.allowed ?? []);
  }

  const can = serverCan(step, { website: ctx.website, webSearch: typeof deps.search === 'function' });
  if (can !== true) {
    await markStep(db, run.workspace_id, run.id, step.id, { status: 'needs_agent', note: NOTES[can] ?? can });
    return { step: step.id, status: 'needs_agent' };
  }
  const def = stepOf(step.id);
  // What the company already wrote down comes first (GET-1518): a doc that covers this step is its draft.
  const allOwn = deps.ownDocs ? await Promise.resolve(deps.ownDocs()).catch(() => []) : [];
  const own = ownSourcesFor(step.id, allOwn);
  if (step.id === 'company' && allOwn.length) await doing(`Reading your docs: ${allOwn.length} file${allOwn.length === 1 ? '' : 's'}`);
  const startNote = ownNote(step.id, allOwn);
  if (startNote) await doing(startNote);
  if (def.needs.includes('website') && ctx.website) await doing(`Reading ${ctx.website}`);
  // Each page read is counted on the step as it lands (only the first step to read the site sees this;
  // the others get the pages the pass already read).
  const onPage = (n) => doing(`Read ${n} page${n === 1 ? '' : 's'}`);
  const site = def.needs.includes('website') && ctx.website ? await deps.readSite(ctx.website, { onPage }).catch(() => []) : [];
  const brain = (await brainDigest(db, run.workspace_id).catch(() => '')).slice(0, 6000);
  const qctx = { ...ctx, about: step.id === 'competitors' ? aboutFromDigest(brain, ctx.company) : null };
  if (def.needs.includes('web_search') && deps.search) await doing('Searching the web');
  const search = def.needs.includes('web_search') && deps.search
    ? searchResults((await Promise.all(searchQueries(step.id, qctx).map(q => deps.search(q, searchObjective(step.id, ctx)).catch(() => [])))).flat(), ctx.website, { ownSite: step.id !== 'competitors' }) : [];
  const emails = def.needs.includes('emails') ? await deps.emails().catch(() => []) : [];
  // The company step is the first read of the website. Nothing there (a wrong or dead domain): stop the
  // whole run and ask for the right website, instead of researching a company we couldn't read.
  if (step.id === 'company' && ctx.website && !site.length && !own.length) {
    await stopRun(db, run.workspace_id, run.id, step.id, { note: `Couldn't open ${ctx.website}. Check your website and try again.`, reason: 'website' });
    return { step: step.id, status: 'failed', stopped: 'website' };
  }
  if (!site.length && !search.length && !own.length && !(step.id === 'voice' && emails.length) && step.id !== 'signals') {
    await markStep(db, run.workspace_id, run.id, step.id, { status: 'needs_agent', note: ctx.website ? `Couldn't read ${ctx.website}. Ask your agent.` : NOTES.no_website });
    return { step: step.id, status: 'needs_agent' };
  }
  // A step with no page to cite (buying signals) cites the company's site.
  const allowed = [...own.map(d => d.url), ...site.map(p => p.url), ...search.map(r => r.url), ...(ctx.website ? [`https://${ctx.website}`] : [])];
  const request = stepPrompt(step.id, { company: ctx.company, website: ctx.website, site, emails, search, brain, own });
  if (run.ai_source === 'own_plan' && deps.queueOwn) {
    const call = await deps.queueOwn(request);
    if (call?.error || !call?.id) {
      await markStep(db, run.workspace_id, run.id, step.id, { status: 'failed', note: "Couldn't reach your Claude or Codex. Start it with `root runner install`." });
      return { step: step.id, status: 'failed' };
    }
    await markStep(db, run.workspace_id, run.id, step.id, { status: 'waiting', note: 'Waiting for your Claude or Codex', own_call: { id: call.id, timeout_at: call.timeout_at ?? null, allowed } });
    return { step: step.id, status: 'waiting' };
  }
  let text;
  await doing(workingNote(step.id));
  try { text = await deps.credits(request); }
  catch (e) {
    // The person sees a plain line; the provider's error (a 402, a timeout) stays in our logs (GET-1733).
    console.warn(`[BRAIN_SETUP] ${step.id} failed:`, String(e?.message ?? e).slice(0, 300));
    await markStep(db, run.workspace_id, run.id, step.id, { status: 'failed', note: "The research didn't run. Try again in a minute." });
    return { step: step.id, status: 'failed' };
  }
  return finish(text, allowed);
}
