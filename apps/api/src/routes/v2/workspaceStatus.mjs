import { onboardingOpening, onboardingClosing } from '../../lib/onboardingScript.mjs';
import { Router } from 'express';
import {
  getSupabaseClient,
  listNotes,
  listSignals,
  learnedIcpScorer,
  hasLearnedIcpScorer,
  listTriggers,
  countHygieneProposals,
  listHygieneProposals,
  updateHygieneProposalStatus,
  readContextFromReq,
  principalFromReq,
  toolsFor,
} from '@useroothq/core';
import { requireAdminKey } from '../../lib/v2Query.mjs';
import { learnedIcpModel } from '../../lib/icpScorer.mjs';
import { markWorkspaceActivated } from '../../lib/onboardingState.mjs';
import { hasLiveWebhook } from '../../lib/webhookStatus.mjs';
import { resolveWhoami } from '../../lib/whoami.mjs';
import { loadWhoamiSetup } from '../../lib/whoamiSetup.mjs';
import { setupSteps, identityToConfirm } from '../../lib/setupSteps.mjs';
import { onboardingProgress, withDeferral, stampOnboardingDone, DEFERRABLE_STEPS } from '../../lib/onboardingProgress.mjs';
import { normalizeWebsite, setWorkspaceIdentity } from '../../lib/workspaceIdentity.mjs';
import { appUrl } from '../../lib/oauth.mjs';
import { requireFeature, resolveTeamAndPlan, resolveRequestTeam, hasFeature, isSelfHosted } from '../../lib/access.mjs';
import { planAnswer } from '../api/plan.mjs';
import { loadTeamUsage, usageBudget } from '../../lib/usageSummary.mjs';
import { runClosedDeals } from '../../lib/closedDealsRecord.mjs';
import { ICP_TEMPLATE } from '../../lib/icpTemplate.mjs';
import { nativeGoogleConfigured } from '../../providers/googleNative.mjs';

// ── /v2/workspace — the agent's setup surface ────────────────────────────────
//
// Root is built for the agent to operate, not the human to click:
//
//   GET  /v2/workspace/status         — the "one main call". Returns the whole
//                                       state of the workspace in one shot: is it
//                                       onboarded, is the GTM foundation built, which
//                                       integrations are connected, is CRM sync
//                                       configured, are webhooks/triggers live —
//                                       plus a ranked next_steps list so the agent
//                                       knows what to set up next without being asked.
//   GET  /v2/workspace/whoami         — who the key acts as (the MCP's whoami); POST saves about_you.
//   POST /v2/workspace/scoring-model  — build the learned ICP model (Cloud).
//   GET  /v2/workspace/icp/model      — the learned ICP model.
//   GET  /v2/workspace/crm-hygiene, POST /v2/workspace/crm-hygiene/:id — CRM hygiene proposals.
//
// All are API-key auth (verifyApiKey sets req.workspaceId) and logged to the
// Ops page via logV2Op, so every agent setup action is visible to the human.

export const workspaceStatusV2Router = Router();

const DAY = 86400000;
const ageDays = (ts) => (ts ? Math.floor((Date.now() - new Date(ts).getTime()) / DAY) : null);
const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };

// ── GET /v2/workspace/status ───────────────────────────────────────────────────
workspaceStatusV2Router.get('/status', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;

    const [workspace, notes, signalCount, connections, crmConfigs, hygieneOpen, webhookCount, webhookLive, triggers, linkedinRows, contactCount] =
      await Promise.all([
        safe(async () => {
          const { data } = await supabase
            .from('workspaces')
            .select('id, name, website, business_type, plan_model, default_signup_stage')
            .eq('id', workspaceId)
            .maybeSingle();
          return data || null;
        }),
        safe(() => listNotes(supabase, workspaceId, {}, readContextFromReq(req)), []),
        safe(async () => {
          const { count } = await supabase
            .from('scorecard_signals')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspaceId);
          return count ?? 0;
        }, 0),
        safe(async () => {
          const { data } = await supabase
            .from('workflow_provider_connections')
            .select('id, name, is_verified, last_used_at, provider:workflow_providers(name, display_name, category)')
            .eq('workspace_id', workspaceId);
          return data ?? [];
        }, []),
        safe(async () => {
          const { data } = await supabase
            .from('crm_sync_configs')
            .select('provider, auto_sync, push_activities, hygiene_enabled, hygiene_cadence, updated_at')
            .eq('workspace_id', workspaceId);
          return data ?? [];
        }, []),
        safe(() => countHygieneProposals(supabase, workspaceId, 'proposed'), 0),
        safe(async () => {
          const { count } = await supabase
            .from('workspace_webhook_subscriptions')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspaceId);
          return count ?? 0;
        }, 0),
        // Is a webhook actually in play — hand-added OR delivering. The count above only
        // sees the hand-added kind, so on its own it told an agent to "set up webhooks"
        // for a workspace whose Fireflies hook had been firing all morning.
        safe(() => hasLiveWebhook(supabase, workspaceId), false),
        safe(() => listTriggers(supabase, workspaceId), []),
        safe(async () => {
          const { data } = await supabase
            .from('workspace_linkedin_connections')
            .select('id').eq('workspace_id', workspaceId).limit(1);
          return data ?? [];
        }, []),
        safe(async () => {
          const { count } = await supabase
            .from('contacts')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspaceId);
          return count ?? 0;
        }, 0),
      ]);

    // ── Plan + feature availability (so the agent doesn't push paid features) ──
    const plan = await safe(async () => (await resolveTeamAndPlan(req)).plan, null);
    const crmSyncAvailable  = isSelfHosted() || (!!plan && hasFeature(plan.id, 'crmSync'));
    // CRM sync is open on self-host (GET-576); on cloud it is plan-gated.
    // ICP scoring is too, where the build has the learned scorer: it is Root Cloud's model
    // (GET-754 slice 8), so an open-source build reports it unavailable and scores accounts
    // with the workspace's own model (POST /v2/scores). Mirrors requireFeature('icpScoring').
    const icpScoringAvailable = hasLearnedIcpScorer() && (isSelfHosted() || (!!plan && hasFeature(plan.id, 'icpScoring')));

    // ── Onboarding: the workspace's basic identity ──
    //
    // NOTE this is the PROFILE, not the gate. The gate — "is this workspace set up" — is
    // whether an ICP exists, and it is answered in exactly one place (see `icpDone` below
    // and /api/onboarding/status, which agree by construction). Conflating the two is what
    // produced three different answers to the same question and locked users out of
    // workspaces that were finished.
    const profileMissing = [];
    if (!workspace?.name)          profileMissing.push('name');
    if (!workspace?.website)       profileMissing.push('website');
    if (!workspace?.business_type) profileMissing.push('business_type');
    const onboardingDone = !!(workspace?.website && workspace?.business_type);

    // ── Foundations — ICP only (2026-08-22). Root holds the ICP and nothing else;
    // positioning, voice, outreach and the rest are not foundations Root tracks.
    // Runtime-agnostic: the slot can be mirrored from a file (source 'claude_code')
    // or stored in Root ('root').
    const PB_KINDS = ['icp'];
    const foundationRows = await safe(async () => {
      const { data } = await supabase.from('foundations')
        .select('kind, source, file_path, updated_at').eq('workspace_id', workspaceId);
      return data ?? [];
    }, []);
    const foundations = PB_KINDS.map((k) => {
      const r = (foundationRows || []).find((x) => x.kind === k);
      return { kind: k, exists: !!r, source: r?.source ?? null, file_path: r?.file_path ?? null };
    });
    const foundationsMissing = foundations.filter((p) => !p.exists).map((p) => p.kind);
    const foundationsComplete = foundationsMissing.length === 0;

    // THE GATE. A workspace is set up when it has an ICP — that is the one artifact every
    // other part of the product reads (scoring, attention, the briefs, get_foundation), and
    // it is the same question /api/onboarding/status answers. Same row, same answer.
    const icpSlot = foundations.find((p) => p.kind === 'icp');
    const icpDone = !!icpSlot?.exists;

    // ── GTM foundation ──
    // "Built" = the in-app wizard ran (source 'playbook') OR the agent wrote real
    // GTM context (source 'agent'). Agent-operated onboarding is first-class — it
    // must count. A lone onboarding-seeded ICP line (source 'onboarding') does NOT,
    // so a bare new workspace still gets the setup prompt: hence the >= 2 threshold.
    const foundationFacts = (notes || []).filter((n) => n.source === 'playbook' || n.source === 'agent');
    const icpNotes      = (notes || []).filter((n) => n.category === 'ICP');
    const hasModel      = signalCount > 0;
    const foundationDone  = foundationFacts.length >= 2 || hasModel;
    const staleFacts    = foundationFacts.filter((n) => {
      const a = ageDays(n.reaffirmed_at || n.created_at);
      return a != null && a >= 90;
    }).length;

    // ── ICP file sync — the two-way symbiosis drift state. If the ICP was synced
    // from a repo file (sync_icp), surface where, and whether the model has evolved
    // since the last sync (so the agent re-runs export_icp_model to update the file).
    const icpSourceNote = icpNotes.find((n) => n?.metadata?.source_path);
    let icpSync = null;
    if (icpSourceNote) {
      const activeSignals = await safe(() => listSignals(supabase, workspaceId, { activeOnly: true }), []);
      const scorer = await learnedIcpScorer();
      const currentMv = activeSignals.length && scorer ? scorer.modelVersion(activeSignals) : null;
      const syncedMv = icpSourceNote.metadata?.synced_model_version ?? null;
      icpSync = {
        synced_from: icpSourceNote.metadata.source_path,
        synced_at: icpSourceNote.reaffirmed_at || icpSourceNote.created_at,
        synced_hash: icpSourceNote.metadata?.synced_hash ?? null,
        model_version: currentMv,
        // The model has learned new signals since the file was last written → the
        // file is stale, run export_icp_model. Null synced version (legacy import) → unknown.
        model_changed: !!(syncedMv && currentMv && syncedMv !== currentMv),
      };
    }

    // ── Integrations (verified connections), with CRM + enrichment derived ──
    const verified = (connections || []).filter((c) => c.is_verified === true);
    const connectedList = verified.map((c) => ({
      name: c.provider?.display_name || c.name,
      category: c.provider?.category || null,
      last_used_at: c.last_used_at || null,
    }));
    const enrichment = verified.find((c) => c.provider?.category === 'enrichment') || null;

    // ── Recommended onboarding integrations (the order the agent should guide) ──
    const provName = (c) => (c.provider?.name || c.name || '').toLowerCase();
    const gmailConnected   = verified.some((c) => /gmail|google|smtp|imap/.test(provName(c)) || c.provider?.category === 'email');
    const meetingConnected = verified.some((c) => c.provider?.category === 'meetings');
    const linkedinConnected = (linkedinRows || []).length > 0;
    const recordCount = typeof contactCount === 'number' ? contactCount : 0;
    const hasWebhooks = webhookLive || (Array.isArray(triggers) ? triggers.length : 0) > 0;

    // Self-host: some channels are configured at the INSTANCE level (env vars +
    // restart), not per-workspace in the app — and the agent CANNOT set env vars.
    // Surface what's wired so the agent tells the operator which to set.
    const selfHosted     = isSelfHosted();
    const unipileEnv     = !!(process.env.UNIPILE_API_KEY && process.env.UNIPILE_DSN);
    const resendEnv      = !!process.env.RESEND_API_KEY;
    const googleOauthEnv = nativeGoogleConfigured();   // GET-765: the install's own Google OAuth app

    // ── CRM sync ──
    const crmSyncConfigured = (crmConfigs || []).length > 0;
    const crmProviders = (crmConfigs || []).map((c) => ({
      provider: c.provider,
      auto_sync: !!c.auto_sync,
      hygiene_enabled: !!c.hygiene_enabled,
      hygiene_cadence: c.hygiene_cadence || null,
    }));

    const triggerCount = Array.isArray(triggers) ? triggers.length : 0;

    // ── Ranked next steps — the onboarding sequence, in order. Guide the user
    // through these top-down; later steps build on earlier ones. ──
    const next_steps = [];

    // 0. DISCOVER. Before anything else, before a single question: look at what they
    //    already have.
    //
    //    This step exists because the setup used to open by interrogating the user for a
    //    business type while an icp.md sat unread in their repo two directories away. The
    //    people who install Root are the people who write these files. Asking them to
    //    describe, out loud, something they already wrote down is the fastest way to look
    //    like every other tool they've abandoned.
    //
    //    Reconcile, don't create. The end state is identical either way; the difference is
    //    whether we respected what was already there.
    if (!icpDone) {
      next_steps.push({
        id: 'discover_context',
        title: 'Find the context they already have — BEFORE asking them anything',
        why: 'Most people who install Root have already written their ICP down somewhere. That file IS the ICP. Drafting a second one next to it is worse than useless: now there are two, and they disagree.',
        how: [
          'SCAN FIRST. Do not ask a single setup question until you have looked.',
          'WHERE: context/, .claude/, gtm/, docs/, and the repo root.',
          'WHAT: files named icp*, positioning*, pricing*, competitors*, market* — the inputs to the ICP.',
          'ALSO INSIDE: read CLAUDE.md and README.md — an ICP is often a heading in there ("## Who we sell to", "## Ideal customer") rather than a file of its own.',
          'THEN MAP the ICP onto the ONE thing Root keeps: icp. Positioning, voice, outreach, messaging and the rest are NOT foundations Root tracks; do not sync them here.',
          '(a) EXACT MATCH — context/icp.md exists and is real: sync it AS-IS with sync_foundation(kind, body, file_path). DO NOT REWRITE IT. It is already the thing we wanted; your job is to mirror it, not to improve it. Their repo stays the author.',
          '(b) DIFFERENT SHAPE — it lives in a CLAUDE.md heading, or docs/who-we-sell-to.md: extract it, write the canonical context/<kind>.md in THEIR repo, sync that, and TELL THEM what you moved and where from. Never silently.',
          '(c) NOTHING FOUND — say so, then go to the profile step and draft from their website.',
          'REPORT when you are done: what you found, what you moved, what you drafted, what is still empty. A user who watches you discover their own file trusts everything you do next.',
          'NO FILESYSTEM (Codex, claude.ai): skip the scan, say so, and go straight to the profile step.',
        ].join(' '),
      });
    }

    // 1. Profile. AFTER discovery — by now you may already know the website and what they
    //    sell, from files you just read.
    if (!onboardingDone) {
      next_steps.push({
        id: 'onboarding',
        title: 'Finish onboarding the workspace',
        why: `Missing: ${profileMissing.join(', ')}. Everything else builds on the workspace knowing who you are and who you sell to.`,
        how: 'FIRST use whatever you learned in discover_context — if their files already name the company, the site, or who they sell to, do not ask again. For what is genuinely missing: ask for the company name + website, then RESEARCH the company from its website yourself (home, product, pricing, about, customers/case studies) so you can pre-fill instead of interrogating the user. Confirm service-or-software and a first cut of the ideal customer, then call set_workspace_profile. Treat this research as the groundwork for the GTM foundation next — dig in now, do not just collect a one-liner.',
      });
    }

    // 2. Context files — the ICP symbiosis. The user's ICP / positioning / pricing
    // live in their OWN repo files; the agent syncs them in with sync_icp (and the
    // learned model is written back with export_icp_model). If they have no such
    // files, the agent scaffolds a context/ folder. Comes right after the profile
    // because the scoring model is seeded from this. Claude Code only — other
    // clients have no filesystem, so the ICP is captured in set_workspace_profile.
    if (onboardingDone && !icpSync && !foundationDone) {
      next_steps.push({
        id: 'context_files',
        title: 'Sync the ICP & GTM context from the user\'s files (or scaffold them)',
        why: 'The ICP scoring model is seeded from the user\'s own ICP/positioning/pricing. Keeping it in their repo means they edit it in one place and Root learns from it — no second copy to maintain.',
        how: 'CLAUDE CODE: first SCAN the project for existing context — folders like context/, .claude/, gtm/ and files named icp*, positioning*, pricing*, competitors*, market*. '
          + 'If found, read them and call sync_icp with each file mapped to a section (and its source_path). '
          + 'If NONE exist, SCAFFOLD a context/ folder — icp.md, positioning.md, pricing.md, market.md, competitors.md, gtm-motion.md — filled from the profile research you already did plus a short interview, then call sync_icp on them. '
          + 'For icp.md, use the CANONICAL ICP TEMPLATE below as the exact skeleton — keep every section heading (The buyer, Who is a fit, Who is NOT a fit, Trigger signals, Anchors) and the root:icp block, and replace each <!-- guidance --> with the workspace\'s real answers. The buyer section is not optional: it is the qualitative context the scoring model and every agent read. '
          + 'sync_icp builds the scoring model on first sync, so after this accounts start getting scored. '
          + 'OTHER CLIENTS (Codex / claude.ai, no repo): skip the files — the ICP you set in set_workspace_profile is enough to seed the model; build_icp_model from there.\n\n'
          + '--- CANONICAL ICP TEMPLATE (context/icp.md) ---\n'
          + ICP_TEMPLATE,
      });
    }

    // 2b. Foundation — the ICP, the one policy Root keeps (it scores every account).
    // Positioning, voice, outreach etc. are company knowledge now (company repo), not
    // foundations. Only the ICP slot is checked — a half-finished setup resumes here.
    if (onboardingDone && !foundationsComplete) {
      next_steps.push({
        id: 'setup_foundations',
        title: `Set up the ICP foundation (${PB_KINDS.length - foundationsMissing.length}/${PB_KINDS.length} done — missing: ${foundationsMissing.join(', ')})`,
        why: 'The ICP is the one policy Root keeps — it scores every account, and every agent reads the same versioned ICP via get_foundation. Positioning, voice, outreach and the rest are NOT foundations anymore; they live in the company repo as company knowledge.',
        how: [
          'FRAME IT FIRST: tell the user you are bringing in their ICP — the one rule-doc Root holds, because it scores accounts. (Positioning, voice, messaging etc. belong in the company repo, not here — do not set them up as foundations.)',
          'DETECT THE ENVIRONMENT: check your OWN tools. Can you read/write files? If yes, look for a context/ folder + an ICP file (icp*). No file tools (Claude Desktop / claude.ai) = store the ICP in Root only, no files.',
          'FOR THE ICP, pick a posture by how much content already exists:',
          '(a) CONTENT EXISTS — a real icp file, or a doc the user pastes: MIRROR it. Read it, confirm with the user ("found your ICP, bringing it in as-is, good?"), then sync_foundation(kind:"icp", body, file_path). If it looks stale/thin or conflicts with their recent deals, FLAG it — do not blindly copy.',
          '(b) INFERABLE — no doc but a website / a few customers: DRAFT the ICP from research, then CONFIRM. "I read your site, here is a draft ICP, two things to check: ..." then sync_foundation(kind:"icp").',
          '(c) BLANK — nothing to go on: INTERVIEW. Ask together: ICP (industry, size, buyer role, the trigger). Co-create, then sync_foundation(kind:"icp").',
          'WRITE IT: file-capable runtime -> write the ICP file in that runtime\'s convention (Claude Code: context/icp.md; Codex: AGENTS.md; else a root/ folder) AND sync_foundation with file_path. No filesystem -> sync_foundation with NO file_path (stored in Root).',
          'DO NOT set up positioning, voice, outreach or messaging here — those are not foundations Root tracks.',
          'RULES: never silently create — always confirm the draft with the user first. When the ICP exists, you are done.',
        ].join(' '),
      });
    }

    // 3. Core channels — Gmail/email, LinkedIn, a meeting note-taker. These are
    // the first sources of truth. Connected in the APP (OAuth / native), not by
    // the agent.
    if (onboardingDone && !gmailConnected) {
      next_steps.push({
        id: 'connect_email',
        title: 'Connect email (Gmail, recommended)',
        why: 'Email is the main channel of record. Without it the account timeline stays empty.',
        how: selfHosted
          ? `Self-hosted: Gmail and Google Calendar connect with the operator's own Google OAuth app — GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in root.env (the redirect URI defaults to https://<API_DOMAIN>/api/oauth/google/callback)${googleOauthEnv ? ' (set ✓ — the user clicks Connect with Google on the Integrations page)' : ' (NOT set — the operator creates the OAuth client, adds them + restarts first)'}. Custom SMTP/IMAP works with no env. You cannot set env vars — tell the operator.`
          : 'Gmail uses Google OAuth, so the user connects it on the Integrations page (you cannot do OAuth). If they are not on Google, they can add custom SMTP/IMAP there. Point them to it.',
      });
    }
    if (onboardingDone && !linkedinConnected) {
      next_steps.push({
        id: 'connect_linkedin',
        title: 'Connect LinkedIn (recommended)',
        why: 'LinkedIn is a core GTM channel. Root has a native LinkedIn integration.',
        how: selfHosted
          ? `Self-hosted: LinkedIn runs on Unipile at the INSTANCE level — UNIPILE_API_KEY + UNIPILE_DSN in root.env${unipileEnv ? ' (set ✓ — the user connects their account on the Integrations page)' : ' (NOT set — the operator must add these first; Unipile is a paid third-party account, then restart)'}. There is no public LinkedIn API; you cannot set env vars — tell the operator.`
          : 'There is NO public LinkedIn API — Root connects it natively (via Unipile) and the user configures it on the Integrations page in the app. Tell them to set it up there; you cannot connect it programmatically. (Apify / HeyReach etc. are not needed — the native one covers it.)',
      });
    }
    if (onboardingDone && !meetingConnected) {
      next_steps.push({
        id: 'connect_meetings',
        title: 'Connect a meeting note-taker (recommended)',
        why: 'Calls become part of the record — what was discussed, objections, next steps.',
        how: 'Fireflies, Fathom, Granola, Fellow, Calendly, or Cal.com. These connect in the app on the Integrations page (or via webhook). Recommend one.',
      });
    }

    // 3. Enrichment / outbound — agent CAN connect key-based ones directly.
    if (onboardingDone && !enrichment) {
      next_steps.push({
        id: 'connect_enrichment',
        title: 'Connect enrichment (Prospeo or Apollo)',
        why: 'Enrichment fills job title, seniority, company size — the signals the ICP model scores on.',
        how: 'These are key-based — ask the user for the API key and call connect_integration. Outbound senders (Instantly etc.) are key-based too.',
      });
    }

    // 4. Webhooks — so the tools just connected actually push data in.
    if (onboardingDone && verified.length > 0 && !hasWebhooks) {
      next_steps.push({
        id: 'webhooks',
        title: 'Set up webhooks for the tools you connected',
        why: 'Several tools (Instantly, Fireflies, Calendly, …) only deliver events via webhook, so without one their data never reaches Root.',
        how: 'For each connected tool that pushes events, set up its webhook (set_trigger for outbound, or point the tool at the Root inbound webhook on the Webhooks page). Especially the sequencer + note-taker.',
      });
    }

    // 5. First records — CSV into Accounts. But channels FIRST: a record imported
    // before any channel is connected has nothing to backfill activity from, so it
    // lands as a bare name + score with an empty timeline. Adapt the step.
    const anyChannelConnected = gmailConnected || linkedinConnected || meetingConnected;
    if (onboardingDone && recordCount === 0) {
      next_steps.push(anyChannelConnected
        ? {
            id: 'import_records',
            title: 'Add the first records (CSV, ideally from the CRM)',
            why: 'An empty workspace has nothing to score or act on. Importing the CRM contacts seeds the account record, and your connected channels can backfill their real activity.',
            how: 'Tell the user to upload a CSV on the Accounts page, ideally exported from their CRM. After import, run backfill enrichment + activity so the records get scored and their past interactions attach. You cannot upload the file — guide them to it.',
          }
        : {
            id: 'import_records',
            title: 'Connect a channel FIRST, then add records',
            why: 'Importing records before any channel (LinkedIn/Gmail/meeting note-taker) is connected leaves them as names with an ICP score but an EMPTY timeline — there is no connected source to backfill their past activity from. Connect channels first so the import actually comes alive.',
            how: 'Do NOT rush to a CSV yet. First get the core channels connected — LinkedIn + Gmail at minimum, ideally a meeting note-taker — and any other relevant tools, so that once records are imported you can backfill real activity onto them. ONLY THEN upload the CSV (ideally exported from the CRM) on the Accounts page. Importing into a workspace with no channels gives a score but no history.',
          });
    }

    // 6. GTM foundation — once the context is synced, turn it into a scoring model
    // and sharpen it on real outcomes. The context itself comes from the files
    // synced in step 2 (sync_icp); this step is the model on top of it.
    if (onboardingDone && !foundationDone) {
      next_steps.push({
        id: 'gtm_playbook',
        title: 'Build the ICP scoring model and sharpen it on real outcomes',
        why: 'No ICP scoring model yet, so accounts are not scored for fit. This is what makes Root prioritise — and it is only as good as the context behind it.',
        how: 'The GTM context comes from the user\'s files (step 2, sync_icp), which usually builds the model on first sync. If it has not, OR to make it real: '
          + '(1) CONTEXT: make sure their context files are filled and synced (sync_icp) — a one-line ICP is not enough. Do REAL research of their website (home, product, pricing, about, case studies) to fill any gaps before syncing. '
          + '(2) CONFIRM: show the user the drafted context and let them correct it BEFORE you build anything — never build silently off your own guesses. '
          + '(3) OUTCOMES (ask EARLY): get a handful of closed-WON and closed-LOST customer domains and call train_icp_model — a model trained on real outcomes beats one from a description, and the won-vs-lost contrast sharpens the ICP. '
          + '(4) BUILD: if no model exists yet, call build_icp_model. '
          + '(5) WRITE BACK: call export_icp_model and write the learned model into the user\'s context/icp.md so their file reflects what Root learned.',
      });
    }

    // 6a. ICP file write-back — the model has learned new signals since the ICP
    // file was last synced, so the file is stale. Nudge the agent to write it back.
    if (icpSync?.model_changed) {
      next_steps.push({
        id: 'icp_writeback',
        title: 'Write the updated ICP model back to the file',
        why: `The scoring model has evolved since ${icpSync.synced_from} was last synced — the learned block in that file is out of date.`,
        how: `Call export_icp_model and write the returned block into ${icpSync.synced_from} (replace the existing block between the root:icp markers). If the user has edited that file, re-run sync_icp first to pull their changes back in.`,
      });
    }

    // 6b. Routing preferences — Claude Code only, optional finishing touch once
    // the workspace is set up. (No done-signal exists, so it's surfaced as the
    // last optional step.)
    if (onboardingDone && foundationDone) {
      next_steps.push({
        id: 'routing_preferences',
        title: 'Set routing preferences (Claude Code, optional)',
        why: 'So GTM questions default to Root even when the user does not say "Root" — instead of the agent reaching for raw CRM/HubSpot/Salesforce/Gong/Granola.',
        how: 'ONLY if you are Claude Code: call get_routing_preferences and write the text to the user\'s CLAUDE.md (ask: this project ./CLAUDE.md, or all projects ~/.claude/CLAUDE.md). Not applicable to Codex/other clients — skip it there.',
      });
    }

    // 7. CRM sync — only if the plan includes it.
    if (onboardingDone && crmSyncAvailable && !crmSyncConfigured) {
      next_steps.push({
        id: 'crm_sync',
        title: 'Set up CRM sync',
        why: 'Keeps the account record in step with the system of record.',
        how: 'Confirm which CRM (must be connected) and the create/hygiene policy, then configure_crm_sync.',
      });
    }

    if (hygieneOpen > 0) {
      next_steps.push({
        id: 'hygiene_review',
        title: `${hygieneOpen} hygiene proposal${hygieneOpen === 1 ? '' : 's'} awaiting review`,
        why: 'Hygiene proposals are human accept/deny decisions — surface them so they do not pile up.',
        how: 'Point the user to the CRM Sync page to accept or dismiss them.',
      });
    }

    return res.json({
      workspace: workspace
        ? {
            id: workspace.id,
            name: workspace.name || null,
            website: workspace.website || null,
            business_type: workspace.business_type || null,
            plan_model: workspace.plan_model || null,
            default_signup_stage: workspace.default_signup_stage || null,
          }
        : { id: workspaceId },
      plan: {
        id: plan?.id || 'api',
        name: plan?.name || plan?.id || 'api',
        crm_sync: crmSyncAvailable,
        icp_scoring: icpScoringAvailable,
      },
      self_hosted: selfHosted,
      // On self-host, these channels are wired via root.env (instance-level), not
      // per-workspace. true = the env vars are set; the agent guides the operator
      // to set the missing ones + restart (it cannot set env itself).
      env_integrations: selfHosted
        ? { linkedin_unipile: unipileEnv, email_resend: resendEnv, gmail_oauth: googleOauthEnv }
        : null,
      setup: {
        // THE GATE. Same question, same answer, as /api/onboarding/status. If this is
        // false the workspace is not set up, whatever else on this object says.
        icp: {
          done: icpDone,
          source: icpSlot?.source ?? null,        // 'claude_code' = their repo is the author
          file_path: icpSlot?.file_path ?? null,
        },
        onboarding: { done: onboardingDone, missing: profileMissing },
        gtm_playbook: {
          done: foundationDone,
          facts: foundationFacts.length,
          icp_facts: icpNotes.length,
          model: hasModel,
          stale_facts: staleFacts,
        },
        icp_sync: icpSync,
        foundations: { complete: foundationsComplete, missing: foundationsMissing, slots: foundations },
        integrations: { count: verified.length, connected: connectedList },
        // The recommended onboarding integrations, in priority order.
        recommended: {
          email: gmailConnected,
          linkedin: linkedinConnected,
          meeting_notetaker: meetingConnected,
          enrichment: !!enrichment,
        },
        records: { count: recordCount },
        crm_sync: {
          available: crmSyncAvailable,
          configured: crmSyncConfigured,
          providers: crmProviders,
          pending_hygiene_proposals: hygieneOpen,
        },
        enrichment: { connected: !!enrichment, provider: enrichment?.provider?.display_name || null },
        webhooks: { count: webhookCount },
        triggers: { count: triggerCount },
      },
      next_steps,
    });
  } catch (err) {
    console.error('[GET /v2/workspace/status]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// Workspace configuration is the team's: the writes below take an admin-scoped key, so a member's
// own connector can't rewrite the team's ICP or scoring (GET-1059).

// ── POST /v2/workspace/scoring-model ─────────────────────────────────────────
// Agent-callable: build (or rebuild) the ICP scoring model from the GTM context
// the workspace has recorded. This is the second half of building the GTM
// foundation — the agent syncs the context from the user's files with sync_icp, then
// calls this to turn it into a weighted scoring model. Pass force:true to rebuild over
// an existing model. Shares its implementation with the human web route.
workspaceStatusV2Router.post('/scoring-model', requireAdminKey, requireFeature('icpScoring'), async (req, res) => {
  try {
    const learned = await learnedIcpModel();
    const supabase = getSupabaseClient();
    const force = req.body?.force === true;
    const r = await learned.seedScorecardFromMemory(supabase, req.workspaceId, { force });

    if (r.status === 'exists') {
      return res.status(409).json({
        error: 'model_exists',
        message: 'A scoring model already exists. Pass force:true to rebuild it.',
        signals: r.signals,
      });
    }
    if (r.status === 'no_icp_memory') {
      return res.status(400).json({
        error: 'no_gtm_context',
        message: 'No GTM context yet. Sync the user\'s ICP/context files with sync_icp first (or scaffold context/icp.md, then sync_icp), then build the model.',
      });
    }
    if (r.status === 'translation_failed') {
      return res.status(502).json({ error: 'translation_failed', message: 'Could not build a model from the current context.' });
    }
    return res.status(201).json({ ok: true, signals: r.signals });
  } catch (err) {
    console.error('[POST /v2/workspace/scoring-model]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /v2/members — who is on this workspace, and who this key acts AS.
// Central to the per-member scope model: an agent should be able to see its own
// identity (whoami) and the roster. Emails are PII, so they're shown only to an
// admin key, or to the caller for their own row.
// Exported: GET /v2/members mounts it (routes/v2/members.mjs); /v2/workspace/members, the same
// handler under a second address, was removed (GET-1765).
export async function listWorkspaceMembers(req, res) {
  try {
    const supabase = getSupabaseClient();
    const isAdmin = req.viewerScope === 'admin';
    const meId = req.noContent ? null : req.memberUserId ?? null;
    const { data } = await supabase
      .from('workspace_members')
      .select('role, user_id, users:user_id(id, name, email, profile_picture_url)')
      .eq('workspace_id', req.workspaceId);
    const members = (data || []).map((m) => {
      const u = m.users || {};
      const you = !!(meId && u.id === meId);
      return {
        user_id: u.id ?? m.user_id,
        name: u.name || null,
        role: m.role,
        email: (isAdmin || you) ? (u.email || null) : null, // PII: admin key or your own row only
        avatar_url: u.profile_picture_url || null,
        you,
      };
    });
    return res.json({
      you: { user_id: meId, scope: req.viewerScope || 'admin' },
      members,
      count: members.length,
    });
  } catch (err) {
    console.error('[GET /v2/members]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
}

// GET /v2/workspace/whoami — the acting identity behind this key: the workspace, the
// person, their scope (admin = whole workspace; member = own book + shared graph), their
// GTM role(s) (job_roles — a person can hold several, e.g. AE + founder), and the key's
// capability. The identity primitive the plugin's whoami tool reads. See PRIVACY_MODEL.md.
workspaceStatusV2Router.get('/whoami', (req, res) => answerWhoami(req, res));

/**
 * What to tell someone about their plan once onboarding is done (GET-1871). Null on a paid plan.
 * Exported for tests.
 */
export function planNote(plan, app = '', now = Date.now()) {
  const connect = `${app}/settings?section=integrations`;
  const upgrade = `${app}/settings?section=billing&change=1`;
  if (plan?.kind === 'trial' && plan.trial?.endsAt) {
    const days = Math.max(1, Math.ceil((Date.parse(plan.trial.endsAt) - now) / 86_400_000));
    return {
      kind: 'team_trial', days_left: days, link: connect,
      say: `You have Root Team free for ${days} more day${days === 1 ? '' : 's'}. Team adds the Inbox, Companies, People and the data model, with your CRM, calls and email read in. Connect your data to use it: ${connect}`,
    };
  }
  if (plan?.kind === 'free') {
    return {
      kind: 'free', link: upgrade,
      say: `${plan.trial?.ended ? 'Your Team trial has ended, so you are on Free.' : 'You are on Free.'} Your GTM Brain, audits and roadmaps keep working. Team ($149 a month) adds the Inbox, Companies, People and the data model, with your CRM, calls and email read in: ${upgrade}`,
    };
  }
  return null;
}

async function answerWhoami(req, res) {
  try {
    const supabase = getSupabaseClient();
    const answer = await resolveWhoami(supabase, {
      workspaceId:  req.workspaceId,
      memberUserId: req.noContent ? null : req.memberUserId ?? null,
      scope:        req.viewerScope || 'admin',
      capability:   req.keyCapability || 'read_write',
    });
    // The budget, so an agent knows what it has left before it spends. The same read as
    // GET /v2/usage and the billing panel (lib/usageSummary.mjs). Never fails whoami: a
    // metering hiccup reads as usage: null, not a broken identity call.
    const teamUsage = await safe(async () => {
      const { team } = await resolveRequestTeam(req);
      return loadTeamUsage(supabase, team);
    });
    const usage = await safe(async () => (teamUsage ? usageBudget(teamUsage) : null));
    // What's set up, for the /start skill. Same rule: a failure here leaves the identity standing.
    const more = await safe(() => loadWhoamiSetup(supabase, {
      workspaceId: req.workspaceId, scope: req.viewerScope || 'admin',
      memberUserId: req.noContent ? null : req.memberUserId ?? null, usage, teamUsage,
    }), {});
    // What this caller's role can use, so MCP lists only that (GET-1111).
    // Only the tools this build serves: a self-hosted (open-source) install has no Cloud tools (GET-1716).
    const tools = toolsFor(principalFromReq(req));
    // Names the sign-up made from the email address, for whoami to ask about first (GET-1739).
    const setup = { ...answer.setup, ...more, identity: answer.you?.user_id ? identityToConfirm({ workspaceName: answer.workspace?.name, you: answer.you }) : null };
    // Where setup stands and the one thing to do next (GET-1666). None on a workspace that is set up.
    const next_steps = setupSteps(setup, { tools, appUrl: appUrl(), admin: (req.viewerScope || 'admin') === 'admin' });
    // Where onboarding stands (GET-1865): the Brain, the audit, the roadmap, one state each. The same
    // answer in every agent and the app, so a new chat resumes instead of starting over.
    const { onboarding_progress: stored, ...setupOut } = setup;
    const onboarding = stored === undefined ? null : onboardingProgress(setup, stored);
    // The first time it is done, stamp it once (the Team trial pop-up and the funnel read it).
    if (onboarding?.done && !onboarding.done_at) {
      const now = new Date().toISOString();
      if (await stampOnboardingDone(supabase, req.workspaceId, stored, now)) onboarding.done_at = now;
    }
    // The plan (GET-1869): Free, the Team trial, or Team, and which Team features it has, so the
    // agent says "that is part of Team" instead of retrying a 402. Null on self-host and on a glitch.
    const plan = isSelfHosted() ? null : await safe(async () => {
      const { data: ws } = await supabase.from('workspaces').select('team_id').eq('id', req.workspaceId).maybeSingle();
      if (!ws?.team_id) return null;
      const { data: sub, error } = await supabase.from('subscriptions').select('plan_id, plan_name, status, is_comp, trial_ends_at, current_period_end, stripe_subscription_id').eq('team_id', ws.team_id).maybeSingle();
      if (error) return null;
      const { planId, kind, name, trial, features } = planAnswer(sub ?? null);
      return { id: planId, kind, name, trial, features };
    });
    // Once onboarding is done (GET-1871): what the agent tells them about their plan, the same as the
    // app's pop-up. The Team trial and its days left, or, after it, Free and the way to Team.
    const plan_note = onboarding?.done && plan ? planNote(plan, appUrl()) : null;
    // How to open and close onboarding in the agent (GET-1891): what they get by the end, and once it
    // is done, what to run next, what to connect and where security questions are answered.
    const opening = onboardingOpening(onboarding, { asksAboutYou: next_steps[0]?.id === 'about_you' });
    const closing = onboardingClosing(onboarding, setupOut, { appUrl: appUrl(), plan_note });
    return res.json({ ...answer, setup: setupOut, onboarding, plan, plan_note, opening, closing, you: { ...answer.you, tools }, usage, next_step: next_steps[0] ?? null, next_steps });
  } catch (err) {
    console.error('[GET /v2/workspace/whoami]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
}

// POST /v2/workspace/whoami { your_name?, workspace_name?, website?, defer?, resume? } (GET-1739): who they
// are, set from the chat. A sign-up in Claude or ChatGPT never passes /welcome, so the agent asks and saves
// it here. Your own name is yours to set; the workspace's name and website are the admin's.
// defer / resume: 'audit' | 'roadmap', skip an onboarding step for now or take it back up (GET-1865),
// the admin's. -> what GET returns.
workspaceStatusV2Router.post('/whoami', async (req, res) => {
  try {
    if (req.keyCapability === 'read_only') return res.status(403).json({ error: 'read_only_key' });
    const { your_name, workspace_name, website: rawSite, defer, resume } = req.body ?? {};
    const supabase = getSupabaseClient();
    // Skip the audit or the roadmap for now, or take it back up (GET-1865). Workspace-wide, so the admin's.
    if (defer != null || resume != null) {
      if ((req.viewerScope || 'admin') !== 'admin') return res.status(403).json({ error: 'admin_key_required', detail: 'Only a workspace admin can skip or resume an onboarding step.' });
      for (const step of [defer, resume].filter((v) => v != null)) {
        if (!DEFERRABLE_STEPS.includes(step)) return res.status(400).json({ error: 'not_deferrable', detail: `Only ${DEFERRABLE_STEPS.join(' or ')} can be skipped; the GTM Brain cannot.` });
      }
      const { data: ws, error: readErr } = await supabase.from('workspaces').select('onboarding_progress').eq('id', req.workspaceId).maybeSingle();
      if (readErr) throw readErr;
      const next = withDeferral(ws?.onboarding_progress, { defer: defer ?? null, resume: resume ?? null, by: req.memberUserId ?? null });
      const { error } = await supabase.from('workspaces').update({ onboarding_progress: next }).eq('id', req.workspaceId);
      if (error) throw error;
    }
    if (your_name != null) {
      const name = String(your_name).trim().slice(0, 120);
      if (!name || name.includes('@')) return res.status(400).json({ error: 'invalid_name', detail: 'Send their full name, like Ana Lopez.' });
      if (!req.memberUserId) return res.status(400).json({ error: 'no_person', detail: 'This key acts for no one person, so there is no name to set.' });
      const { error } = await supabase.from('users').update({ name }).eq('id', req.memberUserId);
      if (error) throw error;
    }
    if (workspace_name != null || rawSite != null) {
      if ((req.viewerScope || 'admin') !== 'admin') return res.status(403).json({ error: 'admin_key_required', detail: 'Only a workspace admin can set the company name and website.' });
      const website = rawSite != null ? normalizeWebsite(rawSite) : null;
      if (rawSite != null && !website) return res.status(400).json({ error: 'invalid_website', detail: 'Send the company website, e.g. harborline.example.' });
      await setWorkspaceIdentity(supabase, req.workspaceId, { name: workspace_name != null ? String(workspace_name) : null, website });
    }
    return answerWhoami(req, res);
  } catch (err) {
    console.error('[POST /v2/workspace/whoami]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── GET /v2/workspace/crm-hygiene ────────────────────────────────────────────
// Open (or filtered) hygiene proposals, with the contact each one targets.
workspaceStatusV2Router.get('/crm-hygiene', requireFeature('crmSync'), async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const proposals = await listHygieneProposals(supabase, workspaceId, {
      status: req.query.status || 'proposed',
      limit: Math.min(Number(req.query.limit) || 100, 200),
    });
    const entityIds = [...new Set(proposals.map(p => p.entity_id).filter(Boolean))];
    const byId = {};
    if (entityIds.length) {
      const { data: contacts } = await supabase.from('contacts')
        .select('id, first_name, last_name, email, company').in('id', entityIds);
      for (const c of contacts || []) byId[c.id] = { name: [c.first_name, c.last_name].filter(Boolean).join(' ') || null, email: c.email || null, company: c.company || null };
    }
    return res.json({ proposals: proposals.map(p => ({ ...p, contact: p.entity_id ? byId[p.entity_id] ?? null : null })) });
  } catch (err) {
    console.error('[GET /v2/workspace/crm-hygiene]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── POST /v2/workspace/crm-hygiene/:id ───────────────────────────────────────
// Approve or dismiss a hygiene proposal (records the decision; applying to the
// CRM stays the /api path's job for now).
workspaceStatusV2Router.post('/crm-hygiene/:id', requireAdminKey, requireFeature('crmSync'), async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const status = req.body?.status;
    if (!['approved', 'dismissed'].includes(status)) return res.status(400).json({ error: 'status must be approved or dismissed' });
    const row = await updateHygieneProposalStatus(supabase, workspaceId, req.params.id, status);
    if (!row) return res.status(404).json({ error: 'proposal_not_found' });
    await supabase.from('workspace_system_log').insert({
      workspace_id: workspaceId, source: row.provider,
      event_type: status === 'approved' ? 'proposal_approved' : 'proposal_dismissed',
      summary: `${status === 'approved' ? 'Approved' : 'Dismissed'} ${row.kind}${row.field ? ` — ${row.field}` : ''}`,
      contact_id: row.entity_id || null, metadata: { proposal_id: row.id, kind: row.kind },
    }).then(() => {}, () => {});
    return res.json({ ok: true, status });
  } catch (err) {
    console.error('[POST /v2/workspace/crm-hygiene/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── POST /v2/icp/closed-deals ────────────────────────────────────────────────
// Agent-callable: build the ICP scoring model from REAL closed deals. Enriches
// each domain, links known contacts, and runs contrastive lift (won vs lost) to
// discover the signals that actually predict revenue, then re-scores open
// accounts. Shares its implementation with the web "Add deals" flow.
// Exported: POST /v2/icp/closed-deals mounts it (routes/v2/icp.mjs). Its old address,
// POST /v2/workspace/closed-deals, was removed (GET-1765).
export async function recordClosedDeals(req, res) {
  try {
    const { won = [], lost = [] } = req.body || {};
    const r = await runClosedDeals(getSupabaseClient(), req.workspaceId, { won, lost });
    if (r.need_more_deals) {
      return res.status(400).json({ error: 'need_more_deals', message: 'Give at least one closed-won or closed-lost domain.' });
    }
    // Building the model from closed deals is the last step of the plugin's onboarding, and on
    // both surfaces it is now how an ICP comes to exist at all. So it is what marks the
    // workspace set up — otherwise a workspace the plugin fully onboarded gets pushed into the
    // app's welcome flow, because it never wrote the hand-authored ICP the old gate looked for.
    await markWorkspaceActivated(getSupabaseClient(), req.workspaceId, 'plugin:record_closed_deals');
    return res.status(201).json({ ok: true, ...r });
  } catch (err) {
    console.error('[POST /v2/icp/closed-deals]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
}

// ── GET /v2/workspace/icp/model ───────────────────────────────────────────────
// The Root→file direction of the ICP symbiosis (export_icp_model). Returns the
// learned scoring model (signals + lift + calibration) rendered as the fenced
// <!-- root:icp --> block, plus the target file path Root recorded at import.
// The agent writes the block back into that file with its native editor.
// The model is the learned scorer's (lib/icpModel.mjs). Until one is learned, GET /v2/icp reports has_model false.
const NO_LEARNED_MODEL = Object.freeze({
  has_model: false, has_outcomes: false, target_path: null, block: null, block_start: null, block_end: null,
  signals: [], calibration: null, quality: null, model_version: null,
});

/** The learned ICP model as GET /v2/workspace/icp/model serves it. Also read by GET /v2/icp. */
export async function readIcpModel(supabase, workspaceId) {
  const learned = await learnedIcpModel();
  return learned ? learned.readIcpModel(supabase, workspaceId) : { ...NO_LEARNED_MODEL };
}

workspaceStatusV2Router.get('/icp/model', async (req, res) => {
  try {
    return res.json(await readIcpModel(getSupabaseClient(), req.workspaceId));
  } catch (err) {
    console.error('[GET /v2/workspace/icp/model]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

