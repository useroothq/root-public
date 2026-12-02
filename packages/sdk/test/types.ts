// Compile-time checks: how a caller uses the SDK must typecheck. Not run, only compiled (npm run typecheck).
import { Root, isAmbiguous, type Account, type RecordRequest } from '../src/index.js';

export async function usage(ns: Root): Promise<void> {
  const quiet = await ns.listAccounts({ last_activity_before: '30d', has_open_deal: true, sort: 'pipeline_value' });
  const first: Account | undefined = quiet.accounts[0];
  const name: string | null | undefined = first?.name;
  void name;

  const account = await ns.getAccount('harborline.example', { intent: 'meeting_prep' });
  if (isAmbiguous(account)) {
    void account.candidates.length;
  } else {
    void account.claims['job_title']?.confidence;
  }

  const ctx = await ns.context({ focus: 'harborline.example', intent: 'call_prep', budget_tokens: 1500 });
  if (!isAmbiguous(ctx)) void ctx.facts?.map((f) => f.content);

  const req: RecordRequest = { focus: 'jo@harborline.example', observations: [{ kind: 'event', property: 'interaction.call', observed_at: '2026-11-20T15:00:00Z' }] };
  const written = await ns.record(req);
  void written.rejected?.map((r) => r.reason);

  const deals = await ns.listDeals({ status: 'open', closing_within_days: 30 });
  void deals.deals.map((d) => d.win_probability);

  // @ts-expect-error: an unknown filter is a compile error, as it is a 400 at the API.
  await ns.listPeople({ colour: 'blue' });
  // @ts-expect-error: intent is a closed set.
  await ns.context({ focus: 'x', intent: 'gossip' });
}

export async function reliability(ns: Root): Promise<void> {
  const out = await ns.sql('select name from accounts', { timeoutMs: 5_000, maxRetries: 0 });
  void out.rows.map((r) => r[0]);
  for await (const d of ns.paginate('listDeals', { status: 'open' })) void d.win_probability;
  // @ts-expect-error: paginate takes list operations only.
  ns.paginate('whoami');
  await ns.record({ focus: 'x', observations: [{ kind: 'event', property: 'interaction.call', external_id: 'a' }] }, { signal: AbortSignal.timeout(1_000) });
}
