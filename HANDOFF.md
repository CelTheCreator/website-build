# Handoff Checklist

Go through this with the owner in person, ideally on a weekday when you have an hour.
Tick each box as you go. **No passwords go in this file.** They go in a password manager.

Before you start: SETUP.md steps 1–11 are done, the site is live at
https://goldentwist.example in Stripe **test mode**, and test orders work.

## A. Before the visit (you)

- [ ] Stripe has finished verifying the owner's account; their bank account is added
      (Stripe → Settings → Business → Bank accounts).
- [ ] Real prices, descriptions, photos and "Bake each week" numbers are in **Products**.
- [ ] The **FAQ allergen answer** is filled in (it ships with a placeholder), and the
      shipping and refund policies say what the owner actually does (**Settings → Website text**).
- [ ] Delivery prices are right: **Settings → Delivery area & prices** (starts at 0–30 mi $8,
      30–80 mi $12, 80–120 mi $15; the last step is the 120-mile radius).
- [ ] **Meet Sam** (top of the home page): the owner's photo, their own words, and all four fun facts.
      Every "[Placeholder…]" replaced (**Settings → Meet Sam**). They show with a dashed box until then.
- [ ] Push notification keys are set (SETUP.md step 19).
- [ ] Fill in the blanks in [Where everything is](#where-everything-is) below and in the last
      line of OWNER-GUIDE.md (your name and phone).
- [ ] Optional: Cloudflare Access on /admin (SETUP.md step 12); shipped emails (step 13).
- [ ] Worth a quick check with the owner: your state's rules for selling home-baked food
      (often called "cottage food" laws), and whether sales tax must be collected
      (ask an accountant; Stripe Tax can be switched on later).

## B. Go live (together)

- [ ] **Switch Stripe to live mode**: SETUP.md step 14 (live webhook + live keys).
      Refresh /admin: the yellow **TEST MODE** badge is gone.
- [ ] Optional: clear test orders (SETUP.md step 14.7), then **This Week → Start New Week**.
- [ ] **Place one real order** with a real card (the owner's): one cheap item, local pickup.
  - [ ] The thank-you page shows the order and the bake/ship days.
  - [ ] It appears in **/admin → Orders** as **Paid**, and the stock went down by one.
  - [ ] the owner's inbox has Stripe's **"Payment received"** email.
        (Not there? Check spam, then SETUP.md step 10d.)
  - [ ] The customer **receipt** email arrived too.
- [ ] **Refund it** together: Stripe app or dashboard → **Payments** → that payment →
      **Refund** (full).
  - [ ] /admin → **Orders** shows it as **REFUNDED** within a minute.
  - [ ] Note: Stripe keeps its small processing fee on refunds (about 60¢ here). That's normal.

## C. The owner's phone

- [ ] On their phone, open **https://goldentwist.example/admin** in **Safari** (iPhone) or
      **Chrome** (Android).
- [ ] **Add to Home Screen.** iPhone: Share button (square with arrow) → **Add to Home Screen**
      → **Add**. Android: ⋮ menu → **Install app** (or **Add to Home screen**).
- [ ] Open it from the new **pretzel icon**. It opens full-screen, straight to the bakery app.
- [ ] Log in with the starting password. When the phone offers to save the password, say **yes**.
- [ ] **The owner changes the password** to their own: **Settings → Change your password**.
      He saves it in their password manager (or the phone's, when it offers).
      This signs out every other device, including yours.
- [ ] **New-order notifications:** from the Home Screen app, **Settings → New-order
      notifications → Notify me on new orders → Allow**. The test notification arrives.
- [ ] Place (or re-use) a test order and confirm the "New order" notification shows up and
      opens the Orders screen when tapped.
- [ ] **Backup:** install the **Stripe** app, log the owner in, and turn on payment notifications
      (he sees sales and can refund from their phone).

## D. Walk through OWNER-GUIDE.md together

Let the owner do the tapping. You watch.

- [ ] Log in from the home-screen icon.
- [ ] Add a product (with a photo from their camera), then hide it, then delete it.
- [ ] Change "Left right now" on an item, save, see **Saved!**.
- [ ] Find the **Baking list**.
- [ ] **Print slips** (try it on their printer).
- [ ] Mark an order shipped with a tracking number, then **Undo last step**.
- [ ] **Pause** the shop with a message, look at the shop, then **Open the store again**.
- [ ] **Reviews** tab: how a new review waits for "Show on the site"; add one testimonial together
      (from someone who said yes).
- [ ] **Start New Week**: read the confirmation together.
- [ ] Print OWNER-GUIDE.md and leave it by their computer or in the kitchen.

## E. After the visit (you)

- [ ] You can still get in: Cloudflare member, Stripe Administrator, GitHub collaborator.
- [ ] Your local `.dev.vars` has **test** keys only.
- [ ] Put the starting password, the owner's new password (if they wants you to keep it), and every
      account login in a shared password manager (e.g. a family vault).
- [ ] Calendar reminder: domain renewal (yearly), and a glance at **Settings → Backups**
      once a month.

---

## Where everything is

| What | Where |
|---|---|
| **The shop** | https://goldentwist.example |
| **Bakery app (admin)** | https://goldentwist.example/admin (pretzel icon on the owner's phone) |
| **Packing slips** | https://goldentwist.example/admin/print.html |
| **Shop email** | hello@goldentwist.example → forwards to **[owner's email]** (Cloudflare Email Routing) |
| **Cloudflare account** (hosting, database, photos, backups, domain, email forwarding) | Owner: **[owner's email]** · Member: **[your email]** · https://dash.cloudflare.com |
| ↳ Site | Workers & Pages → **goldentwist-site** |
| ↳ Database | D1 → **goldentwist-db** |
| ↳ Photos | R2 → **goldentwist-images** |
| ↳ Weekly backups (last 8) | R2 → **goldentwist-backups** (also downloadable in /admin → Settings → Backups) |
| ↳ Domain | Domain Registration → **goldentwist.example** (renews yearly, about $10–11) |
| **Stripe** (payments, payouts, refunds, receipts) | Owner: **[owner's email]** · Administrator: **[your email]** · https://dashboard.stripe.com |
| ↳ Webhook | Developers → Webhooks → `https://goldentwist.example/api/stripe/webhook` |
| **Code** | GitHub: **https://github.com/[owner's GitHub username]/goldentwist-site** (private) · Owner: the owner · Collaborator: you |
| ↳ Auto-deploy | Every push to `main` goes live via Cloudflare Workers Builds (tests must pass) |
| **Shipped emails** (optional) | Resend: owner **[owner's email]** · https://resend.com |
| **Cloudflare Access** (optional) | Cloudflare → Zero Trust → Access → Applications → **Bakery Admin** |
| **Secrets** (never in the code) | Cloudflare → goldentwist-site → Settings → Variables and Secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ADMIN_PASSWORD_HASH`, `RESEND_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` |
| **Passwords** | **[name of the password manager / vault]**. Never in email or this file. |
| **Setup & fixes** | SETUP.md (reset password: step 15 · restore backup: step 16 · troubleshooting: step 18) |
| **Monthly cost** | $0 hosting + Stripe fees per sale (see README.md) |

### Who to call

| For | Who | How |
|---|---|---|
| Anything about the site | **[your name]** | **[your phone]** |
| Payments, payouts, a customer dispute | Stripe support | Dashboard → **?** (Help) → Contact support |
| Domain, hosting, email forwarding | Cloudflare support (free plan: community + docs) | https://community.cloudflare.com |
