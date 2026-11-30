-- When the optional "your order shipped" email went out (so it's never sent twice).
ALTER TABLE orders ADD COLUMN shipped_email_sent_at INTEGER;
