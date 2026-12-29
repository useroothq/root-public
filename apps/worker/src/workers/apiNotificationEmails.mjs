// API-plan notification emails (GET-635): webhook failures, conversations running low (GET-1799)
// and credits low.
//
// The api decides who is due one and reserves it (POST /internal/api-notifications/sweep, see
// apps/api/src/lib/apiNotifications.mjs); this worker only writes the email and sends it, like
// opsLimitEmails.mjs. Dormant unless WORKER_INTERNAL_SECRET is set; sendEmail no-ops without
// RESEND_API_KEY.

import { sendEmail } from '@useroothq/core';
import { apiInternalBase } from '../lib/apiInternal.mjs';

const n = (x) => Number(x || 0).toLocaleString('en-US');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** "December 1": the day the month's conversations start again, or null. */
function resetDay(at) {
  const t = Date.parse(at ?? '');
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }) : null;
}

function appUrl(path) {
  return `${process.env.APP_URL || 'https://app.useroothq.com'}${path}`;
}

/** Subject, plain text and html for one queued alert. Pure, so the copy can be pinned. */
export function template(item) {
  let subject, intro, cta, path;
  if (item.kind === 'webhook_failures') {
    const name = item.subscriptionName || item.url || 'your webhook';
    const last = item.lastStatus ? `The last attempt got a ${item.lastStatus}.` : item.lastError ? `The last attempt failed: ${item.lastError}.` : '';
    subject = `Your webhook "${name}" keeps returning errors`;
    intro = item.deadLettered && item.failures < 3
      ? `Root stopped retrying an event for "${name}" (${item.url}) after it was rejected. ${last}`
      : `The last ${item.failures} deliveries to "${name}" (${item.url}) failed. ${last}`;
    intro = `${intro.trim()} You can resend any delivery from the Webhooks page.`;
    cta = 'View deliveries';
    path = '/webhooks';
  } else if (item.kind === 'conversations_low') {
    // Conversations, never dollars (GET-1799). 80%: a heads-up. 100%: reading has paused.
    const reset = resetDay(item.resetsAt);
    if (item.threshold === 100) {
      subject = reset ? `Reading is paused until ${reset}` : 'Reading is paused for this month';
      intro = `You've read all ${n(item.included)} conversations in your plan this month, so Root has paused reading new ones${reset ? ` until ${reset}` : ''}. ` +
        'Everything already read keeps working: the app, MCP and your agents. Move up a plan to start reading again today.';
    } else {
      subject = `You've read ${n(item.used)} of your ${n(item.included)} conversations this month`;
      intro = `You've read ${n(item.used)} of your ${n(item.included)} conversations this month. ` +
        `When you reach ${n(item.included)}, Root pauses reading new ones${reset ? ` until ${reset}` : ' until next month'}. ` +
        'The app, MCP and your agents keep working either way. Move up a plan if you need more.';
    }
    cta = 'See plans';
    path = '/settings?section=billing&change=1';
  } else { // credits_low
    // The usage meter, in dollars (GET-1446).
    subject = `You've used ${item.percentUsed}% of this month's usage`;
    intro = `You've used $${n(item.used)} of the $${n(item.included)} of usage on your plan this month (${item.percentUsed}%). Nothing changes yet.`;
    cta = 'View usage';
    path = '/usage';
  }

  const link = appUrl(path);
  const text = `${intro}\n\n${cta}: ${link}\n\nRoot`;
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;max-width:520px">` +
    `<p>${esc(intro)}</p>` +
    `<p><a href="${esc(link)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:9px 16px;border-radius:8px;font-weight:600;font-size:13px">${cta}</a></p>` +
    `<p style="color:#888;font-size:12px;margin-top:24px">Root</p>` +
    `</div>`;
  return { subject, text, html };
}

/** Ask the api what is due for `kinds` and send it. Never throws. */
export async function runApiNotificationEmails(kinds, { fetchImpl = fetch, send = sendEmail } = {}) {
  const secret = process.env.WORKER_INTERNAL_SECRET || process.env.WORKER_SECRET;
  if (!secret) return; // dormant until activated
  const apiUrl = apiInternalBase();
  if (!apiUrl) { console.warn('[API-NOTIFY] API_URL unset, skipping'); return; }

  let queued = [];
  try {
    const r = await fetchImpl(`${apiUrl}/internal/api-notifications/sweep`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kinds }),
    });
    if (!r.ok) { console.error('[API-NOTIFY] sweep failed:', r.status); return; }
    ({ queued = [] } = await r.json());
  } catch (e) {
    console.error('[API-NOTIFY] sweep error:', e?.message);
    return;
  }

  for (const item of queued) {
    const t = template(item);
    for (const to of item.to ?? []) {
      try {
        await send({ to, subject: t.subject, text: t.text, html: t.html, tag: 'API_NOTIFY' });
        console.log(`[API-NOTIFY] sent ${item.kind} → ${to}`);
      } catch (e) {
        console.error(`[API-NOTIFY] send failed ${item.kind} ${to}:`, e?.message);
      }
    }
  }
}
