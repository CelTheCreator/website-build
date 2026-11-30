export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  BACKUPS: R2Bucket;
  ASSETS: Fetcher;
  EMAIL_FROM: string;
  // Secrets (npx wrangler secret put NAME)
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  ADMIN_PASSWORD_HASH: string;
  RESEND_API_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      IMAGES: R2Bucket;
      BACKUPS: R2Bucket;
      ASSETS: Fetcher;
      EMAIL_FROM: string;
      STRIPE_SECRET_KEY: string;
      STRIPE_WEBHOOK_SECRET: string;
      ADMIN_PASSWORD_HASH: string;
      RESEND_API_KEY?: string;
      VAPID_PUBLIC_KEY?: string;
      VAPID_PRIVATE_KEY?: string;
      VAPID_SUBJECT?: string;
      TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
    }
  }
}
