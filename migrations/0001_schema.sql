-- Golden Twist Bakery database schema.
-- Money is always stored in whole cents (1050 = $10.50).
-- Times are stored as milliseconds since 1970 (UTC).

CREATE TABLE products (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  price_cents   INTEGER NOT NULL CHECK (price_cents >= 0),
  photo_url     TEXT,
  batch_qty     INTEGER NOT NULL DEFAULT 0 CHECK (batch_qty >= 0),
  -- The CHECK below is what makes overselling impossible: any reservation
  -- that would push stock below zero fails and rolls back its whole batch.
  remaining_qty INTEGER NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  visible       INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE shipping_options (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  label               TEXT    NOT NULL,
  description         TEXT    NOT NULL DEFAULT '',
  price_cents         INTEGER NOT NULL CHECK (price_cents >= 0),
  kind                TEXT    NOT NULL CHECK (kind IN ('ship', 'pickup')),
  enabled             INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE orders (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  week                  INTEGER NOT NULL,
  status                TEXT    NOT NULL CHECK (status IN
                          ('pending', 'paid', 'baked', 'shipped', 'expired', 'cancelled', 'refunded')),
  stripe_session_id     TEXT UNIQUE,
  stripe_payment_intent TEXT,
  shipping_option_id    INTEGER,
  shipping_label        TEXT    NOT NULL,
  shipping_kind         TEXT    NOT NULL CHECK (shipping_kind IN ('ship', 'pickup')),
  shipping_cents        INTEGER NOT NULL DEFAULT 0,
  requested_state       TEXT,
  subtotal_cents        INTEGER NOT NULL,
  tax_cents             INTEGER NOT NULL DEFAULT 0,
  total_cents           INTEGER NOT NULL,
  customer_name         TEXT,
  customer_email        TEXT,
  customer_phone        TEXT,
  ship_name             TEXT,
  ship_line1            TEXT,
  ship_line2            TEXT,
  ship_city             TEXT,
  ship_state            TEXT,
  ship_postal           TEXT,
  tracking_number       TEXT,
  admin_note            TEXT,
  created_at            INTEGER NOT NULL,
  expires_at            INTEGER NOT NULL,
  paid_at               INTEGER,
  baked_at              INTEGER,
  shipped_at            INTEGER,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX orders_week_status     ON orders (week, status);
CREATE INDEX orders_status_expires  ON orders (status, expires_at);

CREATE TABLE order_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id         INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id       INTEGER REFERENCES products (id) ON DELETE SET NULL,
  name             TEXT    NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX order_items_order ON order_items (order_id);

-- Stripe webhook events we have already handled (makes webhooks idempotent).
CREATE TABLE processed_events (
  event_id     TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  processed_at INTEGER NOT NULL
);

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE login_attempts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ip           TEXT    NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX login_attempts_ip ON login_attempts (ip, attempted_at);
