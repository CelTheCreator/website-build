-- Stage 7: delivery radius + distance shipping, testimonials, reviews, push notifications.

-- How a shipping option is priced: a fixed price, or by distance (shipping_tiers).
ALTER TABLE shipping_options ADD COLUMN pricing TEXT NOT NULL DEFAULT 'flat' CHECK (pricing IN ('flat', 'distance'));

-- "Up to max_miles → price". The last tier's max_miles IS the delivery radius.
CREATE TABLE shipping_tiers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  max_miles   INTEGER NOT NULL UNIQUE CHECK (max_miles > 0 AND max_miles <= 3000),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0)
);

ALTER TABLE orders ADD COLUMN ship_zip TEXT;          -- ZIP the cart priced shipping for
ALTER TABLE orders ADD COLUMN distance_miles REAL;    -- straight-line miles from 62701
ALTER TABLE orders ADD COLUMN review_token TEXT;      -- the order's private review link
CREATE UNIQUE INDEX orders_review_token ON orders (review_token);

CREATE TABLE testimonials (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  town       TEXT    NOT NULL DEFAULT '',
  quote      TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  visible    INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE reviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL UNIQUE REFERENCES orders (id) ON DELETE CASCADE, -- one per order
  rating       INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body         TEXT    NOT NULL,
  display_name TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'hidden')),
  created_at   INTEGER NOT NULL,
  approved_at  INTEGER
);
CREATE INDEX reviews_status ON reviews (status, created_at);

-- Devices (the owner's phones/computers) that get "new order" notifications.
CREATE TABLE push_subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint    TEXT    NOT NULL UNIQUE,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  label       TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  last_ok_at  INTEGER,
  fail_count  INTEGER NOT NULL DEFAULT 0
);
