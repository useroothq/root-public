import { decrypt } from './crypto.mjs';

// Best-effort revocation of a connection's OAuth tokens AT THE PROVIDER, so a
// disconnect or account erasure actually severs access instead of just deleting
// our row (GDPR Art. 17 completeness). Never throws — a provider that refuses
// must not block the delete on our side.
export async function revokeConnectionTokens(conn) {
  const name = (conn?.workflow_providers?.name || conn?.provider?.name || '').toLowerCase();
  const creds = conn?.encrypted_credentials || {};
  try {
    if (name.startsWith('google') || name === 'gmail_oauth' || name === 'gmail') {
      // Revoking the refresh token invalidates the whole grant at Google.
      const token = decrypt(creds.refresh_token || '') || decrypt(creds.access_token || '');
      if (token) {
        await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
      }
    } else if (name.startsWith('slack')) {
      // A personal connection holds only that person's user token (GET-985): revoking it signs
      // them out of us and nothing else. The workspace install's bot token uninstalls the bot.
      const token = name === 'slack_personal'
        ? decrypt(creds.user_token || '')
        : decrypt(creds.bot_token || creds.access_token || creds.token || '');
      if (token) {
        await fetch('https://slack.com/api/auth.revoke', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
        });
      }
    } else if (name === 'whatsapp' && creds.unipile_account_id && process.env.UNIPILE_DSN && process.env.UNIPILE_API_KEY) {
      // A member's WhatsApp is a linked device in Unipile (GET-1354): stop its webhook, then delete
      // the account, which unlinks the device from their phone and ends what we pay for it.
      const base = `https://${process.env.UNIPILE_DSN}/api/v1`;
      const headers = { 'X-API-KEY': process.env.UNIPILE_API_KEY, accept: 'application/json' };
      if (creds.webhook_id) {
        await fetch(`${base}/webhooks/${encodeURIComponent(creds.webhook_id)}`, { method: 'DELETE', headers }).catch(() => {});
      }
      await fetch(`${base}/accounts/${encodeURIComponent(creds.unipile_account_id)}`, { method: 'DELETE', headers });
    }
    // Other providers are API-key based (no OAuth grant to revoke) — deleting the
    // row + tearing down the webhook (disconnectProvider) is the full severance.
  } catch (err) {
    console.warn('[REVOKE]', name, err?.message);
  }
}
