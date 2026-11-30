# Golden Twist Bakery: online shop for a small home bakery

A complete, production-ready web shop and owner app for a one-person home bakery that bakes once a
week (Monday) and ships once a week (Tuesday). Built to run for **$0/month** on Cloudflare's free
tier, with payments on Stripe Checkout, and designed so a non-technical owner can run it from a phone.

**▶ Live demo: https://celthecreator.github.io/website-build/**: click around the shop, check out
(no payment is taken), then open the owner app to see the order. Any password works there.

> **Note:** this is a portfolio copy of a real project. The bakery, people, places and domain
> (`goldentwist.example`, a reserved example domain) are fictional, and the account IDs are placeholders.

| Home page (desktop) | Phone: menu hero | Cart: ZIP-based shipping |
|---|---|---|
| <img src="docs/screenshots/home-desktop.png" alt="Home page with the Meet Sam card" width="420"> | <img src="docs/screenshots/home-mobile.png" alt="Home page on a phone" width="200"> | <img src="docs/screenshots/cart-mobile.png" alt="Cart with a shipping quote for ZIP 61602" width="200"> |

| Owner app: this week | Owner app: orders |
|---|---|
| <img src="docs/screenshots/admin-week-mobile.png" alt="Owner app showing the baking list" width="200"> | <img src="docs/screenshots/admin-orders-mobile.png" alt="Owner app orders list" width="200"> |

## Engineering highlights

- **No overselling, provably.** Checkout reserves stock in one D1 transaction guarded by a
  `CHECK (remaining_qty >= 0)` constraint; a cart is all-or-nothing. Tests race 25 buyers for 5 boxes,
  and inject a rival buyer between the stock check and the commit.
- **Holds that always come back, exactly once:** 30-minute Stripe Checkout holds are released by
  webhook, by "back to cart", if Stripe is down, or by a cron safety net, never twice and never into
  a new week's stock.
- **Idempotent, signature-verified Stripe webhooks**, including late payments after a hold expired and
  automatic refunds when the final address is outside the delivery area.
- **Weekly schedule math across daylight-saving changes:** order cutoff and reopen times in the
  shop's own time zone, tested on both DST transitions.
- **Delivery radius from public-domain Census data:** ~34k ZIP centroids in D1, great-circle distance,
  tiered pricing, and a single provider hook for real carrier rates later.
- **Web Push with zero dependencies:** RFC 8291 message encryption and RFC 8292 VAPID signing on
  WebCrypto, verified byte-for-byte against the RFC's test vector; works from an installed iPhone PWA.
- **Owner app as a PWA:** installable, phone-first, plain-English UI, hashed password with rate
  limiting, `__Host-` cookies and same-origin checks.
- **150 automated tests** running inside the real Workers runtime (Vitest + `@cloudflare/vitest-plugin`).

## About the live demo

The demo runs entirely in your browser on GitHub Pages: the real pages from `public/` plus
[`demo/mock-api.js`](demo/mock-api.js), which answers the same API requests the Cloudflare Worker
does, using sample data saved in your browser (**Reset demo** clears it). ZIP-based shipping uses the
same Census data and tiers. Checkout skips Stripe, and the atomic stock reservation, webhooks and
login security only run in the real Worker (`src/`, covered by the test suite). Built by
`scripts/build-demo.mjs` and published by `.github/workflows/pages.yml`.

## Docs

| Document | For |
|---|---|
| **[SETUP.md](SETUP.md)** | One-time setup, going live, password reset, restoring backups, troubleshooting |
| **[OWNER-GUIDE.md](OWNER-GUIDE.md)** | The owner's one-page guide to running the shop (no technical words) |
| **[HANDOFF.md](HANDOFF.md)** | In-person handoff checklist + "Where everything is" |

## What it does

**Customers:** a "Meet Sam" introduction at the top of the home page, a phone-friendly menu
with live stock ("Only 4 left!"), a cart that prices shipping from the ZIP code, secure payment on
Stripe Checkout (cards, Apple Pay, Google Pay, Link), USPS Priority shipping or local pickup, and a
thank-you page that says when the order bakes and ships. Reviews and testimonials. About, FAQ,
shipping and refund policies are editable by the owner.

**Delivery radius & shipping by distance:** shipping only to ZIP codes within the radius of
Springfield, IL 62701 (default 120 miles, straight-line), priced by admin-editable tiers (default
0–30 mi $8, 30–80 mi $12, 80–120 mi $15). The price is computed on the server; Stripe's final
address is re-checked after payment (out of range = automatic refund). Real USPS rates can be
plugged in later in one place (`src/lib/shipping-rates.ts`, `chooseRateProvider`).

**Reviews:** each order gets a private review link (thank-you page and "shipped" email) that works
once the order has shipped; one review per order; hidden until the owner approves it. Testimonials
are added by the owner. Nothing is pre-filled.

**Notifications:** "New order" Web Push notifications to the owner's phone from the installed admin
app (iPhone Home Screen app included), with no third-party service.

**Owner (`/admin`, installable as a phone app):** this week's stock and Monday baking list; orders
(Paid → Baked → Shipped, tracking numbers, notes, printable packing slips, spreadsheet export);
products with photo upload; reviews to approve and testimonials; Start New Week; vacation pause;
settings for the order deadline, Meet Sam card, delivery prices, shipping options and states,
website text, sales tax, the optional "shipped" email and new-order notifications; weekly backups.

**The weekly cycle**
- Ordering is open only after a week is started ("Start New Week", or the optional automatic reset
  at the reopen time). It closes at the cutoff (default Saturday 11:59 PM Eastern).
- **No overselling.** Checkout reserves stock in one database transaction; a
  `CHECK (remaining_qty >= 0)` constraint makes the whole reservation fail if any item would go
  negative. Holds last 30 minutes and are released when Stripe reports the checkout expired, when the
  shopper comes back without paying, or by a cleanup job if a webhook is ever missed.
- Prices and totals are always computed on the server from the database (Stripe `price_data`).

## How it's built

| Part | Technology |
|---|---|
| Site + API | Cloudflare Workers (TypeScript, [Hono](https://hono.dev)) with static assets |
| Pages | Plain HTML, CSS and JavaScript in `public/`, no build step |
| Database | Cloudflare D1 (SQLite), schema in `migrations/` |
| Photos, backups | Cloudflare R2 (`goldentwist-images`, `goldentwist-backups`) |
| Payments | Stripe Checkout (hosted). Card data never touches this site |
| Emails | Stripe receipts + payment notifications; optional Resend for "shipped" emails |
| Scheduled jobs | One Cron Trigger every 15 minutes: weekly reset (if on), checkout cleanup, weekly backup |
| Deploys | `npm run deploy` (migrations + upload); every push to `main` via Cloudflare Workers Builds |

```
src/index.ts            Worker entry: routes, security headers, cron jobs
src/routes/             public.ts, checkout.ts, webhook.ts, admin*.ts
src/lib/                orders (reserve/release/paid), schedule (cutoff math), store, auth,
                        password, settings, backup, email, stripe, validate
public/                 shop pages, /admin app (+ manifest, service worker), images
migrations/             database tables and starting data
test/                   automatic tests (run inside the real Workers runtime)
scripts/                hash-password, reset-password, stripe-listen
```

## Commands

```sh
npm install
npm run dev               # local site at http://localhost:8787 (local database)
npm run stripe:listen     # forward Stripe TEST events to the local site
npm test                  # run all tests
npm run typecheck         # TypeScript check
npm run deploy            # apply database migrations and deploy to Cloudflare
npm run hash-password     # make a starting admin password hash (for the secret)
npm run reset-password    # set a new admin password on the live site
npm run vapid-keys        # create the push-notification keys (once)
```

The tests cover reserving and releasing stock (including two customers buying the last item at the
same moment, 25 shoppers racing for 5 boxes, and a rival buyer slipping in mid-checkout), the cutoff
and reopen rules across daylight-saving changes, Stripe webhooks (signatures, duplicates, late
payments, refunds), admin login and its limits, orders, settings and backups (including a full
backup → wipe → restore round trip).

## Monthly cost

**Hosting: $0 per month.** The only costs are:

| Cost | Amount |
|---|---|
| Stripe fee per successful card payment | **2.9% + 30¢** (US cards; Apple Pay, Google Pay and Link cost the same). Example: one box of cinnamon buns with Priority shipping is $31.00, and Stripe keeps about **$1.20**. Refunds don't return the fee. |
| Domain renewal (goldentwist.example) | about **$10–11 per year** (Cloudflare charges cost price) |
| Stripe Tax (only if switched on) | Stripe's per-transaction fee for tax calculation (see stripe.com/tax/pricing) |
| Everything else (Cloudflare hosting, database, storage, cron, builds, email forwarding, Access; GitHub; Resend) | **$0** on free plans |

### Free limits, and how far away they are

Limits as of late 2026; check each provider's pricing page if this matters.
A busy week for a shop like this is maybe a few hundred visitors and a few dozen orders.

| Service (free plan) | Limit | What this shop uses |
|---|---|---|
| Workers requests | 100,000 / **day** | ~1 per page view (pages, images and CSS are static files, which are free and unlimited). Fine until ~50,000+ visitors a day. |
| Workers CPU time | 10 ms per request | Normal requests use ~1–2 ms; the admin login (password check) ~5 ms. |
| Cron Triggers | 5 per account | Uses 1. |
| D1 rows read | 5 million / day | ~30 per menu view, ~5 per shipping quote, a few thousand a day for scheduled jobs. Fine until ~150,000 menu views a day. |
| D1 rows written | 100,000 / day | ~10 per order. |
| D1 storage | 5 GB | The ZIP-code list is ~2 MB; years of orders fit in a few MB more. |
| R2 storage | 10 GB / month | Photos are ~50–300 KB each; 8 backups are well under 1 MB. |
| R2 operations | 1M writes, 10M reads / month | Photo views are cached by browsers; a few thousand a month. |
| Workers Builds | 3,000 build minutes / month | ~1–2 minutes per push. |
| Cloudflare Access | 50 users | 2. |
| Resend (optional) | 3,000 emails / month, 100 / day | One per shipped order. |
| GitHub | Unlimited private repos | 1. |

What happens at a limit:
- **Workers and D1** don't charge on the free plan. Past a daily limit, requests fail until the next
  day. The fix would be the Workers Paid plan ($5/month), which raises those limits far beyond what a
  home bakery needs. Nothing upgrades automatically.
- **R2** is different: it has a card on file, and anything beyond its free amount *is* billed, at
  about 1.5¢ per extra GB per month. The shop would need thousands of photos to get there.

## Data credits

ZIP-code locations: U.S. Census Bureau, 2024 Gazetteer Files, ZIP Code Tabulation Areas (public
domain), loaded by `migrations/0005_zip_centroids.sql`. ZIP Code Tabulation Areas closely follow,
but aren't identical to, USPS ZIP codes; ZIPs without one (e.g. PO-box-only ZIPs) use the average
of their 3-digit area.

## Security notes

- Secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ADMIN_PASSWORD_HASH`, `RESEND_API_KEY`)
  are Cloudflare secrets. Local development uses `.dev.vars` (git-ignored, test keys only). See `.env.example`.
- Every Stripe webhook's signature is verified; processed event IDs are stored so repeats are ignored.
- Admin: PBKDF2-SHA256 password hash, `__Host-` session cookie (HttpOnly, Secure, SameSite=Strict),
  only session-token hashes stored, 5 failed logins per IP (50 overall) per 15 minutes,
  same-origin checks on every change, HTTPS only, never cached or indexed. Optional Cloudflare
  Access in front (SETUP.md step 12).
- PBKDF2 runs at 50,000 iterations to stay within the free plan's 10 ms CPU limit (current guidance
  for offline cracking resistance is higher; the login limits, a strong password and optional
  Cloudflare Access make up for it). The iteration count is stored with each hash, so it can be
  raised later without breaking existing passwords.
- Strict Content-Security-Policy, no third-party scripts, fonts or trackers.
