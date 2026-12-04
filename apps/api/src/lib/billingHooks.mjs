// Billing as public code sees it (GET-754, GET-1722).
//
// Public routes ask two things of billing: is it on, and "this team now has N workspaces,
// bill it". On an open-source build there is no billing: billingEnabled() is false and
// setSubscriptionQuantity() changes nothing. On Cloud, src/hosted/billing.mjs supplies the
// Stripe versions (lib/stripe.mjs), loaded here directly rather than registered at boot so a
// test that imports a route without booting index.mjs sees the same billing as production.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOSTED_BILLING = new URL('../hosted/billing.mjs', import.meta.url);
const impl = existsSync(fileURLToPath(HOSTED_BILLING)) ? await import(HOSTED_BILLING.href) : null;

export function billingEnabled() {
  return impl ? impl.billingEnabled() : false;
}

export async function setSubscriptionQuantity(supabase, subscription, desiredQty) {
  return impl ? impl.setSubscriptionQuantity(supabase, subscription, desiredQty) : desiredQty;
}
