/**
 * stats/spin.test.ts
 *
 * Unit tests for the spin wheel engine — prize config, random mapping,
 * UTC day helpers, and DB persistence helpers (via mock D1).
 */

import { describe, it, expect } from 'vitest';
import {
  SPIN_SLOTS,
  SPIN_PRIZES,
  SPIN_TOTAL_SLOTS,
  SPIN_AVERAGE_POINTS,
  unbiasedRandom,
  pickPrize,
  utcDateString,
  nextUtcMidnightSec,
  nextUtcMidnightIso,
  isEligible,
  getTodaySpin,
  recordSpin,
  fetchWalletSpinPoints,
  type SpinResultRow,
} from './spin';
import { MIN_QUEST_STAKE } from './quests';

// ── 1. Config sanity ──────────────────────────────────────────────────────────

describe('SPIN_SLOTS config', () => {
  it('has exactly 20 total slots', () => {
    const total = SPIN_SLOTS.reduce((s, slot) => s + slot.count, 0);
    expect(total).toBe(20);
    expect(SPIN_TOTAL_SLOTS).toBe(20);
    expect(SPIN_PRIZES).toHaveLength(20);
  });

  it('contains the specified denominations', () => {
    const byPoints = Object.fromEntries(SPIN_SLOTS.map((s) => [s.points, s.count]));
    expect(byPoints[5]).toBe(8);
    expect(byPoints[10]).toBe(6);
    expect(byPoints[25]).toBe(3);
    expect(byPoints[50]).toBe(2);
    expect(byPoints[100]).toBe(1);
  });

  it('average is approximately 19 points (within 1)', () => {
    // 5*8 + 10*6 + 25*3 + 50*2 + 100*1 = 40+60+75+100+100 = 375 / 20 = 18.75
    expect(SPIN_AVERAGE_POINTS).toBeCloseTo(18.75, 2);
    expect(SPIN_AVERAGE_POINTS).toBeGreaterThan(18);
    expect(SPIN_AVERAGE_POINTS).toBeLessThan(20);
  });

  it('SPIN_PRIZES maps slot boundaries correctly', () => {
    // First 8 entries: 5 pts
    for (let i = 0; i < 8; i++) expect(SPIN_PRIZES[i]).toBe(5);
    // Next 6: 10 pts
    for (let i = 8; i < 14; i++) expect(SPIN_PRIZES[i]).toBe(10);
    // Next 3: 25 pts
    for (let i = 14; i < 17; i++) expect(SPIN_PRIZES[i]).toBe(25);
    // Next 2: 50 pts
    for (let i = 17; i < 19; i++) expect(SPIN_PRIZES[i]).toBe(50);
    // Last 1: 100 pts
    expect(SPIN_PRIZES[19]).toBe(100);
  });
});

// ── 2. unbiasedRandom boundaries ─────────────────────────────────────────────

describe('unbiasedRandom', () => {
  it('always returns a value in [0, n)', () => {
    for (const n of [1, 2, 3, 20, 100]) {
      for (let trial = 0; trial < 50; trial++) {
        const val = unbiasedRandom(n);
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThan(n);
        expect(Number.isInteger(val)).toBe(true);
      }
    }
  });

  it('returns 0 for n=1', () => {
    expect(unbiasedRandom(1)).toBe(0);
  });

  it('throws for n <= 0', () => {
    expect(() => unbiasedRandom(0)).toThrow(RangeError);
    expect(() => unbiasedRandom(-1)).toThrow(RangeError);
  });
});

// ── 3. pickPrize always returns a valid prize ────────────────────────────────

describe('pickPrize', () => {
  it('always returns a value that is in SPIN_PRIZES', () => {
    const valid = new Set(SPIN_PRIZES);
    for (let i = 0; i < 100; i++) {
      expect(valid.has(pickPrize())).toBe(true);
    }
  });
});

// ── 4. Slot boundary mapping ──────────────────────────────────────────────────

describe('slot boundary mapping', () => {
  it('index 0 → 5 pts, index 7 → 5 pts (last of 5-pt block)', () => {
    expect(SPIN_PRIZES[0]).toBe(5);
    expect(SPIN_PRIZES[7]).toBe(5);
  });

  it('index 8 → 10 pts (first of 10-pt block), index 13 → 10 pts (last)', () => {
    expect(SPIN_PRIZES[8]).toBe(10);
    expect(SPIN_PRIZES[13]).toBe(10);
  });

  it('index 14 → 25 pts, index 16 → 25 pts', () => {
    expect(SPIN_PRIZES[14]).toBe(25);
    expect(SPIN_PRIZES[16]).toBe(25);
  });

  it('index 17 → 50 pts, index 18 → 50 pts', () => {
    expect(SPIN_PRIZES[17]).toBe(50);
    expect(SPIN_PRIZES[18]).toBe(50);
  });

  it('index 19 → 100 pts (jackpot)', () => {
    expect(SPIN_PRIZES[19]).toBe(100);
  });
});

// ── 5. UTC day helpers ────────────────────────────────────────────────────────

describe('utcDateString', () => {
  it('returns YYYY-MM-DD in UTC', () => {
    // 2026-12-13 00:00:00 UTC
    const t = Date.UTC(2026, 11, 13, 0, 0, 0) / 1000;
    expect(utcDateString(t)).toBe('2026-12-13');
  });

  it('uses UTC not local time (23:59 UTC is still the same day)', () => {
    const t = Date.UTC(2026, 11, 13, 23, 59, 59) / 1000;
    expect(utcDateString(t)).toBe('2026-12-13');
  });

  it('UTC day boundary: 23:59:59 vs 00:00:00 next day', () => {
    const before = Date.UTC(2026, 11, 13, 23, 59, 59) / 1000;
    const after  = Date.UTC(2026, 11, 14, 0, 0, 0) / 1000;
    expect(utcDateString(before)).toBe('2026-12-13');
    expect(utcDateString(after)).toBe('2026-12-14');
  });
});

describe('nextUtcMidnightSec', () => {
  it('returns next day 00:00:00 UTC', () => {
    const t = Date.UTC(2026, 11, 13, 10, 30, 0) / 1000;
    const next = nextUtcMidnightSec(t);
    const expected = Date.UTC(2026, 11, 14, 0, 0, 0) / 1000;
    expect(next).toBe(expected);
  });

  it('at exactly midnight returns the NEXT midnight', () => {
    const t = Date.UTC(2026, 11, 14, 0, 0, 0) / 1000;
    const next = nextUtcMidnightSec(t);
    const expected = Date.UTC(2026, 11, 15, 0, 0, 0) / 1000;
    expect(next).toBe(expected);
  });

  it('nextUtcMidnightIso returns a valid ISO string', () => {
    const t = Date.UTC(2026, 11, 13, 15, 0, 0) / 1000;
    const iso = nextUtcMidnightIso(t);
    expect(iso).toBe('2026-12-14T00:00:00.000Z');
  });
});

// ── 6. D1 helpers (mock) ──────────────────────────────────────────────────────

interface SpinRow { wallet: string; chain: string; spin_date: string; points: number; created_at: number; }
interface EventRow { chain: string; wallet: string; event_name: string; amount: string; }

class MockD1 {
  spinRows: (SpinRow & { id: number })[] = [];
  eventRows: EventRow[] = [];
  private nextId = 1;

  asD1(): D1Database {
    const self = this;
    return {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => self.runRun(sql, args),
          first: async () => self.runFirst(sql, args),
          all: async () => ({ results: self.runAll(sql, args) }),
        }),
      }),
    } as unknown as D1Database;
  }

  private runFirst(sql: string, args: unknown[]): Record<string, unknown> | null {
    if (sql.includes('SUM(points)')) {
      const [wallet, chain] = args as [string, string];
      const total = this.spinRows
        .filter((r) => r.wallet === wallet && r.chain === chain)
        .reduce((s, r) => s + r.points, 0);
      return { total };
    }
    if (sql.includes('spin_results')) {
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
    return null;
  }

  private runAll(_sql: string, _args: unknown[]): Record<string, unknown>[] {
    return [];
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

const CHAIN = 'avalanche';
const WALLET = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MIN_STAKE = MIN_QUEST_STAKE[CHAIN];
const DUST = MIN_STAKE - 1n;

describe('isEligible', () => {
  it('returns true when wallet has a qualifying bet', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: MIN_STAKE.toString() });
    expect(await isEligible(db.asD1(), WALLET, CHAIN)).toBe(true);
  });

  it('returns false when wallet has only dust bets', async () => {
    const db = new MockD1();
    db.eventRows.push({ chain: CHAIN, wallet: WALLET, event_name: 'SharesBought', amount: DUST.toString() });
    expect(await isEligible(db.asD1(), WALLET, CHAIN)).toBe(false);
  });

  it('returns false when wallet has no events at all', async () => {
    const db = new MockD1();
    expect(await isEligible(db.asD1(), WALLET, CHAIN)).toBe(false);
  });

  it('returns false for unknown chain', async () => {
    const db = new MockD1();
    expect(await isEligible(db.asD1(), WALLET, 'solana')).toBe(false);
  });
});

describe('getTodaySpin', () => {
  it('returns null when no spin exists for today', async () => {
    const db = new MockD1();
    const result = await getTodaySpin(db.asD1(), WALLET, CHAIN, '2026-12-13');
    expect(result).toBeNull();
  });

  it('returns the row when a spin exists for today', async () => {
    const db = new MockD1();
    db.spinRows.push({ id: 1, wallet: WALLET, chain: CHAIN, spin_date: '2026-12-13', points: 25, created_at: 1_000_000 });
    const result = await getTodaySpin(db.asD1(), WALLET, CHAIN, '2026-12-13');
    expect(result).not.toBeNull();
    expect(result!.points).toBe(25);
  });

  it('returns null for a different date', async () => {
    const db = new MockD1();
    db.spinRows.push({ id: 1, wallet: WALLET, chain: CHAIN, spin_date: '2026-12-12', points: 10, created_at: 1_000_000 });
    const result = await getTodaySpin(db.asD1(), WALLET, CHAIN, '2026-12-13');
    expect(result).toBeNull();
  });
});

describe('recordSpin', () => {
  it('inserts a new spin and returns inserted=true', async () => {
    const db = new MockD1();
    const { row, inserted } = await recordSpin(db.asD1(), WALLET, CHAIN, '2026-12-13', 50, 1_000_000);
    expect(inserted).toBe(true);
    expect(row.points).toBe(50);
    expect(row.spin_date).toBe('2026-12-13');
    expect(db.spinRows).toHaveLength(1);
  });

  it('double spin same day: second call returns existing row', async () => {
    const db = new MockD1();
    // First spin
    const first = await recordSpin(db.asD1(), WALLET, CHAIN, '2026-12-13', 10, 1_000_000);
    expect(first.inserted).toBe(true);

    // Second spin same day — INSERT OR IGNORE fires, returns existing row
    const second = await recordSpin(db.asD1(), WALLET, CHAIN, '2026-12-13', 100, 1_000_001);
    expect(db.spinRows).toHaveLength(1);       // only one row
    expect(second.row.points).toBe(10);         // original prize preserved
  });

  it('allows spin on a new UTC day', async () => {
    const db = new MockD1();
    await recordSpin(db.asD1(), WALLET, CHAIN, '2026-12-13', 10, 1_000_000);
    await recordSpin(db.asD1(), WALLET, CHAIN, '2026-12-14', 25, 1_000_001);
    expect(db.spinRows).toHaveLength(2);
  });
});

describe('fetchWalletSpinPoints', () => {
  it('returns 0 for a wallet with no spins', async () => {
    const db = new MockD1();
    expect(await fetchWalletSpinPoints(db.asD1(), WALLET, CHAIN)).toBe(0);
  });

  it('sums all spin points for the wallet+chain', async () => {
    const db = new MockD1();
    db.spinRows.push({ id: 1, wallet: WALLET, chain: CHAIN, spin_date: '2026-12-13', points: 25, created_at: 1 });
    db.spinRows.push({ id: 2, wallet: WALLET, chain: CHAIN, spin_date: '2026-12-14', points: 10, created_at: 2 });
    expect(await fetchWalletSpinPoints(db.asD1(), WALLET, CHAIN)).toBe(35);
  });
});
