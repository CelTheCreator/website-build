/** Testimonials, reviews and the "Meet Sam" card. */
import { getSettings, type Settings } from './settings';

export const REVIEW_TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

export function meetCard(s: Settings) {
  return {
    enabled: s.meet_enabled,
    title: s.meet_title,
    tagline: s.meet_tagline,
    bio: s.meet_bio,
    photoUrl: s.meet_photo_url || '/img/baker-placeholder.svg',
    facts: s.meet_facts.slice(0, 4),
  };
}

export async function visibleTestimonials(db: D1Database, limit = 100) {
  const { results } = await db
    .prepare('SELECT id, name, town, quote FROM testimonials WHERE visible = 1 ORDER BY sort_order, id DESC LIMIT ?')
    .bind(limit)
    .all<{ id: number; name: string; town: string; quote: string }>();
  return results;
}

export async function approvedReviews(db: D1Database, limit = 100) {
  const [list, summary] = await Promise.all([
    db
      .prepare("SELECT id, rating, body, display_name AS name, created_at AS createdAt FROM reviews WHERE status = 'approved' ORDER BY approved_at DESC, id DESC LIMIT ?")
      .bind(limit)
      .all<{ id: number; rating: number; body: string; name: string; createdAt: number }>(),
    db.prepare("SELECT COUNT(*) AS count, AVG(rating) AS average FROM reviews WHERE status = 'approved'").first<{ count: number; average: number | null }>(),
  ]);
  return {
    count: summary?.count ?? 0,
    average: summary?.average ? Math.round(summary.average * 10) / 10 : null,
    reviews: list.results,
  };
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The order's private review link token (created the first time it's needed). */
export async function ensureReviewToken(db: D1Database, orderId: number): Promise<string> {
  await db.prepare('UPDATE orders SET review_token = ? WHERE id = ? AND review_token IS NULL').bind(randomToken(), orderId).run();
  const row = await db.prepare('SELECT review_token FROM orders WHERE id = ?').bind(orderId).first<{ review_token: string }>();
  return row!.review_token;
}

export function reviewUrl(origin: string, token: string): string {
  return `${origin}/review?t=${token}`;
}

/** "Pat Baker" + "Rochester" → "Pat B., Rochester" */
export function defaultReviewerName(fullName: string | null, town: string | null): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ?? 'A happy customer';
  const initial = parts.length > 1 ? ` ${parts[parts.length - 1]![0]!.toUpperCase()}.` : '';
  return `${first}${initial}${town ? `, ${town}` : ''}`.slice(0, 60);
}

export { getSettings };
