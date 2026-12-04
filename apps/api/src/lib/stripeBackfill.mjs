// The one-time Stripe payment backfill, run by the connect-flow API route
// (routes/api/stripeConnect.mjs → POST /backfill).
//
// It lists a workspace's past successful Stripe charges and, for every payer who is
// ALREADY a contact, logs a `payment_received` activity. Because `payment_received` is a
// CLIENT_TYPE in logActivity → advancePipelineStage, this fires the exact same cascade
// the live webhook does: the account (and, on service workspaces, everyone at their
// company) flips to Client, with the payment attributed on the timeline at its real date.
//
// Idempotent: external_id is `stripe_payment_<charge_id>` — the SAME shape the live
// inbound handler writes — and activities dedupe on (workspace, source, external_id).
// Match-only: it never creates a contact (mirrors the live createIfMissing:false path).
//
// The caller supplies a configured `stripe` client. NOTHING about the credential is
// persisted here — the route builds a client from a restricted key and discards it.

import { logActivity } from '@useroothq/core';

// Same extractors the live handlers use.
const emailOf = (o) => o?.receipt_email || o?.customer_email || o?.customer_details?.email || o?.billing_details?.email || null;
const amountOf = (o) => {
  const a = o?.amount_captured ?? o?.amount ?? null;
  return a != null ? { amount: a / 100, currency: (o?.currency || '').toUpperCase() } : null;
};

/**
 * @param {object}   p
 * @param {import('@supabase/supabase-js').SupabaseClient} p.supabase
 * @param {import('stripe').Stripe} p.stripe   a Stripe client configured with a read key
 * @param {string}   p.workspaceId
 * @param {boolean} [p.apply=false]   false = dry run (counts + preview, writes nothing)
 * @param {string|null} [p.since=null]  ISO/date string; only charges on/after
 * @param {number}  [p.limit=Infinity] stop after scanning this many charges
 * @returns {Promise<{ stats: object, matchedPayers: number, preview: Array }>}
 */
export async function runStripeBackfill({ supabase, stripe, workspaceId, apply = false, since = null, limit = Infinity }) {
  if (!supabase || !stripe || !workspaceId) throw new Error('runStripeBackfill: supabase, stripe, workspaceId required');

  // A charge often lacks an inline email (invoice-driven ones especially) — fall back to
  // the Customer object, cached so each customer is fetched at most once.
  const custEmailCache = new Map();
  async function emailForCharge(ch) {
    const inline = emailOf(ch);
    if (inline) return inline;
    const cust = ch.customer;
    if (!cust) return null;
    if (custEmailCache.has(cust)) return custEmailCache.get(cust);
    let email = null;
    try { const c = await stripe.customers.retrieve(cust); email = c && !c.deleted ? (c.email || null) : null; } catch { email = null; }
    custEmailCache.set(cust, email);
    return email;
  }

  // Resolve an existing contact by email — NEVER create. entity_identifiers is the v2
  // lookup (same as the Connect webhook); fall back to contacts.email for rows predating
  // identifiers. limit(1), not maybeSingle, so a duplicate email can't throw.
  async function resolveEntity(email) {
    const e = email.toLowerCase().trim();
    const { data: ident } = await supabase.from('entity_identifiers')
      .select('entity_id').eq('workspace_id', workspaceId).eq('kind', 'email').eq('value', e).eq('status', 'active').limit(1);
    let entityId = ident?.[0]?.entity_id || null;
    if (!entityId) {
      const { data: c } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId).ilike('email', e).limit(1);
      entityId = c?.[0]?.id || null;
    }
    if (!entityId) return null;
    const { data: contact } = await supabase.from('contacts').select('company_id').eq('id', entityId).limit(1);
    return { entityId, companyId: contact?.[0]?.company_id || null };
  }

  const sinceTs = since ? Math.floor(new Date(since).getTime() / 1000) : null;
  const stats = { scanned: 0, succeeded: 0, refunded: 0, noEmail: 0, unmatched: 0, logged: 0, deduped: 0, dealValuesSet: 0, mixedCurrency: false, reachedLimit: false };
  const matched = new Set();
  const preview = [];
  // Deal value = the SUM of a payer's successful Stripe charges (in major units, e.g.
  // dollars — the same unit contacts.deal_value / the CRM import use). Accumulated per
  // resolved contact across the whole scan, then written once. A company's total is the
  // rollup of its people, so five $250 invoices → $1,250 whether they're from one payer
  // or several at the same company. Set (not incremented) from full history → idempotent.
  const byEntity = new Map(); // entityId -> { email, total, currency, lastPaidSec, companyId }

  const listParams = { limit: 100 };
  if (sinceTs && Number.isFinite(sinceTs)) listParams.created = { gte: sinceTs };

  for await (const ch of stripe.charges.list(listParams)) {
    if (stats.scanned >= limit) { stats.reachedLimit = true; break; }
    stats.scanned++;
    if (ch.status !== 'succeeded' || !ch.paid) continue;
    if (ch.refunded) { stats.refunded++; continue; } // fully refunded → not a client
    stats.succeeded++;

    const email = await emailForCharge(ch);
    if (!email) { stats.noEmail++; continue; }
    const hit = await resolveEntity(email);
    if (!hit) { stats.unmatched++; continue; }
    matched.add(hit.entityId);

    const amt = amountOf(ch);
    const occurredAt = new Date((ch.created || 0) * 1000).toISOString();

    // Accumulate deal value for this payer, regardless of dry-run vs apply (we want the
    // preview to show the totals it would set) and regardless of activity dedup (the sum
    // is recomputed from ALL charges every run).
    if (amt && amt.amount != null) {
      const cur = byEntity.get(hit.entityId) || { email, total: 0, currency: amt.currency || null, lastPaidSec: 0, companyId: hit.companyId };
      if (cur.currency && amt.currency && cur.currency !== amt.currency) { cur.mixedCurrency = true; stats.mixedCurrency = true; }
      cur.total += amt.amount;
      cur.currency = cur.currency || amt.currency;
      if ((ch.created || 0) > cur.lastPaidSec) cur.lastPaidSec = ch.created || 0;
      byEntity.set(hit.entityId, cur);
    }

    if (!apply) {
      if (preview.length < 100) preview.push({ email, amount: amt?.amount ?? null, currency: amt?.currency ?? null, date: occurredAt.slice(0, 10) });
      continue;
    }

    const res = await logActivity(supabase, {
      workspaceId,
      contactId: hit.entityId,
      companyId: hit.companyId,
      type: 'payment_received',
      source: 'stripe',
      externalId: `stripe_payment_${ch.id}`,
      occurredAt,
      description: amt ? `Payment received: ${amt.currency} ${amt.amount.toLocaleString()}` : 'Payment received',
      rawData: { event_type: 'charge.succeeded', amount: amt?.amount ?? null, currency: amt?.currency ?? null, stripe_id: ch.id, backfill: true },
    });
    if (res) stats.logged++; else stats.deduped++;
  }

  // Write the accumulated deal value (and close date) onto each matched contact. Company
  // rollup falls out of the per-contact values. Apply only — a dry run just reports them.
  if (apply) {
    for (const [entityId, v] of byEntity) {
      const update = { deal_value: Math.round(v.total * 100) / 100 };
      if (v.lastPaidSec) update.deal_closed_at = new Date(v.lastPaidSec * 1000).toISOString();
      const { error } = await supabase.from('contacts').update(update).eq('id', entityId).eq('workspace_id', workspaceId);
      if (!error) stats.dealValuesSet++;
    }
  }

  const dealValues = [...byEntity.entries()].map(([entityId, v]) => ({
    entityId, email: v.email, total: Math.round(v.total * 100) / 100, currency: v.currency, mixedCurrency: !!v.mixedCurrency,
  }));

  return { stats, matchedPayers: matched.size, preview, dealValues };
}
