#!/usr/bin/env node
// Locked out of /admin? Sets a new admin password directly in the live database,
// signs out every device, and clears the "too many tries" lock.
//   npm run reset-password             (live site; needs `npx wrangler login` first)
//   npm run reset-password -- --local  (your local dev copy)
import { execFileSync } from 'node:child_process';
import { askNewPassword, hashPassword } from './password-lib.mjs';

const local = process.argv.includes('--local');
const password = await askNewPassword();
const hash = await hashPassword(password);
if (!/^pbkdf2\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(hash)) throw new Error('Unexpected hash format');

const sql = [
  `INSERT INTO settings (key, value) VALUES ('admin_password_hash', '${hash}') ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  'DELETE FROM admin_sessions',
  'DELETE FROM login_attempts',
].join('; ');

console.log(`\nUpdating the ${local ? 'LOCAL' : 'LIVE'} database…`);
execFileSync('npx', ['wrangler', 'd1', 'execute', 'goldentwist-db', local ? '--local' : '--remote', '--command', sql], {
  stdio: ['ignore', 'ignore', 'inherit'],
});
console.log('Done. The new password works now, and every phone/computer has been signed out.');
