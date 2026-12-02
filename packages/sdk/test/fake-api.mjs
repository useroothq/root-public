// The real Root API (apps/api/src/index.mjs, every middleware and route) over an in-memory
// database (apps/api/tests/fakeRestTables.mjs answers the Supabase REST calls), for the SDK
// end-to-end tests. No network, no database. The world is apps/api/tests/v2World.mjs (invented).
//
//   import { startFakeApi } from './fake-api.mjs'      // in a node test
//   node test/fake-api.mjs                             // prints {"url":…,"keys":…} on one line and serves
//                                                      // until stdin closes (the Python e2e tests)
//
// Self-hosted mode, so no plan gate or trial gate applies (those are covered with a stub server).
import http from 'node:http';
import { fileURLToPath } from 'node:url';

Object.assign(process.env, {
  SUPABASE_URL: 'http://fake-supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
  SELF_HOSTED: 'true',
  NODE_ENV: 'test',
  ENCRYPTION_KEY: 'a'.repeat(64),
  SUPABASE_JWT_SECRET: 'sdk-e2e-secret-sdk-e2e-secret-sdk-e2e',
  OPENAI_API_KEY: 'test',
  ANTHROPIC_API_KEY: 'test',
  SKIP_CATALOGUE_SYNC: '1',
});

const { db } = await import('../../../apps/api/tests/fakeRestTables.mjs');
const world = await import('../../../apps/api/tests/v2World.mjs');
export const { KEYS, ACCOUNTS, NAMES, WS, PERSON, DEAL } = world;

let app = null;

/** Serve the real app on 127.0.0.1, freshly seeded. Returns { url, db, close }. */
export async function startFakeApi() {
  world.seedV2World(db);
  app ??= (await import('../../../apps/api/src/index.mjs')).app;
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, db, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await startFakeApi();
  process.stdout.write(`${JSON.stringify({ url, keys: KEYS, workspace: WS, accounts: ACCOUNTS, names: NAMES, person: PERSON, deal: DEAL })}\n`);
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));
}
