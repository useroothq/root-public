// Stripe Connect (OAuth) — the "Connect Stripe" button flow. Lets a workspace
// connect THEIR Stripe so their payments auto-convert accounts to client. The whole
// downstream (payment_received -> client + company cascade + intent flip) is already
// live; this only replaces the paste-a-URL step.
//
// Activates the moment STRIPE_CONNECT_CLIENT_ID is set on the server. Until then
// /connect returns 503 (not configured) and the button stays disabled.
//
// Flow:  GET /connect -> Stripe authorize URL  ->  Stripe -> GET /callback (code)
//        -> exchange for the connected account id -> store in stripe_connections.
import { Router } from 'express';
import crypto from 'crypto';
import Stripe from 'stripe';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember, canWrite } from '../../lib/authz.mjs';
import { runStripeBackfill } from '../../lib/stripeBackfill.mjs';

export const stripeConnectRouter = Router();

const CLIENT_ID = () => process.env.STRIPE_CONNECT_CLIENT_ID || null;
const APP_URL = () => process.env.APP_URL || 'https://app.useroothq.com';
const API_URL = () => process.env.API_URL || 'https://api.useroothq.com';
const STATE_SECRET = () => process.env.STRIPE_CONNECT_STATE_SECRET || process.env.STRIPE_SECRET_KEY || 'dev-secret';

const signState = (ws) =>
  `${ws}.${crypto.createHmac('sha256', STATE_SECRET()).update(ws).digest('hex').slice(0, 32)}`;
const verifyState = (state) => {
  const [ws, sig] = String(state || '').split('.');
  if (!ws || !sig) return null;
  const good = crypto.createHmac('sha256', STATE_SECRET()).update(ws).digest('hex').slice(0, 32);
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good)) ? ws : null; } catch { return null; }
};

// GET /api/integrations/stripe/connect?workspaceId=… → { url } to redirect the user to.
stripeConnectRouter.get('/connect', verifySupabaseAuth, async (req, res) => {
  try {
    if (!CLIENT_ID()) return res.status(503).json({ error: 'stripe_connect_not_configured', message: 'STRIPE_CONNECT_CLIENT_ID is not set on the server yet.' });
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    if (!(await isWorkspaceMember(supabase, workspaceId, req.internalUserId))) return res.status(403).json({ error: 'unauthorized' });
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID(),
      scope: 'read_only',
      state: signState(String(workspaceId)),
      redirect_uri: `${API_URL()}/api/stripe-connect/callback`,
    });
    return res.json({ url: `https://connect.stripe.com/oauth/authorize?${params.toString()}` });
  } catch (err) {
    console.error('[stripe-connect/connect]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/integrations/stripe/callback?code=&state= — Stripe redirects the user here.
stripeConnectRouter.get('/callback', async (req, res) => {
  const back = (q) => res.redirect(`${APP_URL()}/settings/integrations?${q}`);
  try {
    if (req.query.error) return back('stripe=denied');
    const workspaceId = verifyState(req.query.state);
    const code = req.query.code;
    if (!workspaceId || !code) return back('stripe=invalid');
    if (!process.env.STRIPE_SECRET_KEY) return back('stripe=notconfigured');
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const token = await stripe.oauth.token({ grant_type: 'authorization_code', code });
    const account = token.stripe_user_id;
    if (!account) return back('stripe=failed');
    const supabase = getSupabaseClient();
    await supabase.from('stripe_connections').upsert({
      workspace_id: workspaceId,
      stripe_account_id: account,
      livemode: token.livemode !== false,
      connected_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id' });
    return back('stripe=connected');
  } catch (err) {
    console.error('[stripe-connect/callback]', err.message);
    return res.redirect(`${APP_URL()}/settings/integrations?stripe=error`);
  }
});

// POST /api/stripe-connect/backfill  { workspaceId, restrictedKey, apply?, since? }
// One-time import of a workspace's EXISTING Stripe payments so customers who already
// paid close the loop (the webhook alone only catches go-forward payments). Uses a
// read-only Stripe restricted key passed in the body — run once, NEVER stored.
//   apply=false (default) → dry run: counts + a sample of what WOULD be imported.
//   apply=true            → writes payment_received activities → cascade flips to Client.
stripeConnectRouter.post('/backfill', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, restrictedKey, apply, since } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const key = typeof restrictedKey === 'string' ? restrictedKey.trim() : '';
    // Prefer a restricted (rk_) read key; accept a secret (sk_) too but the UI steers to rk_.
    if (!/^(rk|sk)_(live|test)_/.test(key)) {
      return res.status(400).json({ error: 'restricted_key_required', message: 'Provide a Stripe restricted key (rk_live_… / rk_test_…) with read access to Charges and Customers.' });
    }
    const supabase = getSupabaseClient();
    if (!(await canWrite(supabase, workspaceId, req.internalUserId))) return res.status(403).json({ error: 'unauthorized' });

    const stripe = new Stripe(key);
    // Bound the scan so a single request can't run unbounded. Preview stays small (fast
    // feedback); apply goes deep. reachedLimit tells the UI when a window was truncated.
    const limit = apply === true ? 20000 : 500;
    const result = await runStripeBackfill({ supabase, stripe, workspaceId, apply: apply === true, since: since || null, limit });
    return res.json({ ok: true, apply: apply === true, ...result });
  } catch (err) {
    const msg = err?.raw?.message || err?.message || 'backfill_failed';
    console.error('[stripe-connect/backfill]', msg);
    // Surface a bad/insufficient key as a 400 so the UI can tell the user to fix it.
    if (/api key|permission|scope|authenticat|invalid/i.test(msg)) return res.status(400).json({ error: 'stripe_key_error', message: msg });
    return res.status(500).json({ error: 'internal_error', message: msg });
  }
});

// GET /api/integrations/stripe/status?workspaceId=… → connection state (for the button).
stripeConnectRouter.get('/status', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    if (!(await isWorkspaceMember(supabase, workspaceId, req.internalUserId))) return res.status(403).json({ error: 'unauthorized' });
    const { data } = await supabase.from('stripe_connections')
      .select('stripe_account_id, connected_at, livemode').eq('workspace_id', workspaceId).maybeSingle();
    return res.json({ connected: !!data, account: data?.stripe_account_id || null, connected_at: data?.connected_at || null, configured: !!CLIENT_ID() });
  } catch (err) {
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/integrations/stripe/disconnect?workspaceId=…
stripeConnectRouter.delete('/disconnect', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    if (!(await canWrite(supabase, workspaceId, req.internalUserId))) return res.status(403).json({ error: 'unauthorized' });
    await supabase.from('stripe_connections').delete().eq('workspace_id', workspaceId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'internal_error' });
  }
});
