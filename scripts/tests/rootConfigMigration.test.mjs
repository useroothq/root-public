import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyPlan, migrateEnv, migrationPlan } from '../migrate-root-config.mjs';

test('environment migration preserves secret bytes and self-host URLs, and rejects conflicting aliases', () => {
  assert.equal(migrateEnv('NOUS_API_KEY="keep-northstar-in-secret"\nNRTHSTR_API_URL=https://api.usenrthstr.com\nCUSTOM_URL=https://self.example\n'),
    'ROOT_API_KEY="keep-northstar-in-secret"\nROOT_API_URL=https://api.useroothq.com\nCUSTOM_URL=https://self.example\n');
  assert.throws(() => migrateEnv('NOUS_API_KEY=one\nROOT_API_KEY=two\n'), /Conflicting values for ROOT_API_KEY/);
  assert.equal(migrateEnv('NOUS_API_KEY=same\nROOT_API_KEY=same\n'), 'ROOT_API_KEY=same\n');
});

test('dry planning is read-only; migration retains originals, writes private credentials and is idempotent', () => {
  const home = mkdtempSync(join(tmpdir(), 'root-config-test-'));
  try {
    mkdirSync(join(home, '.nous'));
    const source = join(home, '.nous', 'config.json');
    writeFileSync(source, JSON.stringify({ apiKey: 'secret-value', apiUrl: 'https://api.opennous.cloud', runner: { agent: 'codex' } }));
    const env = join(home, 'deployment.env');
    writeFileSync(env, 'NOUS_API_URL=https://api.usenrthstr.com\n');
    const plan = migrationPlan({ home, envFiles: [env] });
    const target = join(home, '.root', 'config.json');
    assert.equal(existsSync(target), false);
    applyPlan(plan);
    assert.equal(existsSync(source), true);
    assert.equal(JSON.parse(readFileSync(target)).apiKey, 'secret-value');
    assert.equal(JSON.parse(readFileSync(target)).apiUrl, 'https://api.useroothq.com');
    assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.equal(readFileSync(`${env}.before-root`, 'utf8'), 'NOUS_API_URL=https://api.usenrthstr.com\n');
    assert.deepEqual(migrationPlan({ home, envFiles: [env] }), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
