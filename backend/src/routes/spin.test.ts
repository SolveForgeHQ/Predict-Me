/**
 * routes/spin.test.ts
 *
 * Route-level tests for /spin/config, /spin/status, and POST /spin.
 * Uses an in-memory mock D1 and a fake JWT session.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { spinRouter, clearSpinRateLimiter } from './spin';
import { MIN_QUEST_STAKE } from '../stats/quests';

const CHAIN = 'avalanche';
const WALLET = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER  = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MIN_STAKE = MIN_QUEST_STAKE[CHAIN];
const DUST = MIN_STAKE - 1n;

// ── Mock D1 ───────────────────────────────────────────────────────────────────

interface SpinRow {
  id: number; wallet: string; chain: string;
  spin_date: string; points: number; created_at: number;
}
interface EventRow { chain: string; wallet: string; event_name: string; amount: string; }
interface SessionRow { jti: string; wallet_address: string; expires_at: number; }

class MockD1 {
  spinRows: SpinRow[] = [];
  eventRows: EventRow[] = [];
  sessions: SessionRow[] = [];
  private nextId = 1;

  asD1(): D1Database {
    const self = this;
    return {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => self.runRun(sql, args),
          first: async () => self.runFirst(sql, args),
          all: async () => ({ results: [] }),
        }),
      }),
    } as unknown as D1Database;
  }

  private runFirst(sql: string, args: unknown[]): Record<string, unknown> | null {
    if (sql.includes('spin_results') && sql.includes('SELECT id')) {
      const [wallet, chain, spinDate] = args as [string, string, string];
      return (this.spinRows.find(
        (r) => r.wallet === wallet && r.chain === chain && r.spin_date === spinDate
      ) as unknown as Record<string, unknown>) ?? null;
    }
    if (sql.includes('chain_events') && sql.includes('SharesBought')) {
      const [chain, wallet] = args as [string, string];
      const minStake = BigInt(args[2] as string);
      const hit = this.eventRows.find(
        (e) =>
          e.chain === chain &&
          e.wallet === wallet &&
          e.event_name === 'SharesBought' &&
          BigInt(e.amount) >= minStake
      );
      return hit ? { '1': 1 } : null;
    }
    if (sql.includes('FROM sessions WHERE jti')) {
      // requireAuth: SELECT wallet_address, expires_at FROM sessions WHERE jti = ?
      const jti = args[0] as string;
      const session = this.sessions.find((s) => s.jti === jti);
      return session ? { wallet_address: session.wallet_address, expires_at: session.expires_at } : null;
    }
    if (sql.includes('SUM(points)')) {
      return { total: 0 };
    }
    return null;
  }

  private runRun(sql: string, args: unknown[]): { meta: { changes: number } } {
    if (sql.includes('INSERT OR IGNORE INTO spin_results')) {
      const [wallet, chain, spinDate, points, createdAt] = args as [string, string, string, number, number];
      const exists = this.spinRows.some(
        (r) => r.wallet === wallet && r.chain === chain && r.spin_date === spinDate
      );
      if (exists) return { meta: { changes: 0 } };
      this.spinRows.push({ id: this.nextId++, wallet, chain, spin_date: spinDate, points, created_at: createdAt });
      return { meta: { changes: 1 } };
    }
    return { meta: { changes: 0 } };
  }
}

// ── JWT session stub ──────────────────────────────────────────────────────────
// requireAuth reads the session cookie, verifies the JWT, and checks D1 sessions.
// In tests we provide a real JWT signed with the test secret and a matching DB session row.

import { sign } from 'hono/jwt';

const JWT_SECRET = 'test-secret-that-is-32-chars-long!!';
const FAR_FUTURE = Math.floor(Date.now() / 1000) + 86400;

/** Creates a signed JWT cookie string for the given wallet. */
async function makeSessionCookie(wallet: string): Promise<{ cookie: string; jti: string }> {
  const jti = `test-jti-${wallet.slice(2, 10)}`;
  const token = await sign(
    { sub: wallet, iat: Math.floor(Date.now() / 1000), exp: FAR_FUTURE, jti, sig: 'testsig' },
    JWT_SECRET,
  );
  return { cookie: `session=${token}`, jti };
}

function createApp(db: MockD1, sessionWallet: string | null = WALLET) {
  // Pre-seed session row in mock DB
  if (sessionWallet !== null) {
    const jti = `test-jti-${sessionWallet.slice(2, 10)}`;
    db.sessions.push({ wallet_address: sessionWallet, expires_at: FAR_FUTURE, jti });
  }

  const app = new Hono<{ Bindings: { DB?: D1Database; JWT_SECRET?: string } }>();
  app.use('*', async (c, next) => {
    (c.env as any) = { DB: db.asD1(), JWT_SECRET };
    await next();
  });
  app.route('/spin', spinRouter);
  return { app, db, sessionWallet };
}

async function requestWithAuth(
  app: Hono<any>,
  url: string,
  wallet: string | null = WALLET,
  init: RequestInit = {},
): Promise<Response> {
  if (wallet === null) {
    return app.request(url, init);
  }
  const { cookie } = await makeSessionCookie(wallet);
  return app.request(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> ?? {}), Cookie: cookie },
  });
}

// App that simulates "no session" (requireAuth will reject)
function createNoAuthApp(db: MockD1) {
  const app = new Hono<{ Bindings: { DB?: D1Database; JWT_SECRET?: string } }>();
  app.use('*', async (c, next) => {
    (c.env as any) = { DB: db.asD1(), JWT_SECRET };
    await next();
  });
  app.route('/spin', spinRouter);
  return app;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GET /spin/config', () => {
  it('returns slot list with 20 total slots', async () => {
    const { app } = createApp(new MockD1());
    const res = await app.request('/spin/config');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.total_slots).toBe(20);
    expect(body.prizes).toHaveLength(20);
    expect(body.slots).toHaveLength(5);
    expect(body.note).toContain('no cash value');
  });

  it('prizes array sums to 375 total points', async () => {
    const { app } = createApp(new MockD1());
    const res = await app.request('/spin/config');
    const body = (await res.json()) as any;
    const sum = (body.prizes as number[]).reduce((a: number, b: number) => a + b, 0);
    expect(sum).toBe(375);
  });

  it('does not require authentication', async () => {
    const app = createNoAuthApp(new MockD1());
    const res = await app.request('/spin/config');
    expect(res.status).toBe(200);
  });
});

describe('GET /spin/status', () => {
  beforeEach(() => clearSpinRateLimiter());

  it('returns 400 for missing chain', async () => {
    const { app } = createApp(new MockD1());
    const res = await requestWithAuth(app, '/spin/status');
    expect(res.status).toBe(400);
  });

  it('returns 400 for unknown chain', async () => {
    const { app } = createApp(new MockD1());
    const res = await requestWithAuth(app, '/spin/status?chain=solana');
    expect(res.status).toBe(400);
  });

  it('returns eligible=false when wallet has no qualifying bet', async () => {
    const db = new MockD1();
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin/status?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.eligible).toBe(false);
    expect(body.already_spun).toBe(false);
    expect(body.reason).toContain('qualifying bet');
    expect(body.result).toBeNull();
    expect(body.next_spin_at).toBeTruthy();
  });

  it('returns eligible=true, already_spun=false when wallet has a qualifying bet and has not spun', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin/status?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.eligible).toBe(true);
    expect(body.already_spun).toBe(false);
    expect(body.result).toBeNull();
  });

  it('returns already_spun=true with result when wallet already spun today', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const today = new Date().toISOString().slice(0, 10);
    db.spinRows.push({ id: 1, wallet: WALLET, chain: CHAIN, spin_date: today, points: 25, created_at: 1_000_000 });
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin/status?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.eligible).toBe(true);
    expect(body.already_spun).toBe(true);
    expect(body.result).not.toBeNull();
    expect(body.result.points).toBe(25);
  });

  it('returns 401 when no session cookie is present', async () => {
    const app = createNoAuthApp(new MockD1());
    const res = await app.request(`/spin/status?chain=${CHAIN}`);
    expect(res.status).toBe(401);
  });
});

describe('POST /spin', () => {
  beforeEach(() => clearSpinRateLimiter());

  it('returns 400 for missing chain', async () => {
    const { app } = createApp(new MockD1());
    const res = await requestWithAuth(app, '/spin', WALLET, { method: 'POST' });
    expect(res.status).toBe(400);
  });

  it('returns 403 when wallet has no qualifying bet', async () => {
    const db = new MockD1();
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.eligible).toBe(false);
  });

  it('returns 403 when wallet has only dust bets', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: DUST.toString() });
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    expect(res.status).toBe(403);
  });

  it('performs a spin and returns a valid prize', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const { app } = createApp(db);
    const res = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.already_spun).toBe(false);
    expect(body.result).not.toBeNull();
    expect([5, 10, 25, 50, 100]).toContain(body.result.points);
    expect(body.next_spin_at).toBeTruthy();
    expect(db.spinRows).toHaveLength(1);
  });

  it('returns already_spun=true on a second spin the same day, same prize', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const { app } = createApp(db);

    const res1 = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    const body1 = (await res1.json()) as any;
    expect(body1.already_spun).toBe(false);
    const firstPrize = body1.result.points;

    clearSpinRateLimiter();
    const res2 = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as any;
    expect(body2.already_spun).toBe(true);
    expect(body2.result.points).toBe(firstPrize);
    expect(db.spinRows).toHaveLength(1);
  });

  it('allows spin on the next UTC day', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    db.spinRows.push({ id: 1, wallet: WALLET, chain: CHAIN, spin_date: yesterday, points: 10, created_at: 1 });
    const { app } = createApp(db);

    const res = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.already_spun).toBe(false);
    expect(db.spinRows).toHaveLength(2);
  });

  it('returns 401 when no session', async () => {
    const app = createNoAuthApp(new MockD1());
    const res = await app.request(`/spin?chain=${CHAIN}`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('wallet comes from session, not request body', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const { app } = createApp(db, WALLET);
    const res = await requestWithAuth(app, `/spin?chain=${CHAIN}`, WALLET, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet: OTHER }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.already_spun).toBe(false);
    expect(db.spinRows[0].wallet).toBe(WALLET);
  });

  it('concurrent spins: only one row inserted, both get same prize', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    const { app } = createApp(db);
    clearSpinRateLimiter();

    const cookie = (await makeSessionCookie(WALLET)).cookie;
    const [res1, res2] = await Promise.all([
      app.request(`/spin?chain=${CHAIN}`, { method: 'POST', headers: { Cookie: cookie } }),
      app.request(`/spin?chain=${CHAIN}`, { method: 'POST', headers: { Cookie: cookie } }),
    ]);

    const [b1, b2] = await Promise.all([res1.json() as any, res2.json() as any]);
    expect(db.spinRows).toHaveLength(1);
    expect(b1.result.points).toBe(b2.result.points);
    expect([b1.already_spun, b2.already_spun]).toContain(false);
  });
});
