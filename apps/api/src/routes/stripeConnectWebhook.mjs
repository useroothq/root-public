// Stripe CONNECT webhook — connected-account payment events land here with
// `event.account` set. Map that to the workspace (stripe_connections), match the
// payer by email, and log payment_received → which converts the whole account to
// client (advancePipelineStage cascade) and flips intent. Mounted with express.raw
// so the signature verifies against the original bytes.
//
// NOT the same as /stripe/webhook (that one is Root's OWN billing). Activates once
// STRIPE_CONNECT_WEBHOOK_SECRET is set; until then it parses unsigned (dev/test).
import Stripe from 'stripe';
import { getSupabaseClient, logActivity } from '@useroothq/core';

const HANDLED = new Set(['payment_intent.succeeded', 'invoice.paid', 'charge.succeeded', 'customer.subscription.deleted']);
const emailOf = (o) => o?.receipt_email || o?.customer_email || o?.customer_details?.email || o?.billing_details?.email || null;
const amountOf = (o) => {
  const a = o?.amount_received ?? o?.amount_paid ?? o?.amount ?? null;
  return a != null ? { amount: a / 100, currency: (o?.currency || '').toUpperCase() } : null;
};

export async function stripeConnectWebhookHandler(req, res) {
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  let event;
  try {
    if (secret) {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_placeholder');
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
    } else {
      event = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body));
    }
  } catch (err) {
    console.error('[stripe-connect-webhook] verify/parse failed:', err.message);
    return res.status(400).json({ error: 'invalid_signature_or_body' });
  }

  try {
    const account = event.account; // the connected account, present on Connect events
    if (!account) return res.json({ ok: true, skipped: 'not_a_connect_event' });
    if (!HANDLED.has(event.type)) return res.json({ ok: true, skipped: event.type });

    const supabase = getSupabaseClient();
    const { data: conn } = await supabase.from('stripe_connections')
      .select('workspace_id').eq('stripe_account_id', account).maybeSingle();
    if (!conn) return res.json({ ok: true, skipped: 'account_not_connected' });
    const workspaceId = conn.workspace_id;

    const obj = event.data?.object || {};
    const isChurn = event.type === 'customer.subscription.deleted';

    // Resolve the payer/subscriber email. Payment objects carry it inline; a deleted
    // subscription does not, so fetch the customer (best-effort) to get it.
    let email = emailOf(obj);
    if (!email && isChurn && obj.customer) {
      try {
        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_placeholder');
        const cust = await stripe.customers.retrieve(obj.customer, { stripeAccount: account });
        email = cust?.email || null;
      } catch { /* best-effort; without an email we can't attribute it */ }
    }
    if (!email) return res.json({ ok: true, skipped: 'no_email' });

    // Match the payer to an account by email (entity_identifiers is the v2 lookup).
    const { data: ident } = await supabase.from('entity_identifiers')
      .select('entity_id').eq('workspace_id', workspaceId).eq('kind', 'email')
      .eq('value', email.toLowerCase().trim()).eq('status', 'active').maybeSingle();
    if (!ident) return res.json({ ok: true, skipped: 'contact_not_found' });

    const { data: contact } = await supabase.from('contacts').select('company_id').eq('id', ident.entity_id).maybeSingle();

    if (isChurn) {
      // A cancelled subscription is a definitive churn — feeds lifecycle=churned, which
      // can now out-compete an older payment on the same account.
      await logActivity(supabase, {
        workspaceId, contactId: ident.entity_id, companyId: contact?.company_id || null,
        type: 'subscription_canceled', source: 'stripe',
        externalId: `stripe_connect_churn_${obj.id || email}`,
        occurredAt: new Date().toISOString(),
        description: 'Subscription cancelled',
      });
      return res.json({ ok: true, churned: ident.entity_id });
    }

    const amt = amountOf(obj);
    // Event-validity: a recurring subscription invoice is ongoing ground truth (1.0); a
    // one-off charge/payment is weaker (0.75) so a later churn/CRM signal can win.
    const recurring = event.type === 'invoice.paid' && !!obj.subscription;
    const lifecycleValidity = recurring ? 1.0 : 0.75;
    // logActivity → advancePipelineStage('payment_received') → client + company cascade + intent flip.
    await logActivity(supabase, {
      workspaceId, contactId: ident.entity_id, companyId: contact?.company_id || null,
      type: 'payment_received', source: 'stripe',
      externalId: `stripe_connect_${obj.id || email + '_' + Date.now()}`,
      occurredAt: new Date().toISOString(),
      description: amt ? `Payment received: ${amt.currency} ${amt.amount.toLocaleString()}` : 'Payment received',
      lifecycleValidity,
    });
    return res.json({ ok: true, converted: ident.entity_id });
  } catch (err) {
    console.error('[stripe-connect-webhook] processing failed:', err.message);
    return res.status(200).json({ ok: true, error: 'logged' }); // 200 so Stripe doesn't retry-storm
  }
}
