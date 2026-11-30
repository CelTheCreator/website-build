-- Starting products, shipping options and settings.
-- Everything here can be changed later from /admin.

INSERT INTO products (name, description, price_cents, photo_url, batch_qty, remaining_qty, sort_order, visible, created_at, updated_at) VALUES
  ('Cinnamon Buns (4 count)',
   'Soft, buttery buns rolled with brown sugar and cinnamon, finished with cream cheese icing. Four big buns per box.',
   1600, '/img/sample/cinnamon-buns.svg', 24, 24, 1, 1,
   CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('Pretzel Rolls (half dozen)',
   'Golden-brown, chewy outside and soft inside, topped with coarse salt. Great for sandwiches. Six rolls.',
   1050, '/img/sample/pretzel-rolls.svg', 20, 20, 2, 1,
   CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('Pretzel Rolls (full dozen)',
   'Our classic pretzel rolls, twelve to a bag. Freeze what you don''t eat and warm them up later.',
   1800, '/img/sample/pretzel-rolls.svg', 12, 12, 3, 1,
   CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

INSERT INTO shipping_options (label, description, price_cents, kind, enabled, sort_order) VALUES
  ('USPS Priority Mail', 'Ships Tuesday. Usually arrives in 1–3 days.', 1500, 'ship', 1, 1),
  ('Local pickup – Springfield, IL', 'Pick up Tuesday in Springfield, IL. We''ll email you the address and pickup time.', 0, 'pickup', 1, 2);

INSERT INTO settings (key, value) VALUES
  ('store_name',        'Golden Twist Bakery'),
  ('tagline',           'Homemade cinnamon buns and pretzel rolls, baked to order.'),
  -- Days: 0 = Sunday … 6 = Saturday. Times are 24-hour, in the timezone below.
  ('cutoff_day',        '6'),
  ('cutoff_time',       '23:59'),
  ('reopen_day',        '2'),
  ('reopen_time',       '18:00'),
  ('timezone',          'America/New_York'),
  ('auto_reset',        '0'),
  ('paused',            '0'),
  ('pause_message',     'We''re taking a short break. Check back soon!'),
  ('banner_text',       'Baked fresh Monday · Shipped Tuesday · Order by {cutoff} to get this week''s batch.'),
  ('low_stock_threshold', '5'),
  -- Comma-separated state codes. Empty = ship to all US states.
  ('allowed_states',    ''),
  ('contact_email',     'hello@goldentwist.example'),
  ('contact_phone',     ''),
  ('stripe_tax_enabled', '0'),
  ('shipped_email_enabled', '1'),
  -- Week bookkeeping. week_started_at = 0 means "no week started yet":
  -- the store stays closed until "Start New Week" is pressed.
  ('current_week',      '1'),
  ('week_started_at',   '0'),
  ('last_backup_at',    '0'),
  ('about_text',
'## Hi, we''re Golden Twist Bakery!

We''re a small home bakery in Springfield, Illinois. Every Monday we bake a fresh batch of cinnamon buns and pretzel rolls, and every Tuesday we ship them out.

We bake only what''s been ordered, so everything is as fresh as it gets.'),
  ('faq_text',
'## When will my order arrive?
We bake on Monday and ship on Tuesday with USPS Priority Mail, which usually takes 1–3 days.

## When do I need to order by?
Orders close Saturday night at 11:59 PM (Eastern) for that week''s batch.

## How should I store them?
Eat within 2–3 days, or freeze for up to a month. Warm in the oven at 300°F for a few minutes.

## What''s in them? Allergens?
[Please list ingredients and allergens here, for example: wheat, milk, eggs.]'),
  ('shipping_policy_text',
'We ship within the United States with USPS Priority Mail. Orders placed by the weekly cutoff are baked Monday and shipped Tuesday. Most packages arrive in 1–3 days.

You''ll get a tracking number by email once your order ships.

Local pickup in Springfield, IL is also available on Tuesdays. We''ll email you the address and time.'),
  ('refund_policy_text',
'Because our baked goods are fresh and perishable, we can''t accept returns.

If your order arrives damaged, or doesn''t arrive at all, email us within 3 days of the delivery date (a photo helps) and we''ll send a replacement or give you a full refund.

Need to cancel? Email us before the weekly order cutoff for a full refund.');
