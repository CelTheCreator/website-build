import { Hono } from 'hono';
import type { Env } from './env';
import { canonicalHost, noStore, requireHttps, securityHeaders } from './lib/http';
import { runBackupIfDue } from './lib/backup';
import { notifyIfNewlyPaid } from './lib/notify';
import { sweepStalePending } from './lib/orders';
import { runAutoResetIfDue } from './lib/store';
import { getStripe } from './lib/stripe';
import { adminRoutes } from './routes/admin';
import { checkoutRoutes } from './routes/checkout';
import { publicRoutes } from './routes/public';
import { contentRoutes } from './routes/reviews';
import { webhookRoutes } from './routes/webhook';

export const app = new Hono<{ Bindings: Env }>();

app.use('*', canonicalHost, requireHttps, securityHeaders);
app.use('/api/*', noStore);
app.use('/admin/api/*', noStore);

app.route('/', publicRoutes);
app.route('/', contentRoutes);
app.route('/', checkoutRoutes);
app.route('/', webhookRoutes);
app.route('/', adminRoutes);

app.onError((err, c) => {
  console.error('Unhandled error', err);
  return c.json({ error: 'Something went wrong on our end. Please try again in a minute.' }, 500);
});

// Anything else routed to the Worker falls back to the static 404 page.
app.notFound((c) => c.req.path.startsWith('/api/')
  ? c.json({ error: 'Not found' }, 404)
  : c.env.ASSETS.fetch(new URL('/404.html', c.req.url)).then(
  (r) => new Response(r.body, { status: 404, headers: r.headers }),
));

export default {
  fetch: app.fetch,
  /**
   * Runs every 15 minutes (see "triggers" in wrangler.jsonc). Each job is
   * independent, so one failing can't stop the others.
   */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const job = async (name: string, fn: () => Promise<unknown>) => {
      try {
        const result = await fn();
        if (result) console.log(`${name}:`, JSON.stringify(result));
      } catch (e) {
        console.error(`${name} failed`, e);
      }
    };
    ctx.waitUntil(
      (async () => {
        await job('Automatic weekly reset', () => runAutoResetIfDue(env.DB));
        if (env.STRIPE_SECRET_KEY) {
          await job('Checkout cleanup', async () => {
            const r = await sweepStalePending(env.DB, getStripe(env), Date.now(), (result, id) => notifyIfNewlyPaid(env, result, id));
            return r.released || r.finalized ? r : null;
          });
        }
        await job('Weekly backup', () => runBackupIfDue(env.DB, env.BACKUPS));
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
