// Operational workflow output delivery (GET-1944): Email (Resend) & Webhook (POST with SSRF guard).
// Runs best-effort after the workflow's run output is saved so a delivery hiccup never erases the run.
import { sendEmail } from '@useroothq/core';
import { assertPublicUrl, safeFetch } from './ssrf.mjs';

export const MAX_EMAIL_RECIPIENTS = 10;
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** Validate and normalize a list of email recipients. Empty array means "send to workflow owner". */
export function normalizeEmailRecipients(input) {
  if (!Array.isArray(input)) return { error: 'invalid_email_recipients' };
  const emails = [];
  const seen = new Set();
  for (const raw of input) {
    const e = String(raw ?? '').trim().toLowerCase();
    if (!e) continue;
    if (e.length > 200 || !EMAIL_RE.test(e)) return { error: 'invalid_email_recipient', email: String(raw ?? '').slice(0, 100) };
    if (seen.has(e)) continue;
    seen.add(e);
    emails.push(e);
    if (emails.length > MAX_EMAIL_RECIPIENTS) return { error: 'too_many_email_recipients', max: MAX_EMAIL_RECIPIENTS };
  }
  return { emails };
}

/** Validate a user-supplied webhook URL (must be public https://, blocks private/internal IPs). */
export async function validateWebhookUrl(rawUrl, { assertPublicUrlFn = assertPublicUrl } = {}) {
  if (rawUrl == null || String(rawUrl).trim() === '') return { url: null };
  const trimmed = String(rawUrl).trim();
  if (trimmed.length > 1000) return { error: 'invalid_webhook_url', message: 'URL is too long (max 1000 chars).', detail: 'URL is too long (max 1000 chars).' };
  try {
    const parsed = await assertPublicUrlFn(trimmed);
    if (parsed.protocol !== 'https:') {
      return { error: 'invalid_webhook_url', message: 'Webhook URL must use https://', detail: 'Webhook URL must use https://' };
    }
    if (parsed.username || parsed.password) {
      return { error: 'invalid_webhook_url', message: 'Webhook URL must not include credentials.', detail: 'Webhook URL must not include credentials.' };
    }
    return { url: parsed.toString() };
  } catch (err) {
    const detail = String(err?.message ?? 'Webhook URL must be a public https:// URL.');
    return { error: 'invalid_webhook_url', message: detail, detail };
  }
}

/** Escape HTML special characters before rendering untrusted markdown/text into an email body. */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render plain markdown into clean, safe HTML for workflow email delivery. */
export function markdownToEmailHtml({ title, headline, markdown, docUrl = null }) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let inList = false;
  const closeList = () => { if (inList) { blocks.push('</ul>'); inList = false; } };
  const inline = (s) => escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code style="background:#f3f4f6;padding:1px 4px;border-radius:3px;font-size:12px;">$1</code>');

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { closeList(); continue; }
    if (line.startsWith('### ')) {
      closeList();
      blocks.push(`<h3 style="margin:16px 0 6px;font-size:14px;font-weight:600;color:#111827;">${inline(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      closeList();
      blocks.push(`<h2 style="margin:20px 0 8px;font-size:16px;font-weight:600;color:#111827;">${inline(line.slice(3))}</h2>`);
    } else if (line.startsWith('# ')) {
      closeList();
      blocks.push(`<h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#111827;">${inline(line.slice(2))}</h1>`);
    } else if (/^[-*]\s+/.test(line.trim())) {
      if (!inList) { blocks.push('<ul style="margin:6px 0 12px;padding-left:20px;color:#1f2937;">'); inList = true; }
      blocks.push(`<li style="margin:4px 0;">${inline(line.trim().replace(/^[-*]\s+/, ''))}</li>`);
    } else {
      closeList();
      blocks.push(`<p style="margin:8px 0;color:#1f2937;">${inline(line)}</p>`);
    }
  }
  closeList();

  const heading = headline && headline !== title ? `<p style="margin:0 0 16px;font-size:14px;color:#4b5563;">${escapeHtml(headline)}</p>` : '';
  const footer = docUrl && /^https?:\/\//i.test(docUrl)
    ? `<p style="margin:24px 0 0;padding-top:14px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;"><a href="${escapeHtml(docUrl)}" style="color:#111827;">Open in Root</a></p>`
    : '';
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.55;max-width:640px;margin:0 auto;color:#111827;">`
    + `<h1 style="margin:0 0 8px;font-size:19px;font-weight:600;color:#111827;">${escapeHtml(title)}</h1>`
    + heading
    + blocks.join('\n')
    + footer
    + `</div>`;
}

/** Deliver a workflow run's output via Email (Resend) when enabled. */
export async function deliverWorkflowEmail({
  routine, title, headline, markdown, documentId = null, ownerEmail = null,
  appUrl = process.env.APP_URL || 'https://app.useroothq.com',
  sendEmailFn = sendEmail,
}) {
  const cfg = routine?.channels?.email;
  if (!cfg?.on) return { skipped: true };
  const configured = Array.isArray(cfg.to) ? cfg.to.filter((e) => typeof e === 'string' && EMAIL_RE.test(e.trim())) : [];
  const recipients = configured.length ? configured : (ownerEmail && EMAIL_RE.test(ownerEmail) ? [ownerEmail] : []);
  if (!recipients.length) return { ok: false, error: 'no_recipient' };

  const base = String(appUrl || '').replace(/\/$/, '');
  const docUrl = documentId && /^https?:\/\//i.test(base) ? `${base}/documents/${encodeURIComponent(documentId)}` : null;
  const textBody = [
    title,
    headline && headline !== title ? headline : null,
    '',
    markdown,
    docUrl ? `\nOpen in Root: ${docUrl}` : null,
  ].filter((x) => x != null).join('\n');

  const html = markdownToEmailHtml({ title, headline, markdown, docUrl });
  const results = await Promise.all(recipients.map(async (to) => {
    const safeSubject = String(title || routine?.name || 'Root Workflow').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Root Workflow';
    const res = await sendEmailFn({
      to,
      subject: safeSubject,
      text: textBody,
      html,
      tag: 'workflow_email',
    });
    const ok = Boolean(res?.sent);
    const skipped = !ok && res?.reason === 'not_configured';
    return { to, ok, skipped, id: res?.id ?? null, error: ok || skipped ? null : (res?.reason ?? 'send_failed') };
  }));
  const sent = results.filter((r) => r.ok).length;
  const allSkipped = results.length > 0 && results.every((r) => r.skipped);
  if (allSkipped) return { skipped: true, reason: 'not_configured', sent: 0, total: results.length };
  return { ok: sent > 0, sent, total: results.length, results };
}

/** Deliver a workflow run's output via HTTP POST Webhook (with full SSRF + redirect hop guard). */
export async function deliverWorkflowWebhook({
  routine, runId, trigger, title, headline, markdown, documentId = null, callContext = null,
  now = new Date(), fetchFn = safeFetch,
}) {
  const cfg = routine?.channels?.webhook;
  if (!cfg?.on || !cfg?.url) return { skipped: true };
  if (!/^https:\/\//i.test(String(cfg.url))) return { ok: false, error: 'invalid_webhook_url' };
  const payload = {
    event: 'workflow.completed',
    workflow_id: routine.id,
    workflow_name: routine.name,
    run_id: runId ?? null,
    trigger: trigger ?? 'manual',
    visibility: routine.visibility === 'personal' ? 'personal' : 'company',
    title,
    headline: headline ?? null,
    markdown,
    document_id: documentId ?? null,
    call: callContext ? {
      title: callContext.title ?? null,
      scope: callContext.scope ?? null,
      topics: Array.isArray(callContext.topics) ? callContext.topics : [],
      occurred_at: callContext.occurredAt ?? null,
    } : null,
    sent_at: now.toISOString(),
  };
  try {
    const res = await fetchFn(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Root-Workflows/1.0',
        'X-Root-Event': 'workflow.completed',
      },
      body: JSON.stringify(payload),
    }, { timeoutMs: 10_000, maxRedirects: 0 });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}

/** Run all configured outbound destinations for a completed workflow run (best-effort, never throws). */
export async function deliverWorkflowOutputs(args) {
  const [email, webhook] = await Promise.all([
    deliverWorkflowEmail(args).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 200) })),
    deliverWorkflowWebhook(args).catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, 200) })),
  ]);
  const summary = {};
  if (!email.skipped) summary.email = email;
  if (!webhook.skipped) summary.webhook = webhook;
  return summary;
}
