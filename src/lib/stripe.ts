import Stripe from 'stripe';
import type { Env } from '../env';

type Factory = (env: Env) => Stripe;
let override: Factory | null = null;

/** Stripe API client. Tests swap in a fake with setStripeFactoryForTests(). */
export function getStripe(env: Env): Stripe {
  if (override) return override(env);
  if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set');
  return new Stripe(env.STRIPE_SECRET_KEY, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
  });
}

export function setStripeFactoryForTests(f: Factory | null) {
  override = f;
}

export function isTestMode(env: Env): boolean {
  return !env.STRIPE_SECRET_KEY?.startsWith('sk_live_');
}

/**
 * Checks the Stripe-Signature header against the raw request body.
 * Throws if the signature is missing, wrong, or older than 5 minutes.
 */
export async function verifyWebhook(env: Env, rawBody: string, signature: string | undefined): Promise<Stripe.Event> {
  if (!signature) throw new Error('Missing Stripe-Signature header');
  if (!env.STRIPE_WEBHOOK_SECRET) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
  const verifier = new Stripe(env.STRIPE_SECRET_KEY || 'sk_test_unused', { httpClient: Stripe.createFetchHttpClient() });
  return verifier.webhooks.constructEventAsync(
    rawBody,
    signature,
    env.STRIPE_WEBHOOK_SECRET,
    300,
    Stripe.createSubtleCryptoProvider(),
  );
}
