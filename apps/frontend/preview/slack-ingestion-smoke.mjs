// Synthetic browser check against VITE_PREVIEW=1 and the preview API.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let sources = [], privateMissingScopes = ['groups:history'], enableCalls = 0, failEnable = false;
  await page.route(/\/api\/workflow-providers\/connections/, r => r.fulfill({ json: { connections: [{
    id: 'slack-test', name: 'Slack', is_verified: true, can_manage: true, is_mine: true, scope: 'company',
    provider: { name: 'slack', display_name: 'Slack', category: 'communication', auth_type: 'oauth2' },
  }] } }));
  await page.route(/\/api\/slack\/channels\/ingestion/, async route => {
    const req = route.request(), url = new URL(req.url());
    assert.equal(url.pathname.endsWith('/preview'), false, 'channel selection must not require preview');
    if (url.pathname.endsWith('/setup')) {
      assert.equal(url.searchParams.has('search'), false);
      assert.equal(url.searchParams.has('channelId'), false, 'setup must not enumerate people');
      return route.fulfill({ json: { privateMissingScopes, channels: [
        { id: 'C1', name: 'customer-pilot', joined: true }, { id: 'C2', name: 'general', joined: false },
        { id: 'G1', name: 'private-partner', joined: true, private: true, missingScopes: privateMissingScopes },
      ] } });
    }
    if (req.method() === 'PUT') {
      if (failEnable) return route.fulfill({ status: 400, json: { error: 'slack_reconnect_required' } });
      const body = req.postDataJSON(); enableCalls++;
      assert.equal(body.identityMode, 'auto'); assert.equal(body.shareWithWorkspace, true);
      assert.equal(body.externalAuthors, undefined);
      sources = [...sources.filter(s => s.slack_channel_id !== body.channelId),
        { id: `source-${body.channelId}`, slack_channel_id: body.channelId, enabled: true, identity_mode: 'auto' }];
    }
    if (req.method() === 'DELETE') sources = sources.map(s => ({ ...s, enabled: url.pathname.endsWith(s.id) ? false : s.enabled }));
    return route.fulfill({ json: { sources } });
  });
  await page.goto(`${process.env.PREVIEW_URL || 'http://127.0.0.1:8097'}/company-sources`);
  await page.getByRole('button', { name: 'Channels to read' }).click();
  await expect(page.getByText(/Selected channels and their findings are shared/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search People' })).toHaveCount(0);
  await expect(page.getByText('Map external customers to People')).toHaveCount(0);
  const publicChannel = page.getByRole('checkbox', { name: 'Read #customer-pilot', exact: true });
  const privateChannel = page.getByRole('checkbox', { name: 'Read #private-partner', exact: true });
  await expect(page.getByRole('checkbox', { name: 'Read #general', exact: true })).toBeDisabled();
  await expect(privateChannel).toBeDisabled();
  await publicChannel.click();
  await expect(publicChannel).toBeChecked();
  assert.equal(enableCalls, 1);
  await expect(page.getByText('1 channel enabled for reading')).toBeVisible();
  await publicChannel.click();
  await expect(page.getByText('No channels enabled for reading')).toBeVisible();
  privateMissingScopes = [];
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(privateChannel).toBeEnabled();
  failEnable = true;
  await privateChannel.click();
  await expect(page.getByRole('alert')).toContainText('Reconnect Slack');
  await expect(privateChannel).not.toBeChecked();
  failEnable = false;
  await privateChannel.click();
  await expect(privateChannel).toBeChecked();
  assert.equal(enableCalls, 2);
  console.log('PASS channel-only Slack setup: automatic identity, sharing notice, public/private grants, disable, retry; no mapping or preview');
} finally { await browser.close(); }
