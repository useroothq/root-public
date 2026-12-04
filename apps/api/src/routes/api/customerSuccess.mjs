// The Customer Success surface: who is paying, who can be sold more, and who we are losing.
//
// Read-only except for one write: a human saying no to a suggestion. It never writes a claim, an
// observation or a deal fact, so it cannot make Root the system of record for a customer.
//
// A customer is whoever the CRM says is a customer. Until 2026-09-21 this route derived that
// itself — "an account with a won deal" — and got 803 where the portal's own `account_status`
// says 450 Clients and 411 Cancelled. The derivation is gone; the field is read. See
// packages/core/src/integrations/crm/accountHealth.ts for the full argument and the measurements.
//
// What Root adds on top of those fields is the half the CRM does not have: what was said on the
// call, what we promised and never delivered, and when anyone last spoke to them.

import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { CS_DECISION_CATEGORY } from '../../lib/csAccounts.mjs';
import { buildCustomerSuccess } from '../../lib/csReport.mjs';
import { resolveViewerOwner, resolveScopedOwner, readScope } from '../../lib/ownerScope.mjs';

export const customerSuccessApiRouter = Router();

const DAY = 86_400_000;

// GET /api/customer-success/accounts?workspaceId=&scope=mine|team
//
// One list of customers, each carrying its risk reasons and its expansion reasons. The three
// buttons on the page are filters over this one payload rather than three round trips — the rows
// are the same rows and a customer is routinely in two of the buckets at once (an account can be
// worth saving and worth selling to, and splitting them server-side hides that).
//
// `scope` (optional): team = every customer; mine = the viewer's book by CS OWNER, never the AE,
// even for an admin. Absent = the rule this route always had.
customerSuccessApiRouter.get('/accounts', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();
    const scope = readScope(req.query.scope);
    if (!scope) {
      const viewer = await resolveViewerOwner(supabase, workspaceId, req).catch(() => null);
      // The same assembly the agent's `customer_success_data` tool reads (GET-416): one builder,
      // so the page and the report never disagree on who is at risk.
      return res.json(await buildCustomerSuccess(supabase, workspaceId, { viewer }));
    }
    // The sign-in email rides along for `mine`: the CS owner on a customer is matched by email,
    // and a CS rep who is nobody's AE is placed by no other join.
    const { owner, unmapped } = await resolveScopedOwner(supabase, workspaceId, req, scope, { withLoginEmail: true })
      .catch(() => ({ owner: null, unmapped: scope === 'mine' }));
    if (scope === 'team') return res.json({ ...(await buildCustomerSuccess(supabase, workspaceId, { viewer: null })), scope, scope_unmapped: false });
    const payload = await buildCustomerSuccess(supabase, workspaceId, { viewer: owner ?? { names: [], emails: [] }, strict: true });
    // "We couldn't match you to a HubSpot owner": no hand mapping, no AE email match, and the
    // sign-in email is the CS owner on none of the customers either.
    const nothing = !payload.accounts.length && !payload.churned.length;
    return res.json({ ...payload, scope, scope_unmapped: unmapped && nothing });
  } catch (e) {
    console.error('[cs/accounts]', e?.message || e);
    return res.status(500).json({ error: 'cs_accounts_failed' });
  }
});



// POST /api/customer-success/dismiss — a human saying no. The only write on this surface.
//
// `never` hides one product for one account. `never_product` hides it for the whole workspace,
// which is how a catalogue entry that is not really a product (a setup fee, a discount line)
// gets killed on sight instead of topping every list. `not_now` is a snooze the reader honours.
customerSuccessApiRouter.post('/dismiss', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, companyId, productKey, verdict } = req.body ?? {};
    if (!workspaceId || !companyId || !productKey) return res.status(400).json({ error: 'workspaceId, companyId and productKey required' });
    // The caller says WHAT they meant; this route maps it onto the verdict vocabulary the
    // shared table already uses (pending / accepted / edited / rejected). Inventing a new
    // verdict would read as noise to the weekly decisionQuality job, which buckets on it.
    const SCOPES = { accept: 'accepted', snooze: 'rejected', account: 'rejected', product: 'rejected' };
    if (!SCOPES[verdict]) return res.status(400).json({ error: 'bad_verdict' });

    const supabase = getSupabaseClient();
    // Same columns the CRM agent's decisions use, so one table stays one shape.
    const { error } = await supabase.from('ri_decisions').insert({
      workspace_id: workspaceId,
      decision_id: randomUUID(),
      entity_id: companyId,
      surface: 'app',
      agent: 'cs',
      category: CS_DECISION_CATEGORY,
      action_type: 'expansion_suggestion',
      proposal: 'Suggest ' + productKey + ' to this account?',
      verdict: SCOPES[verdict],
      verdict_at: new Date().toISOString(),
      // The product rides in the payload so a dismissal is scoped to ONE product. Without it,
      // saying no to a setup fee would silence every other suggestion for that account too.
      payload: { product_key: productKey, scope: verdict },
    });
    if (error) {
      console.error('[cs/dismiss]', error.message);
      return res.status(503).json({ error: 'decisions_unavailable' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[cs/dismiss]', e?.message || e);
    return res.status(500).json({ error: 'cs_dismiss_failed' });
  }
});
