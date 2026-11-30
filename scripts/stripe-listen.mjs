#!/usr/bin/env node
// Local webhook testing: `npm run stripe:listen` (in a second terminal, while `npm run dev` runs).
// 1. Reads STRIPE_SECRET_KEY (must be a TEST key) from .dev.vars
// 2. Asks the Stripe CLI for this computer's webhook signing secret and saves it
//    as STRIPE_WEBHOOK_SECRET in .dev.vars (restart `npm run dev` if it was added)
// 3. Forwards Stripe's test events to http://localhost:8787/api/stripe/webhook
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = '.dev.vars';
const EVENTS = 'checkout.session.completed,checkout.session.expired,charge.refunded';
const PORT = process.env.PORT || '8787';

if (!existsSync(FILE)) {
  console.error(`No ${FILE} file. Create it with one line:  STRIPE_SECRET_KEY=sk_test_...`);
  process.exit(1);
}
let text = readFileSync(FILE, 'utf8');
const key = /^STRIPE_SECRET_KEY=(.+)$/m.exec(text)?.[1]?.trim();
if (!key?.startsWith('sk_test_') && !key?.startsWith('rk_test_')) {
  console.error('STRIPE_SECRET_KEY in .dev.vars must be a TEST key (starts with sk_test_). Never use a live key locally.');
  process.exit(1);
}

const stripeBin = process.env.STRIPE_CLI || 'stripe';
let secret;
try {
  secret = execFileSync(stripeBin, ['listen', '--print-secret', '--api-key', key], { encoding: 'utf8' }).trim();
} catch {
  console.error('Could not run the Stripe CLI. Install it (see SETUP.md) and try again.');
  process.exit(1);
}
if (!secret.startsWith('whsec_')) {
  console.error('Unexpected output from the Stripe CLI:', secret);
  process.exit(1);
}

const line = `STRIPE_WEBHOOK_SECRET=${secret}`;
const current = /^STRIPE_WEBHOOK_SECRET=(.*)$/m.exec(text)?.[1];
if (current !== secret) {
  text = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(text)
    ? text.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, line)
    : `${text.replace(/\n*$/, '\n')}${line}\n`;
  writeFileSync(FILE, text);
  console.log(`Saved the local webhook secret to ${FILE}. If "npm run dev" was already running, restart it.\n`);
}

console.log(`Forwarding Stripe test events to http://localhost:${PORT}/api/stripe/webhook (Ctrl+C to stop)\n`);
const child = spawn(
  stripeBin,
  ['listen', '--api-key', key, '--events', EVENTS, '--forward-to', `localhost:${PORT}/api/stripe/webhook`],
  { stdio: 'inherit' },
);
child.on('exit', (code) => process.exit(code ?? 0));
