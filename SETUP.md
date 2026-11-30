# Golden Twist Bakery: Setup Guide

This is the one-time setup that takes the site from your computer to
**https://goldentwist.example**. Every command can be copied and pasted.
Run them in Terminal from the project folder (`cd ~/bakery-site`).

> **Before you start:** create the Cloudflare and Stripe accounts in the **owner's** name and
> email, register the domain in the owner's Cloudflare account, and invite yourself as a member
> of both ([Appendix A](#appendix-a-account-setup-owners-accounts)).

**The golden rule:** every account (Cloudflare, Stripe, GitHub, Resend) belongs to
the owner and uses their email. You're invited as a member. Secrets live only in
Cloudflare. Nothing important lives only on your computer.

---

## Contents

1. [What you need on your computer](#1-what-you-need-on-your-computer)
2. [Log wrangler in to the owner's Cloudflare account](#2-log-wrangler-in-to-the-owners-cloudflare-account)
3. [Create the database (D1)](#3-create-the-database-d1)
4. [Create the photo and backup storage (R2)](#4-create-the-photo-and-backup-storage-r2)
5. [First deploy](#5-first-deploy)
6. [Set the secrets](#6-set-the-secrets)
7. [Check the live site and open the store](#7-check-the-live-site-and-open-the-store)
8. [Put the code on GitHub](#8-put-the-code-on-github)
9. [Automatic deploys from GitHub](#9-automatic-deploys-from-github)
10. [Stripe settings and the webhook](#10-stripe-settings-and-the-webhook)
11. [Test orders (test mode)](#11-test-orders-test-mode)
12. [Optional: Cloudflare Access in front of /admin](#12-optional-cloudflare-access-in-front-of-admin)
13. [Optional: "Your order shipped" emails (Resend)](#13-optional-your-order-shipped-emails-resend)
14. [Switch Stripe from test mode to live mode](#14-switch-stripe-from-test-mode-to-live-mode)
15. [If the owner is locked out (reset the password)](#15-if-the-owner-is-locked-out-reset-the-password)
16. [Restore a backup](#16-restore-a-backup)
17. [Working on the site locally](#17-working-on-the-site-locally)
18. [Troubleshooting](#18-troubleshooting)
19. [New-order notifications on the owner's phone (push)](#19-new-order-notifications-on-the-owners-phone-push)

---

## 1. What you need on your computer

- **Node.js 22 or newer** (`node -v` to check). Get it from https://nodejs.org.
- **git** (`git --version`).
- The project's packages:

```sh
cd ~/bakery-site
npm install
npm test          # should end with "Tests  … passed" and no failures
```

## 2. Log wrangler in to the owner's Cloudflare account

`wrangler` is Cloudflare's command-line tool (it comes with the project).

```sh
npx wrangler login
```

A browser window opens. Log in with **your own** Cloudflare login (you're a member
of the owner's account) and click **Allow**.


Tell wrangler to always use the owner's account (important if your login can see more than one):

1. Cloudflare dashboard → switch to the owner's account → **Account home** →
   copy the **Account ID** (right side, or under the ⋯ menu next to the account name).
2. Open `wrangler.jsonc`, find the `account_id` line, remove the `//` in front,
   and paste the ID:

   ```jsonc
   "account_id": "0123456789abcdef0123456789abcdef",
   ```

3. Check:

```sh
npx wrangler whoami
```

## 3. Create the database (D1)


```sh
npx wrangler d1 create goldentwist-db --location enam
```

(`enam` = Eastern North America, close to the bakery's customers.) It prints a block that
includes `"database_id": "…"`. If it asks **"Would you like Wrangler to add it on your
behalf?"**, answer **no**: it would add a second entry with a different name. Instead, copy
the ID into the existing `d1_databases` entry in `wrangler.jsonc` (keep `"binding": "DB"`).

## 4. Create the photo and backup storage (R2)

R2 is free up to 10 GB, but Cloudflare asks for a payment method on file before
turning it on. **In the owner's account:** dashboard → **R2 Object Storage** →
follow the prompt to enable R2 (the owner's card). You won't be charged at this size.

Then:


```sh
npx wrangler r2 bucket create goldentwist-images --location enam
npx wrangler r2 bucket create goldentwist-backups --location enam
```

Both buckets stay **private**. Photos are served through the site itself, and
backups are only reachable by you and the owner. Check any time with
`npx wrangler r2 bucket dev-url get goldentwist-images` (should say "disabled").

## 5. First deploy

```sh
npm run deploy
```

This does two things: sets up the database tables (`migrations`) and uploads the
site. It also connects **goldentwist.example** and **www.goldentwist.example**
(Cloudflare creates the DNS records and HTTPS certificates automatically; give it
a few minutes).

> If deploy says a DNS record already exists for the domain (for example, a
> "parked" page from when the domain was bought), delete that record in
> Cloudflare → goldentwist.example → **DNS → Records**, then run `npm run deploy` again.
> **Don't touch the MX and TXT records**: those make sales@ email work.

The first deploy also loads the U.S. ZIP-code list used for the delivery radius (about
34,000 rows, a one-time load of about 1 MB), so it takes a minute longer than later deploys.

The store starts **closed** (no week has been started yet), so nobody can order
before you're ready.

## 6. Set the secrets

Secrets are stored encrypted in Cloudflare, never in the code. Each command asks
you to paste the value.

**a) Stripe secret key (test mode for now).** Stripe Dashboard → make sure the
**Test mode** toggle is on → **Developers → API keys** → *Secret key* → Reveal → copy
(starts with `sk_test_`).

```sh
npx wrangler secret put STRIPE_SECRET_KEY
```

**b) Starting admin password.** Pick a starting password (the owner will change it to his
own during handoff). This prints a *hash*. The hash is safe to store; it is not the password.

```sh
npm run hash-password
npx wrangler secret put ADMIN_PASSWORD_HASH     # paste the line that starts with pbkdf2$
```

Put the starting password in your password manager.

**c) Webhook secret** comes in step 10. Come back and run:

```sh
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

Secrets take effect immediately; no redeploy needed. To see what's set (names only):

```sh
npx wrangler secret list
```

## 7. Check the live site and open the store

1. Open https://goldentwist.example. You should see "Closed until next week".
2. Open https://goldentwist.example/admin and log in with the starting password.
   The yellow **TEST MODE** badge means Stripe is in test mode.
3. **Products:** set real prices, descriptions, photos and "Bake each week" numbers.
4. **Settings → Website text:** fill in the allergen answer in the FAQ (it has a
   placeholder), and read the shipping and refund policies.
5. **This Week → Start New Week.** The shop opens.

## 8. Put the code on GitHub

The repository should belong to **The owner's GitHub account** (or a free GitHub
organization they owns), with you added as a collaborator. Then it doesn't
depend on your account.

1. Create a free GitHub account for the owner at https://github.com/signup (his email).
2. Logged in as the owner: **+ → New repository** → name `goldentwist-site` →
   **Private** → don't add a README → **Create repository**.
3. Invite yourself: repository → **Settings → Collaborators → Add people** →
   your GitHub username → role **Admin** (for an organization: Owner).
   Accept the invite from your email.
4. Push the code from your computer:

```sh
git remote add origin https://github.com/DADS-USERNAME/goldentwist-site.git
git push -u origin main
```

`.gitignore` already keeps `.dev.vars`, `.env`, `node_modules` and `.wrangler`
out of the repository. Double-check before the first push:

```sh
git status --ignored | grep -E "dev.vars|\.env$"   # should list them as ignored
git ls-files | grep -E "dev.vars|\.env$"           # should print nothing
```

## 9. Automatic deploys from GitHub

After this, any change pushed to `main` goes live by itself, from any computer.

Cloudflare dashboard (the owner's account) → **Workers & Pages** → **goldentwist-site** →
**Settings → Build** → **Connect** (Git repository):

| Setting | Value |
|---|---|
| Git account | Authorize the **Cloudflare Workers and Pages** GitHub app on the owner's GitHub, for the `goldentwist-site` repo only |
| Repository | `goldentwist-site` |
| Production branch | `main` |
| Build command | `npm test` |
| Deploy command | `npm run deploy` |
| Root directory | `/` (leave empty) |

Builds install packages automatically and use Node 22 (from `.node-version`).
Because the build command runs the tests, **a change that breaks a test never goes live.**

Test it: make a tiny change (e.g. a word in `README.md`), commit, `git push`, and watch
**Deployments** in the dashboard.

> If the build log fails at "migrations apply" with an authentication error, the
> build's API token needs D1 access: **Settings → Build → API token** → edit it in
> **My Profile → API Tokens** and add **Account → D1 → Edit**.

**Alternative (GitHub Actions):** `.github/workflows/ci.yml` already runs the tests on
every push. It can also deploy. See the comments at the top of that file. Use
one method or the other, not both.

## 10. Stripe settings and the webhook

Do these in Stripe **test mode** first; step 14 repeats the mode-specific ones for live.

### a) Webhook (required)

The webhook is how Stripe tells the site "this order is paid" or "this checkout expired".

1. Stripe Dashboard → **Developers → Webhooks** (newer dashboards: **Workbench → Webhooks**)
   → **Add destination / Add endpoint**.
2. Endpoint URL: `https://goldentwist.example/api/stripe/webhook`
3. Events, exactly these three:
   - `checkout.session.completed`
   - `checkout.session.expired`
   - `charge.refunded`
4. API version: choose the newest (the code is built for `2026-11-18.endive` and also
   understands older payloads).
5. Save, then open the endpoint and **Reveal** the *Signing secret* (`whsec_…`):

```sh
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

Every webhook's signature is checked; anything not signed with this secret is rejected.

### b) Payment methods

**Settings → Payments → Payment methods:** make sure **Cards**, **Apple Pay**,
**Google Pay** and **Link** are on. The site allows only cards (including
Apple/Google Pay) and Link. Slow bank-transfer methods are deliberately excluded.

### c) What customers see

- **Settings → Business → Public details:** business name "Golden Twist Bakery",
  support email `hello@goldentwist.example`, website `https://goldentwist.example`,
  statement descriptor `GOLDEN TWIST BAKERY` (what shows on card statements).
- **Settings → Branding:** upload the icon (`public/img/icon-512.png`), brand color `#7a3e1d`,
  accent `#a94b22`. This styles the Stripe payment page.
- Policies (Stripe may ask for these during verification):
  - Refund policy: https://goldentwist.example/about#refunds
  - Shipping policy: https://goldentwist.example/about#shipping
  - Contact: https://goldentwist.example/about#contact

### d) Emails: customer receipts and the owner's "you got paid" email

No email service needed: Stripe sends both.

- **Customer receipts:** **Settings → Business → Customer emails** → turn on
  **Successful payments** (and **Refunds**). Stripe sends receipts in **live mode only**,
  so you won't see them during testing.
- **Email to the owner for every payment:** this is a per-person setting. **The owner**, logged in to
  Stripe as themself: profile icon (top right) → **Profile → Communication preferences**
  (or **Settings → Personal details → Email notifications**) → turn on
  **Successful payments**. You can turn it on for yourself too.

### e) Sales tax (later, if needed)

The site is ready for Stripe Tax but it's **off**. If the owner's accountant says they must
collect sales tax: Stripe → **Settings → Tax** → add the origin address and the
state registration(s) → then in `/admin` → **Settings → Emails & sales tax** →
turn on **Collect sales tax**. Stripe charges a per-transaction fee for Stripe Tax.
The code is in `src/routes/checkout.ts` (search for `SALES TAX`).

## 11. Test orders (test mode)

On https://goldentwist.example (while Stripe is in test mode), use these cards with **any
future expiry, any 3-digit CVC, any ZIP**:

| Card | Result |
|---|---|
| `4242 4242 4242 4242` | Payment succeeds |
| `4000 0000 0000 0002` | Declined |
| `4000 0000 0000 9995` | Declined: insufficient funds |
| `4000 0025 0000 3155` | Asks for bank verification (3-D Secure) |

Check after an order: the thank-you page shows the order; `/admin` → **Orders** shows it as
**Paid**; the stock went down; Stripe → **Developers → Webhooks** → your endpoint shows the
event delivered with a `200` response.

Also try: start checkout, then press **←** on the Stripe page. The cart says
"Checkout canceled" and the items go back on sale.

## 12. Optional: Cloudflare Access in front of /admin

This adds a second lock: before the password screen, Cloudflare emails a one-time code,
and only the owner's and your email addresses can get one. Free for up to 50 people.

1. Cloudflare dashboard → **Zero Trust** (pick the **Free** plan if asked; it asks for a
   team name and may ask for a payment method, but it's $0).
2. **Access → Applications → Add an application → Self-hosted.**
3. Application name `Bakery Admin`; session duration **1 month** (so the owner isn't asked
   constantly).
4. Public hostname: domain `goldentwist.example`, path `admin`.
   **Add a second** public hostname with the same domain and path `admin/*`.
5. Policy: name `Family`, action **Allow**, include **Emails**: the owner's email and yours.
6. Login method: **One-time PIN** (default).
7. Save.

Check: open https://goldentwist.example/admin in a private window. You should get the
Cloudflare code screen first. The shop and the Stripe webhook (`/api/…`) are not affected.

On the owner's phone, they'll enter the emailed code once a month, inside the home-screen app.

## 13. Optional: "Your order shipped" emails (Resend)

When the owner marks an order **Shipped** (with a tracking number), the customer gets a short email
with a USPS tracking link. Resend's free plan covers 3,000 emails a month.

1. Sign up at https://resend.com with **The owner's email**; invite yourself under **Settings → Team**.
2. **Domains → Add domain** → `goldentwist.example`. Use **Auto configure** with Cloudflare,
   or add the DNS records it shows in Cloudflare → DNS. They live on a `send.` subdomain
   and don't interfere with the existing sales@ email forwarding. Wait for **Verified**.
3. **API Keys → Create** → permission **Sending access** → domain `goldentwist.example`.

```sh
npx wrangler secret put RESEND_API_KEY
```

4. `/admin` → **Settings → Emails & sales tax**. It should now say "Email sending is set up".
   The switch is on by default.

Emails come from `hello@goldentwist.example` (set in `wrangler.jsonc` → `EMAIL_FROM`),
and replies go to the contact email from Settings.

## 14. Switch Stripe from test mode to live mode

Do this once Stripe has finished verifying the owner's account and their bank account is added
(**Settings → Business → Bank accounts and currencies**).

1. Turn **off** the Test mode toggle in Stripe.
2. Repeat **step 10a** in live mode (live webhooks are separate). Same URL, same three
   events. Copy the **live** signing secret.
3. Repeat **10d** customer emails in live mode if they're mode-specific in your dashboard.
4. **Developers → API keys** (live) → copy the secret key (`sk_live_…`).
5. Replace both secrets:

```sh
npx wrangler secret put STRIPE_SECRET_KEY        # sk_live_...
npx wrangler secret put STRIPE_WEBHOOK_SECRET    # live whsec_...
```

6. Refresh `/admin`: the **TEST MODE** badge is gone.
7. Optional: remove test-mode orders from the database so they don't show up in reports:

```sh
npx wrangler d1 execute goldentwist-db --remote --command "DELETE FROM orders; DELETE FROM processed_events;"
```

   (Order items are removed with their orders. Then press **Start New Week** in /admin to
   reset stock.)

8. Place one real order with a real card, then refund it in Stripe (see HANDOFF.md).

> Never put a live key in `.dev.vars` on your computer. Local development always uses test keys.

## 15. If the owner is locked out (reset the password)

After 5 wrong tries the login pauses for 15 minutes on that device, then works again.
If he's forgotten the password:

```sh
cd ~/bakery-site
npx wrangler login          # if needed
npm run reset-password
```

Type a new password twice (it isn't shown). It takes effect immediately, signs out every
device, and clears the wrong-tries lock. Give the owner the new password; they can change it in
`/admin` → **Settings → Change your password**.

(The `ADMIN_PASSWORD_HASH` secret is only the *starting* password. Once the owner changes his
password, the new one is stored in the database and the secret is ignored.)

## 16. Restore a backup

A backup of all products, orders and settings is saved every week to the
`goldentwist-backups` bucket; the newest 8 are kept. The owner can also press **Back up now** in
`/admin` → **Settings → Backups**, and download any backup there.

**To restore** (this replaces all current products, orders and settings with the backup's):

1. **Take a fresh backup of the current state first**, just in case:
   `/admin` → **Settings → Backups → Back up now**.
2. **Download the backup you want.** Easiest: `/admin` → **Settings → Backups** → tap its
   date; it downloads as a file like `goldentwist-2026-12-06T08-00Z.sql`.
   (Or: Cloudflare dashboard → **R2 → goldentwist-backups → backups/** → download, or
   `npx wrangler r2 object get goldentwist-backups/backups/goldentwist-2026-12-06T08-00Z.sql --remote --file backup.sql`.)
3. **Restore it** (from the folder the file is in, or give its full path):

```sh
npx wrangler d1 execute goldentwist-db --remote --file goldentwist-2026-12-06T08-00Z.sql
```

It prints "… commands executed successfully". I tested this exact restore (local copy)
while building the site.

Product **photos** live separately in `goldentwist-images` and aren't affected.
Logins aren't in backups, so the owner may need to log in again.

**Extra safety net:** D1 also keeps its own point-in-time history ("Time Travel", the last 7
days on the free plan):

```sh
npx wrangler d1 time-travel info goldentwist-db
npx wrangler d1 time-travel restore goldentwist-db --timestamp "2026-12-06T08:00:00Z"
```

## 17. Working on the site locally

```sh
cp .env.example .dev.vars      # then put your TEST secret key in .dev.vars
npm run dev                    # http://localhost:8787 (local database, not the live one)
npm run stripe:listen          # second terminal: forwards Stripe test events to your computer
npm test                       # all automatic tests
```

`npm run stripe:listen` saves the local webhook secret into `.dev.vars` the first time;
restart `npm run dev` after that. Set a local admin password with
`npm run reset-password -- --local`.

The Stripe CLI is needed for `stripe:listen` (https://docs.stripe.com/stripe-cli).
On a Mac without Homebrew, download the macOS `.tar.gz` from
https://github.com/stripe/stripe-cli/releases, check it against
`stripe-mac-checksums.txt`, and put the `stripe` file in `~/.local/bin`.

To try the site on a phone: `npx cloudflared tunnel --url http://localhost:8787` prints a
temporary `https://….trycloudflare.com` link.

## 18. Troubleshooting

| Problem | Fix |
|---|---|
| Orders stay "Confirming your payment…" | The webhook secret is wrong or missing. Stripe → Webhooks → endpoint → check recent deliveries; re-run `wrangler secret put STRIPE_WEBHOOK_SECRET` with the secret **for the current mode** (test and live differ). The thank-you page also asks Stripe directly, so customers still see their order. |
| "We couldn't open the payment page" | Stripe key missing or wrong mode. `npx wrangler secret list`; re-set `STRIPE_SECRET_KEY`. |
| Shop says "Closed until next week" | Press **Start New Week** in /admin (or turn on automatic weekly reset in Settings). |
| Admin says password not set up | Set `ADMIN_PASSWORD_HASH` (step 6b) or run `npm run reset-password`. |
| Live logs | `npx wrangler tail`, or dashboard → Workers & Pages → goldentwist-site → **Logs**. |
| A deploy broke something | Dashboard → goldentwist-site → **Deployments** → pick the previous one → **Rollback**. Or `npx wrangler rollback`. |

---

## 19. New-order notifications on the owner's phone (push)

The owner can get a phone notification ("New order #1004 · $47.00 · 2× Cinnamon Buns · Rochester, IL")
the moment someone pays. It uses Web Push from the installed admin app: no extra service, no cost.

**1. Create the keys once** (on your computer, in the project folder):

```sh
npm run vapid-keys
```

It prints `VAPID_PUBLIC_KEY=…` and `VAPID_PRIVATE_KEY=…`. Store both as secrets (paste each value):

```sh
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
```

Save the private key in the password manager. Don't create new keys later unless you have to:
new keys turn notifications off on every phone (each would have to switch them on again).

**2. Turn them on, on the owner's phone** (during the handoff):

- **iPhone (iOS 16.4 or newer):** notifications only work from the **Home Screen app**, not
  in Safari. Add the admin to the Home Screen first (HANDOFF.md, section C), open it from the
  pretzel icon, then **Settings → New-order notifications → Notify me on new orders** → **Allow**.
- **Android / computer (Chrome):** **Settings → New-order notifications → Notify me on new orders** → **Allow**.

A test notification arrives right away. Each phone or computer is switched on separately; the
Settings card lists them and can remove them.

**If they stop arriving:** check the phone's notification settings for the app; then in
Settings press **Turn off on this phone** and **Notify me on new orders** again.
The Stripe app's payment notifications (OWNER-GUIDE.md) are the backup.

For local testing: `npm run vapid-keys -- --dev-vars` writes test keys into `.dev.vars`.

---

## Appendix A: account setup (owner's accounts)

Create these in the owner's name first, then invite the helper.

**Cloudflare: invite a member.** the owner logs in → **Manage Account → Members → Invite** →
email address → role **Super Administrator** (full access) or **Administrator**
→ **Invite**. The person accepts from their email.

**Stripe: invite a team member.** the owner logs in → **Settings → Team and security → Team →
Add member** → email → role **Administrator** → **Invite**.

**Domain:** goldentwist.example is registered with Cloudflare Registrar in the owner's account
(renews yearly at cost, about $10–11; auto-renew should be **on**: dashboard → Domain
Registration). Email forwarding for sales@ is under goldentwist.example → **Email → Email
Routing**.
