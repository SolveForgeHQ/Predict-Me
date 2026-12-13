/**
 * Security hardening tests covering:
 * 1. Fail-closed JWT_SECRET validation + HttpOnly; Secure; SameSite=None cookie
 * 2. Gating /debug/events and /__scheduled behind ENVIRONMENT === "development"
 * 3. Session persistence, logout deletion, and requireAuth revocation/expiry checks
 * 4. Wallet-scoped chain_events queries (no full-chain scan) in quests & profile
 * 5. Per-IP rate limiting (public routes + stricter /auth/login)
 * 6. Strict avatar URL validation (new URL(), https-only, no credentials, max length)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { Keypair } from '@stellar/stellar-sdk';
import auth from './auth';
import usersRoute from './users';
import { questsRouter, clearQuestCache } from './quests';
import { profileRouter, clearProfileCache } from './profile';
import { app as rootApp, clearRateLimiters } from '../index';

const VALID_SECRET = 'a'.repeat(32);

interface SessionRow {
  jti: string;
  wallet_address: string;
  issued_at: number;
  expires_at: number;
}

interface UserRow {
  wallet_address: string;
  handle: string | null;
  avatar: string | null;
  version: number;
}

class SecurityMockD1 {
  sessions = new Map<string, SessionRow>();
  users = new Map<string, UserRow>();
  queries: { sql: string; args: unknown[] }[] = [];

  events: {
    chain: string; tx_hash: string; log_index: number; block_number: number;
    block_time: number; event_name: string; market_id: string;
    wallet: string | null; outcome_index: string | null; amount: string | null;
  }[] = [];

  markets: {
    chain: string; market_id: string; question: string; outcomes: string;
    status: string; resolved_outcome_index: number | null; end_time: number;
  }[] = [];

  asD1(): D1Database {
    const self = this;
    return {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => self.runFirst(sql, args),
          all: async () => ({ results: self.runAll(sql, args) }),
          raw: async () => self.runRaw(sql, args),
          run: async () => self.runExec(sql, args),
        }),
        all: async () => ({ results: self.runAll(sql, []) }),
        raw: async () => self.runRaw(sql, []),
      }),
    } as unknown as D1Database;
  }

  private runRaw(sql: string, args: unknown[]): unknown[][] {
    this.queries.push({ sql, args });
    if (sql.includes('from "users"')) {
      const wallet = args[0] as string;
      const row = this.users.get(wallet);
      return row ? [[row.wallet_address, row.handle, row.avatar, row.version]] : [];
    }
    return [];
  }

  private runFirst(sql: string, args: unknown[]): Record<string, unknown> | null {
    this.queries.push({ sql, args });
    if (sql.includes('FROM sessions WHERE jti = ?')) {
      const jti = args[0] as string;
      const row = this.sessions.get(jti);
      if (!row) return null;
      if (sql.includes('expires_at > ?') && row.expires_at <= (args[1] as number)) {
        return null;
      }
      return { ...row };
    }
    return null;
  }

  private runAll(sql: string, args: unknown[]): Record<string, unknown>[] {
    this.queries.push({ sql, args });
    if (sql.includes('FROM users WHERE wallet_address = ?') || sql.includes('from "users"')) {
      const wallet = args[0] as string;
      const row = this.users.get(wallet);
      return row ? [{ ...row }] : [];
    }
    if (sql.includes('SELECT DISTINCT market_id') && sql.includes('FROM chain_events')) {
      const chain = args[0] as string;
      const wallets = args.slice(1) as string[];
      const seen = new Set<string>();
      for (const e of this.events) {
        if (e.chain === chain && e.wallet && wallets.includes(e.wallet)) {
          seen.add(e.market_id);
        }
      }
      return [...seen].map((market_id) => ({ market_id }));
    }
    if (sql.includes('FROM chain_events')) {
      const chain = args[0] as string;
      const marketFilter = sql.includes('market_id IN') ? (args.slice(1) as string[]) : null;
      return this.events
        .filter((e) => e.chain === chain && (!marketFilter || marketFilter.includes(e.market_id)))
        .map((e) => ({
          chain: e.chain,
          txHash: e.tx_hash,
          logIndex: e.log_index,
          blockNumber: e.block_number,
          blockTime: e.block_time,
          eventName: e.event_name,
          marketId: e.market_id,
          wallet: e.wallet,
          outcomeIndex: e.outcome_index,
          amount: e.amount,
        }));
    }
    if (sql.includes('FROM market_cache')) {
      const chain = args[0] as string;
      const marketFilter = sql.includes('market_id IN') ? (args.slice(1) as string[]) : null;
      return this.markets
        .filter((m) => m.chain === chain && (!marketFilter || marketFilter.includes(m.market_id)))
        .map((m) => ({ ...m }));
    }
    if (sql.includes('FROM quest_awards')) {
      return [];
    }
    if (sql.includes('GROUP BY event_name')) {
      return [{ event_name: 'SharesBought', count: this.events.length }];
    }
    if (sql.includes('FROM indexer_state')) {
      return [{ chain: 'avalanche', last_block: 100 }];
    }
    return [];
  }

  private runExec(sql: string, args: unknown[]): { meta: { changes: number; rows_written: number } } {
    this.queries.push({ sql, args });
    if (sql.includes('INSERT OR IGNORE INTO sessions')) {
      const [jti, wallet_address, issued_at, expires_at] = args as [string, string, number, number];
      if (!this.sessions.has(jti)) {
        this.sessions.set(jti, { jti, wallet_address, issued_at, expires_at });
        return { meta: { changes: 1, rows_written: 1 } };
      }
      return { meta: { changes: 0, rows_written: 0 } };
    }
    if (sql.includes('DELETE FROM sessions WHERE jti = ?')) {
      const deleted = this.sessions.delete(args[0] as string) ? 1 : 0;
      return { meta: { changes: deleted, rows_written: deleted } };
    }
    if (sql.includes('INSERT OR IGNORE INTO users')) {
      const wallet = args[0] as string;
      if (!this.users.has(wallet)) {
        this.users.set(wallet, { wallet_address: wallet, handle: null, avatar: null, version: 0 });
        return { meta: { changes: 1, rows_written: 1 } };
      }
      return { meta: { changes: 0, rows_written: 0 } };
    }
    if (sql.includes('UPDATE users')) {
      // args: [...setValues, address, String(version)]
      const version = Number(args[args.length - 1]);
      const wallet = args[args.length - 2] as string;
      const existing = this.users.get(wallet);
      if (!existing || existing.version !== version) {
        return { meta: { changes: 0, rows_written: 0 } };
      }
      const setVals = args.slice(0, args.length - 2);
      let idx = 0;
      if (sql.includes('handle = ?')) existing.handle = setVals[idx++] as string | null;
      if (sql.includes('avatar = ?')) existing.avatar = setVals[idx++] as string | null;
      existing.version += 1;
      return { meta: { changes: 1, rows_written: 1 } };
    }
    return { meta: { changes: 0, rows_written: 0 } };
  }
}

function buildAuthApp(env: { JWT_SECRET?: string; DB?: D1Database }) {
  const app = new Hono<{ Bindings: { JWT_SECRET?: string; DB?: D1Database } }>();
  app.use('*', async (c, next) => {
    (c.env as any) = env;
    await next();
  });
  app.route('/auth', auth);
  app.route('/users', usersRoute);
  return app;
}

function signLoginPayload(kp: Keypair) {
  const address = kp.publicKey();
  const message = JSON.stringify({
    address,
    timestamp: Date.now(),
    nonce: Math.random().toString(16).slice(2),
  });
  const sigBytes = kp.sign(Buffer.from(message, 'utf8'));
  const signedMessage = Buffer.from(sigBytes).toString('base64');
  return { address, message, signedMessage };
}

function extractSessionCookieValue(setCookie: string | null): string {
  const match = (setCookie ?? '').match(/session=([^;]+)/);
  if (!match) throw new Error(`Missing session cookie in Set-Cookie: ${setCookie}`);
  return match[1];
}

// ── 1 & 3. JWT_SECRET fail-closed, cookie flags, session revocation ──────────

describe('Auth & JWT hardening', () => {
  it('fails closed with 500 when JWT_SECRET is missing or < 32 chars', async () => {
    const db = new SecurityMockD1();
    const kp = Keypair.random();
    const loginBody = signLoginPayload(kp);

    for (const secret of [undefined, '', 'dev-secret-change-me', 'short-secret-31-characters-only']) {
      const app = buildAuthApp({ JWT_SECRET: secret, DB: db.asD1() });

      const loginRes = await app.request('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(loginBody),
      });
      expect(loginRes.status).toBe(500);

      const meRes = await app.request('/auth/me');
      expect(meRes.status).toBe(500);

      const logoutRes = await app.request('/auth/logout', { method: 'POST' });
      expect(logoutRes.status).toBe(500);

      const userRes = await app.request('/users/me', {
        headers: { Cookie: 'session=anything' },
      });
      expect(userRes.status).toBe(500);
    }
  });

  it('sets HttpOnly, Secure, SameSite=None cookie on login and deletes D1 session on logout', async () => {
    const db = new SecurityMockD1();
    const app = buildAuthApp({ JWT_SECRET: VALID_SECRET, DB: db.asD1() });
    const kp = Keypair.random();
    const loginBody = signLoginPayload(kp);

    const loginRes = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(loginBody),
    });
    expect(loginRes.status).toBe(200);

    const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=None');
    expect(db.sessions.size).toBe(1);

    const token = extractSessionCookieValue(setCookie);

    // Valid session accesses /auth/me and /users/me
    const meBefore = await app.request('/auth/me', { headers: { Cookie: `session=${token}` } });
    expect(meBefore.status).toBe(200);

    const usersBefore = await app.request('/users/me', { headers: { Cookie: `session=${token}` } });
    expect(usersBefore.status).toBe(200);

    // Logout removes the session row in D1 and clears cookie with matching attributes
    const logoutRes = await app.request('/auth/logout', {
      method: 'POST',
      headers: { Cookie: `session=${token}` },
    });
    expect(logoutRes.status).toBe(200);
    const logoutCookie = logoutRes.headers.get('Set-Cookie') ?? '';
    expect(logoutCookie).toContain('Max-Age=0');
    expect(logoutCookie).toContain('SameSite=None');
    expect(logoutCookie).toContain('Secure');
    expect(db.sessions.size).toBe(0);

    // Replaying the old JWT cookie after logout is rejected by both requireAuth and /auth/me
    const usersAfter = await app.request('/users/me', { headers: { Cookie: `session=${token}` } });
    expect(usersAfter.status).toBe(401);

    const meAfter = await app.request('/auth/me', { headers: { Cookie: `session=${token}` } });
    expect(meAfter.status).toBe(401);
  });

  it('rejects expired session row in D1 even when JWT signature is valid', async () => {
    const db = new SecurityMockD1();
    const app = buildAuthApp({ JWT_SECRET: VALID_SECRET, DB: db.asD1() });
    const kp = Keypair.random();
    const loginRes = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signLoginPayload(kp)),
    });
    const token = extractSessionCookieValue(loginRes.headers.get('Set-Cookie'));

    // Expire the session server-side in D1
    for (const row of db.sessions.values()) {
      row.expires_at = Math.floor(Date.now() / 1000) - 10;
    }

    const res = await app.request('/users/me', { headers: { Cookie: `session=${token}` } });
    expect(res.status).toBe(401);
  });
});

// ── 2. Gating /debug/events and /__scheduled ─────────────────────────────────

describe('Development-only route gating', () => {
  beforeEach(() => {
    clearRateLimiters();
  });

  it('returns 404 for /debug/events and /__scheduled when ENVIRONMENT is production or unset', async () => {
    const db = new SecurityMockD1();

    for (const envName of [undefined, 'production', 'staging']) {
      const resDebug = await rootApp.request('/debug/events', {}, {
        ENVIRONMENT: envName,
        JWT_SECRET: VALID_SECRET,
        DB: db.asD1(),
      } as any);
      expect(resDebug.status).toBe(404);

      const resSched = await rootApp.request('/__scheduled', {}, {
        ENVIRONMENT: envName,
        JWT_SECRET: VALID_SECRET,
        DB: db.asD1(),
      } as any);
      expect(resSched.status).toBe(404);
    }
  });

  it('allows /debug/events and /__scheduled when ENVIRONMENT === "development"', async () => {
    const db = new SecurityMockD1();

    const resDebug = await rootApp.request('/debug/events', {}, {
      ENVIRONMENT: 'development',
      JWT_SECRET: VALID_SECRET,
      DB: db.asD1(),
    } as any);
    expect(resDebug.status).toBe(200);

    const resSched = await rootApp.request('/__scheduled', {}, {
      ENVIRONMENT: 'development',
      JWT_SECRET: VALID_SECRET,
      AVALANCHE_CONTRACT_ADDRESS: '',
      SONIC_CONTRACT_ADDRESS: '',
      DB: db.asD1(),
    } as any);
    expect(resSched.status).toBe(200);
  });
});

// ── 4. Wallet-scoped chain_events queries ────────────────────────────────────

describe('Wallet-scoped queries in quests & profile', () => {
  const WALLET = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const UNKNOWN = '0xcccccccccccccccccccccccccccccccccccccccc';

  beforeEach(() => {
    clearQuestCache();
    clearProfileCache();
  });

  function seededDb() {
    const db = new SecurityMockD1();
    db.events = [
      // Market 1 — WALLET participated
      {
        chain: 'avalanche', tx_hash: '0x1', log_index: 0, block_number: 10, block_time: 1_700_000_000,
        event_name: 'MarketCreated', market_id: '1', wallet: null, outcome_index: null, amount: null,
      },
      {
        chain: 'avalanche', tx_hash: '0x2', log_index: 0, block_number: 11, block_time: 1_700_000_060,
        event_name: 'SharesBought', market_id: '1', wallet: WALLET, outcome_index: '0', amount: '10000000000000000',
      },
      // Market 99 — OTHER wallet only (should NEVER be queried for WALLET)
      {
        chain: 'avalanche', tx_hash: '0x3', log_index: 0, block_number: 12, block_time: 1_700_000_120,
        event_name: 'MarketCreated', market_id: '99', wallet: null, outcome_index: null, amount: null,
      },
      {
        chain: 'avalanche', tx_hash: '0x4', log_index: 0, block_number: 13, block_time: 1_700_000_180,
        event_name: 'SharesBought', market_id: '99', wallet: OTHER, outcome_index: '0', amount: '50000000000000000',
      },
    ];
    db.markets = [
      {
        chain: 'avalanche', market_id: '1', question: 'Q1', outcomes: '["YES","NO"]',
        status: 'open', resolved_outcome_index: null, end_time: 1_800_000_000,
      },
      {
        chain: 'avalanche', market_id: '99', question: 'Q99', outcomes: '["A","B","C"]',
        status: 'open', resolved_outcome_index: null, end_time: 1_800_000_000,
      },
    ];
    return db;
  }

  it('quests queries only touched market_ids and never scans full chain_events', async () => {
    const db = seededDb();
    const app = new Hono<{ Bindings: { DB?: D1Database } }>();
    app.use('*', async (c, next) => { (c.env as any) = { DB: db.asD1() }; await next(); });
    app.route('/quests', questsRouter);

    const res = await app.request(`/quests/${WALLET}?chain=avalanche`);
    expect(res.status).toBe(200);

    // Ensure every chain_events query either filtered by wallet or by market_id IN (...)
    const eventQueries = db.queries.filter((q) => q.sql.includes('chain_events'));
    expect(eventQueries.length).toBe(2);
    expect(eventQueries[0].sql).toContain('wallet');
    expect(eventQueries[1].sql).toContain('market_id IN');
    expect(eventQueries[1].args).toEqual(['avalanche', '1']);
  });

  it('profile skips second-stage queries completely for an unknown wallet', async () => {
    const db = seededDb();
    const app = new Hono<{ Bindings: { DB?: D1Database } }>();
    app.use('*', async (c, next) => { (c.env as any) = { DB: db.asD1() }; await next(); });
    app.route('/profile', profileRouter);

    const res = await app.request(`/profile/${UNKNOWN}?chain=avalanche`);
    expect(res.status).toBe(200);

    expect(db.queries).toHaveLength(1);
    expect(db.queries[0].sql).toContain('SELECT DISTINCT market_id');
    expect(db.queries[0].sql).toContain('wallet');
  });
});

// ── 5. Per-IP Rate Limiting ──────────────────────────────────────────────────

describe('Per-IP rate limiting', () => {
  beforeEach(() => {
    clearRateLimiters();
  });

  it('enforces strict limit (5/min) on POST /auth/login', async () => {
    const env = { JWT_SECRET: VALID_SECRET } as any;
    const headers = { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' };

    for (let i = 0; i < 5; i++) {
      const res = await rootApp.request('/auth/login', {
        method: 'POST',
        headers,
        body: '{}',
      }, env);
      expect(res.status).toBe(400); // passed rate limit, failed validation
    }

    const blocked = await rootApp.request('/auth/login', {
      method: 'POST',
      headers,
      body: '{}',
    }, env);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Different IP is still allowed
    const otherIp = await rootApp.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
      body: '{}',
    }, env);
    expect(otherIp.status).toBe(400);
  });

  it('enforces public route rate limit (120/min) on /quests and isolates IPs', async () => {
    const env = { JWT_SECRET: VALID_SECRET } as any;

    for (let i = 0; i < 120; i++) {
      const res = await rootApp.request('/quests?chain=avalanche', {
        headers: { 'cf-connecting-ip': '198.51.100.1' },
      }, env);
      expect(res.status).toBe(200);
    }

    const blocked = await rootApp.request('/quests?chain=avalanche', {
      headers: { 'cf-connecting-ip': '198.51.100.1' },
    }, env);
    expect(blocked.status).toBe(429);

    const otherIp = await rootApp.request('/quests?chain=avalanche', {
      headers: { 'cf-connecting-ip': '198.51.100.2' },
    }, env);
    expect(otherIp.status).toBe(200);
  });
});

// ── 6. Avatar URL Validation ─────────────────────────────────────────────────

describe('Avatar URL validation in PUT /users/me', () => {
  async function authedUserClient() {
    const db = new SecurityMockD1();
    const app = buildAuthApp({ JWT_SECRET: VALID_SECRET, DB: db.asD1() });
    const kp = Keypair.random();
    const loginRes = await app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signLoginPayload(kp)),
    });
    const token = extractSessionCookieValue(loginRes.headers.get('Set-Cookie'));
    await app.request('/users/me', { headers: { Cookie: `session=${token}` } });
    return { app, token };
  }

  it('accepts valid https:// avatar URLs and rejects http, credentials, malformed, and oversized URLs', async () => {
    const { app, token } = await authedUserClient();

    const badUrls = [
      'http://example.com/avatar.png',
      'javascript:alert(1)',
      'https://not a valid url',
      'https://user:pass@example.com/avatar.png',
      'https://user@example.com/avatar.png',
      `https://example.com/${'a'.repeat(500)}`,
    ];

    for (const avatar of badUrls) {
      const res = await app.request('/users/me', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `session=${token}`,
        },
        body: JSON.stringify({ version: 0, avatar }),
      });
      expect(res.status).toBe(400);
    }

    const okRes = await app.request('/users/me', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `session=${token}`,
      },
      body: JSON.stringify({ version: 0, avatar: 'https://cdn.example.com/u/avatar.png' }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { avatar: string };
    expect(body.avatar).toBe('https://cdn.example.com/u/avatar.png');
  });
});
