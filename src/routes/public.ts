import { Hono } from 'hono';
import type { Env } from '../env';
import { getSettings } from '../lib/settings';
import { meetCard } from '../lib/content';
import { getTiers, radiusOf } from '../lib/shipping-rates';
import { US_STATES } from '../lib/states';
import { getStoreStatus, listShippingOptions } from '../lib/store';

export const publicRoutes = new Hono<{ Bindings: Env }>();

/** Everything the home page and cart need: status, products, shipping options. */
publicRoutes.get('/api/store', async (c) => {
  const { settings: s, products, status } = await getStoreStatus(c.env.DB);
  const [shipping, tiers] = await Promise.all([listShippingOptions(c.env.DB), getTiers(c.env.DB)]);
  return c.json({
    store: {
      name: s.store_name,
      tagline: s.tagline,
      contactEmail: s.contact_email,
      contactPhone: s.contact_phone,
    },
    status,
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      priceCents: p.price_cents,
      photoUrl: p.photo_url || '/img/placeholder.svg',
      remaining: p.remaining_qty,
      lowStock: p.remaining_qty > 0 && p.remaining_qty <= s.low_stock_threshold,
      soldOut: p.remaining_qty <= 0,
    })),
    shipping: shipping.map((o) => ({
      id: o.id,
      label: o.label,
      description: o.description,
      priceCents: o.price_cents,
      kind: o.kind,
      pricing: o.pricing,
      // For distance pricing: the cheapest tier, for "from $8".
      fromCents: o.pricing === 'distance' && tiers.length ? Math.min(...tiers.map((t) => t.priceCents)) : o.price_cents,
    })),
    radiusMiles: radiusOf(tiers),
    // Empty list = we ship to every state (no state question in the cart).
    allowedStates: s.allowed_states.map((code) => ({ code, name: US_STATES[code] ?? code })),
    taxEnabled: s.stripe_tax_enabled,
  });
});

/** Text for the About / FAQ / Policies page. */
publicRoutes.get('/api/content', async (c) => {
  const s = await getSettings(c.env.DB);
  return c.json({
    store: { name: s.store_name, contactEmail: s.contact_email, contactPhone: s.contact_phone },
    about: s.about_text,
    faq: s.faq_text,
    shippingPolicy: s.shipping_policy_text,
    refundPolicy: s.refund_policy_text,
    meet: meetCard(s),
  });
});

/** Product photos uploaded from the admin, stored in R2. */
publicRoutes.get('/photos/:key', async (c) => {
  const key = c.req.param('key');
  if (!/^[a-zA-Z0-9_-]+\.(webp|jpg|jpeg|png)$/.test(key)) return c.notFound();
  const obj = await c.env.IMAGES.get(key);
  if (!obj) return c.notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // Photo keys are unique per upload, so they can be cached forever.
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(obj.body, { headers });
});
