// /api/slack/channels — read/write the channel<->account bindings from the app.
//
// The /root slash command writes the same slack_channel_map rows from inside
// Slack; this router is the in-app equivalent, so a future Settings UI can list
// a team's channels and bind each to an account without leaving Root.
//
// Workspace-scoped and auth'd like the rest of /api. Slack tokens never touch
// this surface — it only manages the mapping rows.

import { Router } from 'express';
import { listContacts, getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember } from '../../lib/authz.mjs';
import { requireFeature } from '../../lib/access.mjs';
import { configureSlackIngestion, discoverSlackIngestion } from '../../lib/slackIngestion.mjs';
import { slackIngestionSources, disableSlackIngestionSource, slackMemberNames } from '@useroothq/core/features';

export const slackChannelsRouter = Router();

// Names for @mentions in Slack text, for any member of the workspace (GET-976). Display names and
// Person ids the identity resolver already settled; never tokens, emails or message content.
slackChannelsRouter.get('/members', verifySupabaseAuth, async (req, res) => {
  const { workspaceId } = req.query;
  const db = getSupabaseClient();
  if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceMember(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
  try { return res.json({ members: await slackMemberNames(db, workspaceId) }); }
  catch { return res.status(503).json({ error: 'slack_members_unavailable' }); }
});

// Admin-only setup discovery. Never return tokens or message content.
slackChannelsRouter.get('/ingestion/setup', verifySupabaseAuth, requireFeature('slackReading'), async (req, res) => {
  const { workspaceId, channelId, cursor, search } = req.query;
  const db = getSupabaseClient();
  if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceAdmin(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
  try {
    if (typeof search === 'string') return res.json(await listContacts(db, workspaceId, { search: search.slice(0, 100), limit: 30 }));
    return res.json(await discoverSlackIngestion({ db, workspaceId,
      channelId: typeof channelId === 'string' ? channelId : undefined, cursor: typeof cursor === 'string' ? cursor : '' }));
  } catch (error) {
    const safe = /^[a-z_]+$/.test(error.message ?? '') ? error.message : 'slack_ingestion_unavailable';
    return res.status(400).json({ error: safe });
  }
});

slackChannelsRouter.post('/ingestion/preview', verifySupabaseAuth, requireFeature('slackReading'), async (req, res) => {
  const { workspaceId, channelId, externalAuthors, shareWithWorkspace, identityMode } = req.body ?? {};
  const db = getSupabaseClient();
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceAdmin(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
  try {
    return res.json(await configureSlackIngestion({ db, workspaceId, userId: req.internalUserId,
      channelId, externalAuthors, shareWithWorkspace, identityMode, preview: true }));
  } catch (error) {
    const safe = /^[a-z_]+$/.test(error.message ?? '') ? error.message : 'slack_ingestion_setup_failed';
    return res.status(400).json({ error: safe });
  }
});

// Public-channel extraction has a separate opt-in from the bot's account binding.
slackChannelsRouter.get('/ingestion', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspaceId;
  const db = getSupabaseClient();
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceAdmin(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
  // Channels only: a member's own DM sources are theirs (GET-985), not the workspace's settings.
  try { return res.json({ sources: (await slackIngestionSources(db, { workspaceId, enabledOnly: false })).filter(s => s.channel_visibility !== 'dm') }); }
  catch { return res.status(503).json({ error: 'slack_ingestion_unavailable' }); }
});

slackChannelsRouter.put('/ingestion', verifySupabaseAuth, requireFeature('slackReading'), async (req, res) => {
  const { workspaceId, channelId, externalAuthors, shareWithWorkspace, identityMode } = req.body ?? {};
  const db = getSupabaseClient();
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceAdmin(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
  try {
    return res.json({ source: await configureSlackIngestion({ db, workspaceId, userId: req.internalUserId,
      channelId, externalAuthors, shareWithWorkspace, identityMode }) });
  } catch (error) {
    const safe = /^[a-z_]+$/.test(error.message ?? '') ? error.message : 'slack_ingestion_setup_failed';
    return res.status(400).json({ error: safe });
  }
});

slackChannelsRouter.delete('/ingestion/:id', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspaceId;
  const db = getSupabaseClient();
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  if (!await isWorkspaceAdmin(db, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
  try { await disableSlackIngestionSource(db, workspaceId, req.params.id); return res.json({ ok: true }); }
  catch { return res.status(503).json({ error: 'slack_ingestion_unavailable' }); }
});

// GET /api/slack/channels?workspaceId=…  — list this workspace's bindings
slackChannelsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('slack_channel_map')
      .select('id, slack_channel_id, slack_channel_name, account_ref, created_at, updated_at')
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return res.json({ channels: data || [] });
  } catch (err) {
    console.error('[GET /api/slack/channels]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/slack/channels  { workspaceId, slackChannelId, slackChannelName?, accountRef }
slackChannelsRouter.post('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, slackChannelId, slackChannelName, accountRef } = req.body || {};
    if (!workspaceId || !slackChannelId || !accountRef) {
      return res.status(400).json({ error: 'workspaceId_slackChannelId_accountRef_required' });
    }
    const supabase = getSupabaseClient();
    // team_id comes from the workspace's Slack connection, so a mapping can't be
    // written for a workspace that hasn't connected Slack.
    const { data: provider } = await supabase
      .from('workflow_providers').select('id').eq('name', 'slack').maybeSingle();
    const { data: conn } = await supabase
      .from('workflow_provider_connections')
      .select('encrypted_credentials')
      .eq('workspace_id', workspaceId)
      .eq('provider_id', provider?.id)
      .maybeSingle();
    const teamId = conn?.encrypted_credentials?.slack_team_id;
    if (!teamId) return res.status(409).json({ error: 'slack_not_connected' });

    const { data, error } = await supabase
      .from('slack_channel_map')
      .upsert(
        {
          workspace_id: workspaceId,
          slack_team_id: teamId,
          slack_channel_id: slackChannelId,
          slack_channel_name: slackChannelName || null,
          account_ref: accountRef,
          created_by: req.internalUserId ?? null,
        },
        { onConflict: 'workspace_id,slack_channel_id' },
      )
      .select('id, slack_channel_id, slack_channel_name, account_ref')
      .single();
    if (error) throw error;
    return res.status(201).json({ channel: data });
  } catch (err) {
    console.error('[POST /api/slack/channels]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/slack/channels/:id?workspaceId=…
slackChannelsRouter.delete('/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    await supabase
      .from('slack_channel_map')
      .delete()
      .eq('id', id)
      .eq('workspace_id', workspaceId);
    return res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/slack/channels/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
