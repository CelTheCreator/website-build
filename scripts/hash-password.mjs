#!/usr/bin/env node
// Prints a hash for the STARTING admin password. Use it for the Cloudflare secret:
//   npm run hash-password            (copy the line it prints)
//   npx wrangler secret put ADMIN_PASSWORD_HASH   (paste it)
import { askNewPassword, hashPassword } from './password-lib.mjs';

const password = await askNewPassword();
console.log('\nYour password hash (this is safe to paste into Cloudflare, it is NOT the password):\n');
console.log(await hashPassword(password));
