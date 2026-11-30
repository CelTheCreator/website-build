#!/usr/bin/env node
// Creates the key pair for "new order" push notifications (Web Push / VAPID).
//   npm run vapid-keys                → prints both keys and the commands to store them
//   npm run vapid-keys -- --dev-vars  → also saves them into .dev.vars for local testing
// Create them ONCE for the live site. New keys sign everyone out of notifications
// (each phone would have to turn notifications on again).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const publicKey = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
const privateKey = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;

if (process.argv.includes('--dev-vars')) {
  let text = existsSync('.dev.vars') ? readFileSync('.dev.vars', 'utf8') : '';
  for (const [k, v] of [['VAPID_PUBLIC_KEY', publicKey], ['VAPID_PRIVATE_KEY', privateKey]]) {
    text = new RegExp(`^${k}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`) : `${text.replace(/\n*$/, '\n')}${k}=${v}\n`;
  }
  writeFileSync('.dev.vars', text.replace(/^\n/, ''), { mode: 0o600 });
  console.log('Saved VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to .dev.vars (restart npm run dev).');
} else {
  console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
  console.log('\nStore them on the live site (paste each value when asked):');
  console.log('  npx wrangler secret put VAPID_PUBLIC_KEY');
  console.log('  npx wrangler secret put VAPID_PRIVATE_KEY');
  console.log('\nKeep the private key secret (password manager). Don’t commit it.');
}
