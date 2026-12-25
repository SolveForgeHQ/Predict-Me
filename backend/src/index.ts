import { Hono } from 'hono';
import { cors } from 'hono/cors';
import markets from './routes/markets';
import auth from './routes/auth';
import usersRoute from './routes/users';
import { leaderboardRouter, statsRouter } from './routes/leaderboard';
import { profileRouter } from './routes/profile';
import { feedRouter } from './routes/feed';
import { runSonicIndexer } from './indexer/sonic';
import { runAvalancheIndexer } from './indexer/avalanche';
import { runStellarIndexer } from './indexer/stellar';
import questsRoute from './routes/quests';
import spinRoute from './routes/spin';
import spinRouter from './routes/spin';
import { SlidingWindowRateLimiter } from './lib/cache';

interface EnvBindings {
  ENVIRONMENT?:               string;
  FRONTEND_ORIGIN?:           string;
  JWT_SECRET:                 string;
  DB?:                        D1Database;
  SONIC_RPC_URL?:             string;
  SONIC_CONTRACT_ADDRESS?:    string;
  SONIC_START_BLOCK?:         string;
  AVALANCHE_RPC_URL?:         string;
  AVALANCHE_CONTRACT_ADDRESS?: string;
  AVALANCHE_START_BLOCK?:     string;
  STELLAR_RPC_URL?:           string;
  SOROBAN_RPC_URL?:           string;
  STELLAR_CONTRACT_ID?:       string;
  MARKET_CONTRACT_ID?:        string;
  STELLAR_START_LEDGER?:      string;
}

const app = new Hono<{ Bindings: EnvBindings }>();

// ── CORS ─────────────────────────────────────────────────────
// credentials: true so the HttpOnly session cookie is sent cross-origin.
// origin is strictly restricted to origins in FRONTEND_ORIGIN — never wildcard.
app.use('*', cors({
  origin: (origin, c) => {
    const allowed = (c.env?.FRONTEND_ORIGIN ?? 'http://localhost:3000')
      .split(',')
      .map((o: string) => o.trim())
      .filter((o: string) => Boolean(o) && o !== '*');
    return origin && allowed.includes(origin) ? origin : null;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'],
  allowHeaders: ['Content-Type'],
  credentials: true,
}));

// ── Rate limiting ────────────────────────────────────────────
// Bounded sliding-window rate limiters per IP.
// Stricter limit on POST /auth/login (5 req/min); general limit on public routes (120 req/min).
const LOGIN_LIMIT = 5;
const LOGIN_WINDOW_MS = 60_000;
const SPIN_LIMIT = 20;
const SPIN_WINDOW_MS = 60_000;
const PUBLIC_LIMIT = 120;
const PUBLIC_WINDOW_MS = 60_000;

const loginAttempts = new SlidingWindowRateLimiter(LOGIN_LIMIT, LOGIN_WINDOW_MS, 2000);
const spinRequests = new SlidingWindowRateLimiter(SPIN_LIMIT, SPIN_WINDOW_MS, 2000);
const publicRequests = new SlidingWindowRateLimiter(PUBLIC_LIMIT, PUBLIC_WINDOW_MS, 5000);

export function clearRateLimiters(): void {
  loginAttempts.clear();
  spinRequests.clear();
  publicRequests.clear();
}

function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  return (
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0].trim() ??
    'unknown'
  );
}

app.use('/auth/login', async (c, next) => {
  if (c.req.method !== 'POST') return next();

  const decision = loginAttempts.check(getClientIp(c));
  if (!decision.allowed) {
    c.header('Retry-After', String(decision.retryAfterSec));
    return c.json(
      { error: 'Too many login attempts. Please wait a minute and try again.' },
      429,
    );
  }

  return next();
});

app.use('/spin/*', async (c, next) => {
  if (c.req.method === 'OPTIONS') return next();
  const decision = spinRequests.check(getClientIp(c));
  if (!decision.allowed) {
    c.header('Retry-After', String(decision.retryAfterSec));
    return c.json(
      { error: 'Too many spin requests. Please wait a minute and try again.' },
      429,
    );
  }
  return next();
});

for (const prefix of ['/markets/*', '/leaderboard/*', '/stats/*', '/profile/*', '/feed/*', '/quests/*']) {
  app.use(prefix, async (c, next) => {
    if (c.req.method === 'OPTIONS') return next();
    const decision = publicRequests.check(getClientIp(c));
    if (!decision.allowed) {
      c.header('Retry-After', String(decision.retryAfterSec));
      return c.json(
        { error: 'Rate limit exceeded. Please slow down and try again shortly.' },
        429,
      );
    }
    return next();
  });
}

// ── Health ───────────────────────────────────────────────────
app.get('/health', (c) => c.text('OK'));

// ── Debug: event counts (development only) ───────────────────
app.get('/debug/events', async (c) => {
  if (c.env?.ENVIRONMENT !== 'development') {
    return c.json({ error: 'Not found' }, 404);
  }
  if (!c.env?.DB) return c.json({ error: 'no DB' }, 500);
  const rows = await (c.env.DB as D1Database)
    .prepare('SELECT event_name, COUNT(*) as count FROM chain_events GROUP BY event_name ORDER BY count DESC')
    .all();
  const state = await (c.env.DB as D1Database)
    .prepare('SELECT * FROM indexer_state')
    .all();
  return c.json({ events: rows.results, indexer_state: state.results });
});

// ── Routes ───────────────────────────────────────────────────
app.route('/markets', markets);
app.route('/auth', auth);
app.route('/users', usersRoute);   // all /users/* require a valid session
app.route('/leaderboard', leaderboardRouter);
app.route('/stats', statsRouter);
app.route('/profile', profileRouter);
app.route('/feed', feedRouter);
app.route('/quests', questsRoute);
app.route('/spin', spinRoute);
app.route('/spin', spinRouter);

// ── Cron handler — Cloudflare Scheduled Worker ───────────────
// Triggered every minute via the schedule in wrangler.toml.
// Also callable directly from tests via `scheduled(event, env, ctx)`.
// Subrequest budget: Workers Free plan allows max 50 subrequests per run.
// Split caps across all 3 chains in parallel:
//   - Sonic:     4 ranges of 1,000 blocks = 4,000 blocks/run (1 getBlockNumber + 4 getLogs + <=4 getBlock = ~9 subrequests)
//   - Avalanche: 15 ranges of 100 blocks  = 1,500 blocks/run (1 getBlockNumber + 15 getLogs + <=5 getBlock = ~21 subrequests)
//   - Stellar:   5 pages of 50 events     = 250 events/run   (1 getHealth + <=5 getEvents = ~6 subrequests)
// Total combined subrequests <= ~36, leaving >=14 subrequests headroom for D1 and market_cache fallbacks.
const scheduled: ExportedHandlerScheduledHandler<EnvBindings> = async (_event, env, _ctx) => {
  if (!env.DB) {
    console.warn('[cron] D1 binding not available — skipping indexer');
    return;
  }

  // Run all three indexers in parallel with explicit per-run caps
  const [sonicResult, avalancheResult, stellarResult] = await Promise.allSettled([
    runSonicIndexer({
      DB:                     env.DB,
      SONIC_RPC_URL:          env.SONIC_RPC_URL,
      SONIC_CONTRACT_ADDRESS: env.SONIC_CONTRACT_ADDRESS,
      SONIC_START_BLOCK:      env.SONIC_START_BLOCK,
      maxRanges:              4,
    }),
    runAvalancheIndexer({
      DB:                        env.DB,
      AVALANCHE_RPC_URL:         env.AVALANCHE_RPC_URL,
      AVALANCHE_CONTRACT_ADDRESS:env.AVALANCHE_CONTRACT_ADDRESS,
      AVALANCHE_START_BLOCK:     env.AVALANCHE_START_BLOCK,
      maxRanges:                 15,
    }),
    runStellarIndexer({
      DB:                   env.DB,
      STELLAR_RPC_URL:      env.STELLAR_RPC_URL,
      SOROBAN_RPC_URL:      env.SOROBAN_RPC_URL,
      STELLAR_CONTRACT_ID:  env.STELLAR_CONTRACT_ID,
      MARKET_CONTRACT_ID:   env.MARKET_CONTRACT_ID,
      STELLAR_START_LEDGER: env.STELLAR_START_LEDGER,
      maxPages:             5,
    }),
  ]);

  if (sonicResult.status === 'fulfilled') {
    const r = sonicResult.value;
    if (!r.skipped) console.log(`[sonic-indexer] ranges=${r.rangesProcessed} decoded=${r.logsDecoded} inserted=${r.rowsInserted} blocks=${r.fromBlock}→${r.toBlock}`);
  } else {
    console.error('[sonic-indexer] error:', sonicResult.reason);
  }

  if (avalancheResult.status === 'fulfilled') {
    const r = avalancheResult.value;
    if (!r.skipped) console.log(`[avalanche-indexer] ranges=${r.rangesProcessed} decoded=${r.logsDecoded} inserted=${r.rowsInserted} blocks=${r.fromBlock}→${r.toBlock}`);
  } else {
    console.error('[avalanche-indexer] error:', avalancheResult.reason);
  }

  if (stellarResult.status === 'fulfilled') {
    const r = stellarResult.value;
    if (!r.skipped) console.log(`[stellar-indexer] pages=${r.pagesProcessed} decoded=${r.eventsDecoded} inserted=${r.rowsInserted} ledgers=${r.fromLedger}→${r.toLedger}`);
  } else {
    console.error('[stellar-indexer] error:', stellarResult.reason);
  }
};

app.get('/__scheduled', async (c) => {
  if (c.env?.ENVIRONMENT !== 'development') {
    return c.json({ error: 'Not found' }, 404);
  }
  await scheduled({ cron: c.req.query('cron') ?? '* * * * *' } as any, c.env, {} as any);
  return c.text('Ran scheduled event');
});

export { app };

export default {
  fetch: app.fetch,
  scheduled,
};
