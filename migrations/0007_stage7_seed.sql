-- Stage 7 starting data. Everything here can be changed in /admin.

-- Default distance tiers: 0–30 mi $8, 30–80 mi $12, 80–120 mi $15 (radius = 120 miles).
INSERT INTO shipping_tiers (max_miles, price_cents) VALUES (30, 800), (80, 1200), (120, 1500);

-- USPS Priority is now priced by distance.
UPDATE shipping_options
   SET pricing = 'distance', description = 'Ships Tuesday. Usually arrives in 1–3 days. Price depends on distance.'
 WHERE kind = 'ship' AND label = 'USPS Priority Mail';

-- "Meet Sam" (home page hero + About page). Placeholder text, clearly marked.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('meet_enabled', '1'),
  ('meet_title', 'Hi, I''m Sam!'),
  ('meet_tagline', 'Baker · Springfield, IL'),
  ('meet_bio', '[Placeholder: Sam, write two or three sentences here. How you started baking, why cinnamon buns and pretzel rolls, what you love about it.]'),
  ('meet_photo_url', '/img/baker-placeholder.svg'),
  ('meet_facts', '[{"label":"Off the clock","value":"[Placeholder: dogs & kids]"},{"label":"Signature bake","value":"[Placeholder: the cinnamon buns, obviously]"},{"label":"Secret weapon","value":"[Placeholder: a secret ingredient you can hint at]"},{"label":"Looking for","value":"[Placeholder: people who appreciate a good pretzel]"}]');

-- Update the shipping policy for the delivery radius, but ONLY if it's still the original text
-- (never overwrite the owner's own edits).
UPDATE settings SET value =
'We deliver within 120 miles of Springfield, IL (straight-line distance), with USPS Priority Mail. Enter your ZIP code in the cart to see your shipping price. It depends on distance.

Orders placed by the weekly cutoff are baked Monday and shipped Tuesday. Most packages arrive in 1–3 days. You''ll get a tracking number by email once your order ships.

Local pickup in Springfield, IL is also available on Tuesdays. We''ll email you the address and time.'
WHERE key = 'shipping_policy_text' AND value =
'We ship within the United States with USPS Priority Mail. Orders placed by the weekly cutoff are baked Monday and shipped Tuesday. Most packages arrive in 1–3 days.

You''ll get a tracking number by email once your order ships.

Local pickup in Springfield, IL is also available on Tuesdays. We''ll email you the address and time.';
