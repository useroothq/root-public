// Inbound webhook router — registers routes for all signal sources.
// Each route validates the workspace_id, checks HMAC auth where supported,
// then delegates to the source-specific handler.

import { Router } from 'express';
import crypto from 'crypto';
import { getSupabaseClient } from '@useroothq/core';
import { handleFireflies } from './handlers/fireflies.mjs';
import { handleFathom } from './handlers/fathom.mjs';
import { handleGranola } from './handlers/granola.mjs';
import { handleFellow } from './handlers/fellow.mjs';
import { handleRB2B } from './handlers/rb2b.mjs';
import { handleCalendly } from './handlers/calendly.mjs';
import { handleCalCom } from './handlers/calcom.mjs';
import { handleStripe } from './handlers/stripe.mjs';
import { handleComposio } from './handlers/composio.mjs';
import { handlePostHog } from './handlers/posthog.mjs';
import { inboundAllowed, inboundTrusted, untrustedFirefliesBody, dropForLapsedTrial } from './inboundGate.mjs';
import { handleWhatsAppWebhook } from '@useroothq/core/features';
import { handleLinkedIn } from './handlers/linkedin.mjs';
import { handleRecall } from './handlers/recall.mjs';
import { enqueueForRetry } from '../utils/webhookInbox.mjs';

// Ops metering note: each webhook handler writes its own workspace_system_log
// row (the live op log), and workspace_system_log.billable_ops defaults to 1 —
// so every inbound webhook is metered as 1 op without any extra call here.

export const webhookRouter = Router();

export function verifyHmac(req, secret) {
  if (!secret) return false;
  const sig = req.headers['x-root-signature'] || req.headers['x-hub-signature-256'];
  if (!sig) {
    // A secret is configured but the request carried no signature header. We still
    // reject (fail-closed is correct — otherwise an attacker bypasses HMAC by just
    // omitting the header), but log it so a misconfiguration is diagnosable instead
    // of a silent 401. If the provider genuinely doesn't sign, unset its *_WEBHOOK_SECRET.
    console.warn('[webhook] signing secret set but request has no x-hub-signature-256/x-root-signature header — rejecting. Unset the *_WEBHOOK_SECRET if this provider does not sign.');
    return false;
  }
  // The HMAC MUST be computed over the exact raw bytes the sender signed. Re-serializing
  // the parsed body (JSON.stringify(req.body)) changes key order / whitespace / unicode
  // escaping, so a valid signature would never match. req.rawBody is captured by the
  // express.json({ verify }) hook in index.mjs.
  const body = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

// All inbound routes accept /:workspaceId so the worker can handle any workspace without needing
// API key auth. A self-hoster's *_WEBHOOK_SECRET still wins where set; otherwise the URL's token
// is the proof (inboundGate.mjs).

// A trial that ended stops taking pushes as well as pulls (GET-1087). Ahead of every source.
webhookRouter.use(dropForLapsedTrial);

// LinkedIn and WhatsApp through Unipile, and the Recall meeting bot. Mounted ahead of the
// catch-all at the end, which would otherwise answer them first. Their retry reprocessors
// register in src/index.mjs.

// LinkedIn (Unipile). Supports both URL styles:
//   /linkedin/:workspaceId                  (path param, HMAC header)
//   /linkedin?workspace_id=...&secret=...   (Unipile style, query param secret)
webhookRouter.post(['/linkedin/:workspaceId', '/linkedin'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });

  const envSecret = process.env.LINKEDIN_WEBHOOK_SECRET;
  if (envSecret) {
    const querySecret = req.query.secret || '';
    const hasValidHmac = verifyHmac(req, envSecret);
    let hasValidQuerySecret = false;
    try {
      hasValidQuerySecret = querySecret.length === envSecret.length &&
        crypto.timingSafeEqual(Buffer.from(querySecret), Buffer.from(envSecret));
    } catch { /* length mismatch → false */ }
    if (!hasValidHmac && !hasValidQuerySecret) {
      return res.status(401).json({ error: 'invalid_signature' });
    }
  } else if (!inboundAllowed(req, 'linkedin', workspaceId)) {
    return res.status(401).json({ error: 'invalid_signature' });
  }

  handleLinkedIn(req, res, workspaceId).catch(async err => {
    console.error('[WEBHOOK/linkedin] handler threw, queuing for retry:', err.message);
    await enqueueForRetry(getSupabaseClient(), { workspaceId, source: 'linkedin', req, err });
    // Reply 200 so Unipile doesn't retry on its own — we own retries now.
    if (!res.headersSent) res.status(200).json({ ok: true, queued: true });
  });
});

// A teammate's own WhatsApp (GET-1354), through the same Unipile: message_received for one
// member's account. The URL's token proves the delivery; the account it names must be a WhatsApp
// connection in that same workspace, or nothing is filed.
webhookRouter.post('/whatsapp', (req, res) => {
  const workspaceId = req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  if (!inboundAllowed(req, 'whatsapp', workspaceId)) return res.status(401).json({ error: 'invalid_signature' });
  const db = getSupabaseClient();
  handleWhatsAppWebhook(db, req.body, { workspaceId })
    .then((r) => res.json({ ok: true, ...r }))
    .catch(async (err) => {
      console.error('[WEBHOOK/whatsapp] handler threw, queuing for retry:', err.message);
      await enqueueForRetry(db, { workspaceId, source: 'whatsapp', req, err });
      if (!res.headersSent) res.status(200).json({ ok: true, queued: true });
    });
});

// The meeting bot (GET-1092). Off until RECALL_* is set: the route answers 404, so an install
// without Recall has no open endpoint.
webhookRouter.post('/recall', (req, res) => {
  if (!process.env.RECALL_WEBHOOK_VERIFICATION_SECRET) return res.status(404).json({ error: 'not_configured' });
  handleRecall(req, res).catch(err => {
    console.error('[WEBHOOK/recall] handler threw:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'webhook_failed' });
  });
});

webhookRouter.post('/fireflies/:workspaceId', (req, res) => {
  const workspaceId = req.params.workspaceId;
  const secret = process.env.FIREFLIES_WEBHOOK_SECRET;
  if (secret ? !verifyHmac(req, secret) : !inboundAllowed(req, 'fireflies', workspaceId)) {
    return res.status(401).json({ error: 'invalid_signature' });
  }
  if (!secret && !inboundTrusted(req, 'fireflies', workspaceId)) req.body = untrustedFirefliesBody(req.body);
  handleFireflies(req, res, req.params.workspaceId).catch(err => {
    console.error('[WEBHOOK/fireflies]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

webhookRouter.post(['/fathom/:workspaceId', '/fathom'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  // Fathom uses its own svix-based signature — handled inside the handler
  handleFathom(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/fathom]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

// Granola uses the Standard Webhooks signature (webhook-id / webhook-timestamp /
// webhook-signature) with a per-connection signing secret — verified inside the
// handler, which has the DB access to look up the right secret for this workspace.
webhookRouter.post(['/granola/:workspaceId', '/granola'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  handleGranola(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/granola]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

// Fellow answers its own url_verification challenge and verifies the svix signature
// against the per-connection secret inside the handler. The handler ACKs before it
// processes (Fellow's 15s budget), hence the headersSent guard.
webhookRouter.post(['/fellow/:workspaceId', '/fellow'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  handleFellow(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/fellow]', err);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  });
});

webhookRouter.post('/rb2b/:workspaceId', (req, res) => {
  const secret = process.env.RB2B_WEBHOOK_SECRET;
  if (secret ? !verifyHmac(req, secret) : !inboundAllowed(req, 'rb2b', req.params.workspaceId)) {
    return res.status(401).json({ error: 'invalid_signature' });
  }
  handleRB2B(req, res, req.params.workspaceId).catch(err => {
    console.error('[WEBHOOK/rb2b]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

// Calendly uses its own signing format (Calendly-Webhook-Signature: t=<ts>,v1=<hmac>)
// with a per-workspace signing key stored on the connection. Verification lives
// in the handler so it has DB access to look up the right key.
webhookRouter.post(['/calendly/:workspaceId', '/calendly'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  handleCalendly(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/calendly]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

// Cal.com — signature verification in handler (x-cal-signature-256, per-workspace secret)
webhookRouter.post(['/cal_com/:workspaceId', '/cal_com'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  handleCalCom(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/cal_com]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

webhookRouter.post(['/stripe/:workspaceId', '/stripe'], (req, res) => {
  const workspaceId = req.params.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  const secret = process.env.STRIPE_INBOUND_WEBHOOK_SECRET;
  if (secret ? !verifyHmac(req, secret) : !inboundAllowed(req, 'stripe', workspaceId)) {
    return res.status(401).json({ error: 'invalid_signature' });
  }
  handleStripe(req, res, workspaceId).catch(err => {
    console.error('[WEBHOOK/stripe]', err);
    res.status(500).json({ error: 'internal_error' });
  });
});

// Composio — ONE project-level webhook for Gmail + Calendar triggers (no workspaceId in the
// path). svix signature verification + workspace resolution happen inside the handler, off
// the connected-account id in the payload. Registered before the catch-all so /composio
// (a single path segment) is matched here, not swallowed by /:source/:workspaceId.
webhookRouter.post('/composio', (req, res) => {
  handleComposio(req, res).catch(err => {
    console.error('[WEBHOOK/composio]', err);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  });
});

// PostHog (GET-751) — the destination is created on connect with a per-workspace secret, sent
// as X-Root-Secret. Verification lives in the handler: it needs the stored secret.
// A throw here came before the secret was checked, so nothing is queued: PostHog retries a 5xx.
webhookRouter.post('/posthog/:workspaceId', (req, res) => {
  handlePostHog(req, res, req.params.workspaceId).catch(err => {
    console.error('[WEBHOOK/posthog]', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  });
});

// Catch-all for unrecognized sources — log and 200 to prevent retries
webhookRouter.post('/:source/:workspaceId', (req, res) => {
  console.log(`[WEBHOOK] Unhandled source: ${req.params.source}`);
  res.json({ ok: true, skipped: true });
});
