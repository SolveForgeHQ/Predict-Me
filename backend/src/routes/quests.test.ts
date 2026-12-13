/**
 * routes/quests.test.ts
 *
 * Route-level tests for the quests system. Uses an in-memory mock D1 that
 * faithfully implements:
 *   - chain_events SELECT (filtered by chain)
 *   - market_cache SELECT (filtered by chain)
 *   - quest_awards SELECT + INSERT OR IGNORE with the real UNIQUE constraint
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { questsRouter, clearQuestCache } from './quests';
import type { ChainEventInput } from '../stats/leaderboard';

const CHAIN = 'avalanche';
const WALLET = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MIN_STAKE = 10_000_000_000_000_000n; // 0.01 AVAX
const DUST = MIN_STAKE - 1n;

// ── Mock D1 ──────────────────────────────────────────────────────────────────

interface ChainEventRow {
  chain: string; tx_hash: string; log_index: number; block_number: number;
  block_time: number; event_name: string; market_id: string;
  wallet: string | null; outcome_index: string | null; amount: string | null;
}

interface MarketCacheRow {
  chain: string; market_id: string; outcomes: string; end_time: number;
}

interface QuestAwardRow {
  id: number; wallet: string; chain: string; quest_id: string;
  period_key: string; points: number; awarded_at: number;
}

class MockD1 {
  events: ChainEventRow[] = [];
  markets: MarketCacheRow[] = [];
  awards: QuestAwardRow[] = [];
  private nextAwardId = 1;

  constructor(events: ChainEventRow[] = [], markets: MarketCacheRow[] = []) {
    this.events = events;
    this.markets = markets;
  }

  asD1(): D1Database {
    const self = this;
    return {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => ({ results: self.runSelect(sql, args) }),
          run: async () => self.runRun(sql, args),
          first: async () => (self.runSelect(sql, args)[0] ?? null),
        }),
      }),
    } as unknown as D1Database;
  }

  private runSelect(sql: string, args: unknown[]): Record<string, unknown>[] {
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
        .sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index)
        .map((e) => ({
          chain: e.chain, txHash: e.tx_hash, logIndex: e.log_index,
          blockNumber: e.block_number, blockTime: e.block_time,
          eventName: e.event_name, marketId: e.market_id,
          wallet: e.wallet, outcomeIndex: e.outcome_index, amount: e.amount,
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
      const wallet = args[0] as string;
      const chain = args[1] as string;
      return this.awards
        .filter((a) => a.wallet === wallet && a.chain === chain)
        .map((a) => ({ ...a }));
    }
    return [];
  }

  private runRun(sql: string, args: unknown[]): { meta: { changes: number } } {
    if (sql.includes('INSERT OR IGNORE INTO quest_awards')) {
      const [wallet, chain, questId, periodKey, points, awardedAt] = args as [string, string, string, string, number, number];
      // UNIQUE (wallet, chain, quest_id, period_key) — INSERT OR IGNORE semantics
      const exists = this.awards.some(
        (a) =>
          a.wallet === wallet && a.chain === chain &&
          a.quest_id === questId && a.period_key === periodKey
      );
      if (exists) return { meta: { changes: 0 } };
      this.awards.push({
        id: this.nextAwardId++,
        wallet, chain, quest_id: questId, period_key: periodKey,
        points, awarded_at: awardedAt,
      });
      return { meta: { changes: 1 } };
    }
    return { meta: { changes: 0 } };
  }
}

// ── App harness ──────────────────────────────────────────────────────────────

function createApp(db?: D1Database) {
  const app = new Hono<{ Bindings: { DB?: D1Database } }>();
  app.use('*', async (c, next) => { (c.env as any) = { DB: db }; await next(); });
  app.route('/quests', questsRouter);
  return app;
}

// ── Event builders ──────────────────────────────────────────────────────────

let txSeq = 0;

function ev(p: Partial<ChainEventRow> & Pick<ChainEventRow, 'event_name' | 'market_id'>): ChainEventRow {
  txSeq++;
  return {
    chain: CHAIN,
    tx_hash: `0x${txSeq.toString(16).padStart(64, '0')}`,
    log_index: txSeq,
    block_number: txSeq * 10,
    block_time: 1_792_800_000 + txSeq * 60,
    wallet: null,
    outcome_index: null,
    amount: null,
    ...p,
  };
}

function bet(marketId: string, wallet: string, amount: bigint, blockTime?: number, outcome = '0'): ChainEventRow {
  return ev({
    event_name: 'SharesBought',
    market_id: marketId,
    wallet: wallet.toLowerCase(),
    outcome_index: outcome,
    amount: amount.toString(),
    ...(blockTime !== undefined ? { block_time: blockTime } : {}),
  });
}

function resolvedWin(marketId: string): ChainEventRow[] {
  return [
    ev({ event_name: 'MarketCreated', market_id: marketId }),
    bet(marketId, WALLET, MIN_STAKE),
    bet(marketId, OTHER, MIN_STAKE, undefined, '1'),
    ev({ event_name: 'MarketResolved', market_id: marketId, outcome_index: '0' }),
  ];
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GET /quests (definitions)', () => {
  it('returns all 7 quest definitions without touching the DB', async () => {
    const app = createApp();
    const res = await app.request('/quests');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.quests).toHaveLength(7);
    const ids = body.quests.map((q: any) => q.id);
    expect(ids).toContain('first_prediction');
    expect(ids).toContain('weekly_player');
    // Points per spec
    const byId = Object.fromEntries(body.quests.map((q: any) => [q.id, q]));
    expect(byId.first_prediction.points).toBe(50);
    expect(byId.three_markets.points).toBe(100);
    expect(byId.multi_outcome.points).toBe(50);
    expect(byId.first_claim.points).toBe(100);
    expect(byId.early_bird.points).toBe(50);
    expect(byId.three_profitable.points).toBe(200);
    expect(byId.weekly_player.points).toBe(100);
    expect(byId.weekly_player.period).toBe('weekly');
    expect(byId.first_prediction.period).toBe('once');
  });
});

describe('GET /quests/:wallet', () => {
  beforeEach(() => {
    clearQuestCache();
    txSeq = 0;
  });

  it('rejects unknown chain with 400', async () => {
    const app = createApp();
    const res = await app.request(`/quests/${WALLET}?chain=solana`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error).toContain('chain');
  });

  it('rejects invalid wallet address with 400', async () => {
    const app = createApp();
    const res = await app.request(`/quests/not-an-address?chain=${CHAIN}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error).toContain('Invalid wallet address');
  });

  it('returns zero progress for an unknown wallet (no events)', async () => {
    const db = new MockD1([], []);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.wallet).toBe(WALLET);
    expect(body.chain).toBe(CHAIN);
    expect(body.total_points).toBe(0);
    expect(body.quests).toHaveLength(7);
    for (const q of body.quests) {
      expect(q.current).toBe(0);
      expect(q.completed).toBe(false);
    }
    expect(body.next_weekly_reset).toBeTruthy();
  });

  it('awards first_prediction on a single qualifying bet', async () => {
    // No MarketCreated — so early_bird does NOT fire (no creation time to compare against).
    const events = [
      bet('1', WALLET, MIN_STAKE),
    ];
    const db = new MockD1(events, [
      { chain: CHAIN, market_id: '1', outcomes: '["YES","NO"]', end_time: 1_800_000_000 },
    ]);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    const first = body.quests.find((q: any) => q.quest_id === 'first_prediction');
    expect(first.current).toBe(1);
    expect(first.completed).toBe(true);
    expect(first.awarded_now).toBe(true);
    expect(body.total_points).toBe(50);

    // Award persisted in DB
    expect(db.awards).toHaveLength(1);
    expect(db.awards[0].quest_id).toBe('first_prediction');
    expect(db.awards[0].period_key).toBe('once');
    expect(db.awards[0].points).toBe(50);
  });

  it('does NOT award first_prediction on a dust bet', async () => {
    const events = [bet('1', WALLET, DUST)];
    const db = new MockD1(events, []);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    const first = body.quests.find((q: any) => q.quest_id === 'first_prediction');
    expect(first.current).toBe(0);
    expect(first.completed).toBe(false);
    expect(body.total_points).toBe(0);
    expect(db.awards).toHaveLength(0);
  });

  it('awards all once-quests together for a fully active wallet', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // All bets in the current week so weekly_player fires.
    // resolvedWin uses sequential default blockTimes (past) — override with nowSec-based times.
    const t = (offset: number) => nowSec - 7200 + offset; // all within this week

    const events: ChainEventRow[] = [
      // Market 1 — resolved win for WALLET (outcome 0 wins)
      ev({ event_name: 'MarketCreated', market_id: '1', block_time: t(0) }),
      bet('1', WALLET, MIN_STAKE, t(60), '0'),          // early_bird fires here (within 60 min)
      bet('1', OTHER,  MIN_STAKE, t(120), '1'),
      ev({ event_name: 'MarketResolved', market_id: '1', outcome_index: '0', block_time: t(180) }),

      // Market 2 — resolved win
      ev({ event_name: 'MarketCreated', market_id: '2', block_time: t(300) }),
      bet('2', WALLET, MIN_STAKE, t(360), '0'),
      bet('2', OTHER,  MIN_STAKE, t(420), '1'),
      ev({ event_name: 'MarketResolved', market_id: '2', outcome_index: '0', block_time: t(480) }),

      // Market 3 — resolved win (3rd profit → three_profitable)
      ev({ event_name: 'MarketCreated', market_id: '3', block_time: t(600) }),
      bet('3', WALLET, MIN_STAKE, t(660), '0'),
      bet('3', OTHER,  MIN_STAKE, t(720), '1'),
      ev({ event_name: 'MarketResolved', market_id: '3', outcome_index: '0', block_time: t(780) }),

      // Market 4 — 3 outcomes → multi_outcome
      ev({ event_name: 'MarketCreated', market_id: '4', block_time: t(900) }),
      bet('4', WALLET, MIN_STAKE, t(960), '2'),

      // Market 5 — 5th distinct market this week → weekly_player
      ev({ event_name: 'MarketCreated', market_id: '5', block_time: t(1100) }),
      bet('5', WALLET, MIN_STAKE, t(1200), '0'),

      // Claim from market 1 → first_claim
      ev({ event_name: 'WinningsClaimed', market_id: '1', wallet: WALLET.toLowerCase(), block_time: t(200) }),
    ];

    const markets: MarketCacheRow[] = [
      { chain: CHAIN, market_id: '1', outcomes: '["YES","NO"]', end_time: 1_900_000_000 },
      { chain: CHAIN, market_id: '2', outcomes: '["YES","NO"]', end_time: 1_900_000_000 },
      { chain: CHAIN, market_id: '3', outcomes: '["YES","NO"]', end_time: 1_900_000_000 },
      { chain: CHAIN, market_id: '4', outcomes: '["A","B","C"]', end_time: 1_900_000_000 },
      { chain: CHAIN, market_id: '5', outcomes: '["YES","NO"]', end_time: 1_900_000_000 },
    ];

    const db = new MockD1(events, markets);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    const byId = Object.fromEntries(body.quests.map((q: any) => [q.quest_id, q]));

    expect(byId.first_prediction.completed).toBe(true);
    expect(byId.three_markets.completed).toBe(true);      // markets 1,2,3,4,5
    expect(byId.multi_outcome.completed).toBe(true);       // market 4 (3 outcomes)
    expect(byId.first_claim.completed).toBe(true);
    expect(byId.early_bird.completed).toBe(true);          // market 1 bet within 60 min of creation
    expect(byId.three_profitable.completed).toBe(true);    // markets 1,2,3 all won
    expect(byId.weekly_player.completed).toBe(true);       // 5 distinct markets this week

    const expectedPoints = 50 + 100 + 50 + 100 + 50 + 200 + 100; // 650
    expect(body.total_points).toBe(expectedPoints);
    expect(db.awards).toHaveLength(7);
  });

  it('does not double-award on repeated calls (idempotent INSERT OR IGNORE)', async () => {
    const events = [bet('1', WALLET, MIN_STAKE)];
    const db = new MockD1(events, []);
    const app = createApp(db.asD1());

    // First call — award
    clearQuestCache();
    const res1 = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body1 = (await res1.json()) as any;
    expect(body1.total_points).toBe(50);
    expect(db.awards).toHaveLength(1);

    // Second call (cache cleared to force full evaluation)
    clearQuestCache();
    const res2 = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body2 = (await res2.json()) as any;

    const first = body2.quests.find((q: any) => q.quest_id === 'first_prediction');
    expect(first.completed).toBe(true);
    expect(first.awarded_now).toBe(false); // not re-awarded

    // Still only one award row, total points unchanged
    expect(db.awards).toHaveLength(1);
    expect(body2.total_points).toBe(50);
  });

  it('caches identical wallet responses for 15 seconds', async () => {
    let selectCount = 0;
    const events = [bet('1', WALLET, MIN_STAKE)];
    const db = new MockD1(events, []);
    const wrappedD1 = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => {
            if (sql.includes('FROM chain_events')) selectCount++;
            return (db as any).runSelect ? (db as any).runSelect(sql, args) : { results: [] };
          },
          run: async () => (db as any).runRun ? (db as any).runRun(sql, args) : { meta: { changes: 0 } },
        }),
      }),
    } as unknown as D1Database;
    const app = createApp(wrappedD1);

    const res1 = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('Cache-Control')).toBe('public, max-age=15');
    const count1 = selectCount;

    const res2 = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    expect(res2.status).toBe(200);
    // Cached — no additional DB queries
    expect(selectCount).toBe(count1);
  });

  it('weekly quest reports current week progress and next reset', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // 5 distinct markets bet this week, all dust except one — no wait, all qualifying
    const events = Array.from({ length: 5 }, (_, i) =>
      bet(String(i + 1), WALLET, MIN_STAKE, nowSec - 3600)
    );
    const markets = Array.from({ length: 5 }, (_, i) => ({
      chain: CHAIN, market_id: String(i + 1), outcomes: '["YES","NO"]', end_time: 1_800_000_000,
    }));
    const db = new MockD1(events, markets);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body = (await res.json()) as any;
    const weekly = body.quests.find((q: any) => q.quest_id === 'weekly_player');
    expect(weekly.completed).toBe(true);
    expect(weekly.next_reset).toBeTruthy();
    // Award row uses a week-id period key, not 'once'
    const weeklyAward = db.awards.find((a) => a.quest_id === 'weekly_player');
    expect(weeklyAward).toBeDefined();
    expect(weeklyAward!.period_key).toMatch(/^\d{4}-W\d{2}$/);
  });

  it('weekly quest does not count prior-week bets toward this week', async () => {
    // The pure engine test covers the boundary precisely.
    // Here we just verify the route returns current=0 when bets are from 2 weeks ago
    // relative to whichever week "now" (real clock) is in.
    const twoWeeksAgo = Math.floor(Date.now() / 1000) - 14 * 24 * 3600;
    const events = Array.from({ length: 5 }, (_, i) =>
      bet(String(i + 1), WALLET, MIN_STAKE, twoWeeksAgo + i * 60)
    );
    const db = new MockD1(events, []);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body = (await res.json()) as any;
    const weekly = body.quests.find((q: any) => q.quest_id === 'weekly_player');
    expect(weekly.current).toBe(0);
    expect(weekly.completed).toBe(false);
  });

  it('three_profitable ignores cancelled markets', async () => {
    const events = [
      ...resolvedWin('1'),
      ...resolvedWin('2'),
      // cancelled market with a winning-position bet
      ev({ event_name: 'MarketCreated', market_id: '3' }),
      bet('3', WALLET, MIN_STAKE),
      bet('3', OTHER, MIN_STAKE, undefined, '1'),
      ev({ event_name: 'MarketCancelled', market_id: '3' }),
    ];
    const db = new MockD1(events, []);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body = (await res.json()) as any;
    const tp = body.quests.find((q: any) => q.quest_id === 'three_profitable');
    expect(tp.current).toBe(2);
    expect(tp.completed).toBe(false);
  });

  it('other wallets betting does not affect this wallet\'s progress', async () => {
    const events = [
      bet('1', OTHER, MIN_STAKE),
      bet('2', OTHER, MIN_STAKE),
      bet('3', OTHER, MIN_STAKE),
    ];
    const db = new MockD1(events, []);
    const app = createApp(db.asD1());

    const res = await app.request(`/quests/${WALLET}?chain=${CHAIN}`);
    const body = (await res.json()) as any;
    for (const q of body.quests) {
      if (q.quest_id === 'first_claim') continue; // claims aren't wallet-affected in this test
      expect(q.current).toBe(0);
    }
    expect(body.total_points).toBe(0);
  });
});
