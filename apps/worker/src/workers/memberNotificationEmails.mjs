// Member notification emails: the daily digest and account signals (Settings → Notifications).
//
// The api decides who is due one and reserves it (POST /internal/member-notifications/sweep, see
// the api's lib/memberNotifications.mjs); this worker only writes the email and sends it,
// like workers/apiNotificationEmails.mjs. Dormant unless WORKER_INTERNAL_SECRET is set; sendEmail
// no-ops without RESEND_API_KEY.

import { sendEmail } from '@useroothq/core';
import { apiInternalBase } from '../lib/apiInternal.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function appUrl(path) {
  return `${process.env.APP_URL || 'https://app.useroothq.com'}${path}`;
}

/** "14:30 UTC", for a meeting today. */
function time(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

const more = (shown, total) => (total > shown ? [`and ${total - shown} more`] : []);

/** Sections of [heading, lines[]], written as text and as html. */
function render(intro, sections, cta, path) {
  const link = appUrl(path);
  const text = [intro, ...sections.map(([h, lines]) => `${h}\n${lines.map((l) => `- ${l}`).join('\n')}`), `${cta}: ${link}`, 'Root'].join('\n\n');
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;max-width:560px">` +
    `<p>${esc(intro)}</p>` +
    sections.map(([h, lines]) =>
      `<p style="margin:20px 0 6px;font-weight:600">${esc(h)}</p>` +
      `<ul style="margin:0;padding-left:18px">${lines.map((l) => `<li style="margin:3px 0">${esc(l)}</li>`).join('')}</ul>`).join('') +
    `<p style="margin-top:22px"><a href="${esc(link)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:9px 16px;border-radius:8px;font-weight:600;font-size:13px">${esc(cta)}</a></p>` +
    `<p style="color:#888;font-size:12px;margin-top:24px">Root · Turn these off in Settings → Notifications.</p>` +
    `</div>`;
  return { text, html };
}

/** Subject, plain text and html for one queued email. Pure, so the copy can be pinned. */
export function template(item) {
  if (item.kind === 'daily_digest') {
    const t = item.totals ?? {};
    const parts = [
      t.meetings ? plural(t.meetings, 'meeting') : null,
      t.followUps ? plural(t.followUps, 'follow-up') : null,
      t.flags ? plural(t.flags, 'account', 'accounts') + ' to look at' : null,
    ].filter(Boolean);
    const sections = [];
    if (item.meetings?.length) sections.push(['Meetings today', [
      ...item.meetings.map((m) => [time(m.when), m.account].filter(Boolean).join(' · ') || 'Meeting'), ...more(item.meetings.length, t.meetings)]]);
    if (item.followUps?.length) sections.push(['Follow-ups you owe', [
      ...item.followUps.map((f) => [f.title, f.account, f.due].filter(Boolean).join(' · ')), ...more(item.followUps.length, t.followUps)]]);
    if (item.flags?.length) sections.push(['Accounts to look at', [
      ...item.flags.map((f) => [f.account || 'An account', f.reason].filter(Boolean).join(': ')), ...more(item.flags.length, t.flags)]]);
    const subject = `Today: ${parts.join(', ')}`;
    return { subject, ...render(`Here's what needs you today in ${item.workspaceName || 'your workspace'}.`, sections, 'Root', '/') };
  }
  // account_signals
  const s = item.signals ?? [];
  const accounts = [...new Set(s.map((x) => x.account).filter(Boolean))];
  const subject = s.length === 1
    ? `${s[0].label}${s[0].account ? ` at ${s[0].account}` : ''}`
    : `${plural(item.total ?? s.length, 'new signal')}${accounts.length === 1 ? ` at ${accounts[0]}` : accounts.length ? ` on ${plural(accounts.length, 'account')}` : ''}`;
  const lines = s.map((x) => {
    const what = x.title || x.text;
    const quote = x.quote ? ` "${x.quote}"${x.said_by ? ` (${x.said_by})` : ''}` : '';
    return `${x.label}${x.account ? `, ${x.account}` : ''}${what ? `: ${what}` : ''}${quote}`;
  });
  const path = accounts.length === 1 && s[0].account_id ? `/companies/${s[0].account_id}` : '/companies';
  return { subject, ...render('New signals on your accounts in the last hour.', [['Signals', [...lines, ...more(s.length, item.total ?? s.length)]]], accounts.length === 1 ? 'Open the account' : 'Open accounts', path) };
}

/** Ask the api what is due for `kinds` and send it. Never throws. */
export async function runMemberNotificationEmails(kinds, { fetchImpl = fetch, send = sendEmail } = {}) {
  const secret = process.env.WORKER_INTERNAL_SECRET || process.env.WORKER_SECRET;
  if (!secret) return; // dormant until activated
  const apiUrl = apiInternalBase();
  if (!apiUrl) { console.warn('[MEMBER-NOTIFY] API_URL unset, skipping'); return; }

  let queued = [];
  try {
    const r = await fetchImpl(`${apiUrl}/internal/member-notifications/sweep`, {
      method: 'POST',
      headers: { 'X-Internal-Secret': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kinds }),
    });
    if (!r.ok) { console.error('[MEMBER-NOTIFY] sweep failed:', r.status); return; }
    ({ queued = [] } = await r.json());
  } catch (e) {
    console.error('[MEMBER-NOTIFY] sweep error:', e?.message);
    return;
  }

  for (const item of queued) {
    const t = template(item);
    for (const to of item.to ?? []) {
      try {
        await send({ to, subject: t.subject, text: t.text, html: t.html, tag: 'MEMBER_NOTIFY' });
        console.log(`[MEMBER-NOTIFY] sent ${item.kind} → ${to}`);
      } catch (e) {
        console.error(`[MEMBER-NOTIFY] send failed ${item.kind} ${to}:`, e?.message);
      }
    }
  }
}
