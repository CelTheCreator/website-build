// Shared by hash-password and reset-password. Same format as src/lib/password.ts:
//   pbkdf2$<iterations>$<salt base64>$<hash base64>
import { createInterface } from 'node:readline';

export const ITERATIONS = 50_000;

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  const b64 = (u) => Buffer.from(u).toString('base64');
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}

/** Asks for a password without showing it. If input is piped in, reads the first line. */
export async function askPassword(prompt) {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0];
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  rl._writeToOutput = (s) => {
    if (!muted) process.stdout.write(s);
  };
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

export async function askNewPassword() {
  const first = await askPassword('New admin password (at least 10 characters): ');
  if (!first || first.length < 10) {
    console.error('Too short. Please use at least 10 characters.');
    process.exit(1);
  }
  if (process.stdin.isTTY) {
    const again = await askPassword('Type it again: ');
    if (again !== first) {
      console.error("The two passwords didn't match. Nothing was changed.");
      process.exit(1);
    }
  }
  return first;
}
