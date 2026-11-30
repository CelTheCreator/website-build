-- token: random id we give Stripe (client_reference_id) to find the order again.
-- client_ip_hash: lets us cap how many unpaid checkouts one visitor can hold
-- at once, so nobody can tie up all the stock. Stored hashed, never raw.
ALTER TABLE orders ADD COLUMN token TEXT;
ALTER TABLE orders ADD COLUMN client_ip_hash TEXT;
CREATE UNIQUE INDEX orders_token ON orders (token);
CREATE INDEX orders_ip_pending ON orders (client_ip_hash, status);
CREATE INDEX orders_payment_intent ON orders (stripe_payment_intent);
