import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            STRIPE_SECRET_KEY: 'sk_test_dummy',
            STRIPE_WEBHOOK_SECRET: 'whsec_test_dummy',
            // Test-only hash of the password 'test-password-123' (50,000 iterations)
            ADMIN_PASSWORD_HASH: 'pbkdf2$50000$JcBmD2oPB56B/Ra1J/Sb7A==$djiylU9KAVXOvZ3MrI3NNG5OzDHod4UOh3jmd0T2GcY=',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  };
});
