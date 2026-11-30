/**
 * Delivery radius and shipping prices.
 *
 * Distance = straight-line miles between ZIP-code centroids (U.S. Census ZCTA
 * internal points, table zip_centroids), measured from the bakery's ZIP.
 * The delivery radius is the last tier's max_miles.
 *
 * ── Swapping in real USPS rates later ─────────────────────────────────────
 * Every price goes through `quoteShipping()`, which calls `rateProvider`.
 * Write a provider with the same signature (e.g. calling the USPS Prices API
 * with the ZIP and package weight) and set it in `chooseRateProvider()`.
 * The radius check, checkout, webhook re-check and tests stay as they are.
 */
import type { ShippingOptionRow } from './store';

export const ORIGIN_ZIP = '62701'; // Springfield, IL
export const ORIGIN_LABEL = 'Springfield, IL';

export interface Tier {
  maxMiles: number;
  priceCents: number;
}

export interface LatLon {
  lat: number;
  lon: number;
  /** true when found only by the first 3 digits (ZIP not in the Census list) */
  approximate: boolean;
}

/** Great-circle distance in miles. */
export function haversineMiles(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 3958.7613;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "62701-1234", " 62701 " → "62701"; anything else → null. */
export function normalizeZip(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(raw);
  return m ? m[1]! : null;
}

export async function lookupZip(db: D1Database, zip: string): Promise<LatLon | null> {
  const exact = await db.prepare('SELECT lat, lon FROM zip_centroids WHERE zip = ?').bind(zip).first<{ lat: number; lon: number }>();
  if (exact) return { ...exact, approximate: false };
  const near = await db.prepare('SELECT lat, lon FROM zip3_centroids WHERE prefix = ?').bind(zip.slice(0, 3)).first<{ lat: number; lon: number }>();
  return near ? { ...near, approximate: true } : null;
}

let originCache: LatLon | null = null;
async function origin(db: D1Database): Promise<LatLon> {
  if (!originCache) {
    // Fallback is the Census point for 62701, in case the table is ever empty.
    originCache = (await lookupZip(db, ORIGIN_ZIP)) ?? { lat: 39.800544, lon: -89.648894, approximate: false };
  }
  return originCache;
}

export async function getTiers(db: D1Database): Promise<Tier[]> {
  const { results } = await db
    .prepare('SELECT max_miles, price_cents FROM shipping_tiers ORDER BY max_miles')
    .all<{ max_miles: number; price_cents: number }>();
  return results.map((r) => ({ maxMiles: r.max_miles, priceCents: r.price_cents }));
}

/** Delivery radius in miles (0 = no tiers = no shipping). */
export function radiusOf(tiers: Tier[]): number {
  return tiers.length ? tiers[tiers.length - 1]!.maxMiles : 0;
}

export function tierPrice(tiers: Tier[], miles: number): number | null {
  for (const t of tiers) if (miles <= t.maxMiles) return t.priceCents;
  return null;
}

// ---------------------------------------------------------------------------
// Rate providers
// ---------------------------------------------------------------------------

export interface RateInput {
  zip: string;
  miles: number;
  option: Pick<ShippingOptionRow, 'id' | 'label' | 'price_cents' | 'pricing'>;
  tiers: Tier[];
  items?: { productId: number; qty: number }[];
}

/** Returns a price in cents, or null if this option can't deliver there. */
export type RateProvider = (input: RateInput) => Promise<number | null>;

/** Default: flat options cost their set price; "distance" options use the tiers. */
export const distanceTierProvider: RateProvider = async ({ miles, option, tiers }) =>
  option.pricing === 'distance' ? tierPrice(tiers, miles) : option.price_cents;

export function chooseRateProvider(): RateProvider {
  // Future: return uspsRateProvider when a USPS API key is configured.
  return distanceTierProvider;
}

// ---------------------------------------------------------------------------
// The one function everything uses
// ---------------------------------------------------------------------------

export type ShippingQuote =
  | { ok: true; zip: string; miles: number; priceCents: number; radiusMiles: number; approximate: boolean }
  | { ok: false; reason: 'bad_zip' | 'unknown_zip' | 'out_of_range' | 'no_tiers'; zip: string | null; miles: number | null; radiusMiles: number; message: string };

export async function quoteShipping(
  db: D1Database,
  input: { zip: unknown; option: RateInput['option']; items?: RateInput['items'] },
  provider: RateProvider = chooseRateProvider(),
): Promise<ShippingQuote> {
  const tiers = await getTiers(db);
  const radiusMiles = radiusOf(tiers);
  const zip = normalizeZip(input.zip);
  if (!zip) return { ok: false, reason: 'bad_zip', zip: null, miles: null, radiusMiles, message: 'Please enter a 5-digit ZIP code.' };
  if (!radiusMiles) {
    return { ok: false, reason: 'no_tiers', zip, miles: null, radiusMiles, message: "Shipping isn't available right now. Local pickup may be an option!" };
  }
  const where = await lookupZip(db, zip);
  if (!where) {
    return {
      ok: false, reason: 'unknown_zip', zip, miles: null, radiusMiles,
      message: "We couldn't find that ZIP code. Please double-check it, or email us and we'll sort it out.",
    };
  }
  const miles = Math.round(haversineMiles(await origin(db), where) * 10) / 10;
  const outOfRange = {
    ok: false as const, reason: 'out_of_range' as const, zip, miles, radiusMiles,
    message: `Sorry, we only deliver within ${radiusMiles} miles of ${ORIGIN_LABEL}, and ${zip} is about ${Math.round(miles)} miles away. Local pickup is available!`,
  };
  if (miles > radiusMiles) return outOfRange;
  const price = await provider({ zip, miles, option: input.option, tiers, items: input.items });
  if (price === null) return outOfRange;
  return { ok: true, zip, miles, priceCents: price, radiusMiles, approximate: where.approximate };
}
