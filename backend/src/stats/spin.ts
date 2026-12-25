/**
 * stats/spin.ts
 *
 * Daily spin wheel — server-side prize selection and D1 persistence.
 *
 * Design rules (see docs/spin-wheel.md for the full spec):
 * - Prizes defined in one config of exactly 20 slots.
 * - Random selection uses crypto.getRandomValues with rejection sampling — no modulo bias.
 * - One spin per wallet per chain per UTC day (UNIQUE key: wallet + chain + spin_date).
 * - INSERT OR IGNORE makes concurrent requests race-safe.
 * - Eligibility: wallet has at least one qualifying SharesBought (amount >= MIN_QUEST_STAKE[chain]).
 */

import { normalizeWallet } from './leaderboard';
import { MIN_QUEST_STAKE } from './quests';

// ── Prize config ─────────────────────────────────────────────────────────────

export interface SpinSlot {
  points: number;
  count: number;
}

/**
 * 20 slots total:
 *   5  pts × 8 = 40 pts weight
 *   10 pts × 6 = 60 pts weight
 *   25 pts × 3 = 75 pts weight
 *   50 pts × 2 = 100 pts weight
 *   100 pts × 1 = 100 pts weight
 *   Total weight = 375 pts / 20 slots = 18.75 ≈ 19 pts average
 */
export const SPIN_SLOTS: SpinSlot[] = [
  { points: 5,   count: 8 },
  { points: 10,  count: 6 },
  { points: 25,  count: 3 },
  { points: 50,  count: 2 },
  { points: 100, count: 1 },
];

/** Flat list of 20 prize values in ascending order (slot boundaries are well-defined). */
export const SPIN_PRIZES: number[] = SPIN_SLOTS.flatMap(({ points, count }) =>
  Array(count).fill(points),
);

export const SPIN_TOTAL_SLOTS = SPIN_PRIZES.length; // 20

/** Average points per spin (arithmetic mean of SPIN_PRIZES). */
export const SPIN_AVERAGE_POINTS =
  SPIN_PRIZES.reduce((a, b) => a + b, 0) / SPIN_TOTAL_SLOTS;

// ── Random selection ─────────────────────────────────────────────────────────

/**
 * Returns a random integer in [0, n) using rejection sampling to avoid modulo bias.
 * Uses crypto.getRandomValues (available in both browsers and Workers runtime).
 */
export function unbiasedRandom(n: number): number {
  if (n <= 0 || !Number.isInteger(n)) throw new RangeError('n must be a positive integer');
  if (n === 1) return 0;

  // Use a 32-bit bucket. Reject samples in the tail that would cause bias.
  const limit = 2 ** 32 - ((2 ** 32) % n);
  const buf = new Uint32Array(1);
  let attempt = 0;
  while (attempt < 100) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
    attempt++;
  }
  // Astronomically unlikely to reach here; fall back to a fresh sample
  crypto.getRandomValues(buf);
  return buf[0] % n;
}

/**
 * Picks a prize by selecting a random slot index then returning SPIN_PRIZES[index].
 */
export function pickPrize(): number {
  const idx = unbiasedRandom(SPIN_TOTAL_SLOTS);
  return SPIN_PRIZES[idx];
}

// ── UTC day helpers ───────────────────────────────────────────────────────────

/**
 * Returns the UTC date string 'YYYY-MM-DD' for a Unix-seconds timestamp.
 */
export function utcDateString(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

/**
 * Returns the Unix-seconds timestamp for the next UTC midnight (00:00:00).
 */
export function nextUtcMidnightSec(nowSec: number): number {
  const d = new Date(nowSec * 1000);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  return Math.floor(midnight / 1000);
}

/**
 * Returns the ISO timestamp string for the next UTC midnight.
 */
export function nextUtcMidnightIso(nowSec: number): string {
  return new Date(nextUtcMidnightSec(nowSec) * 1000).toISOString();
}

// ── Eligibility ───────────────────────────────────────────────────────────────

/**
 * Returns true if the wallet has at least one qualifying SharesBought
 * (amount >= MIN_QUEST_STAKE[chain]) on the given chain.
 * Same rule as the first_prediction quest.
 */
export async function isEligible(
  db: D1Database,
  wallet: string,
  chain: string,
): Promise<boolean> {
  const minStake = MIN_QUEST_STAKE[chain];
  if (minStake === undefined) return false; // unknown chain

  // We only need to know if at least one row exists — LIMIT 1 is fast.
  // Amounts are stored as text; SQLite CAST handles bigint-sized strings.
  const row = await db
    .prepare(
      `SELECT 1 FROM chain_events
       WHERE chain = ?
         AND wallet = ?
         AND event_name = 'SharesBought'
         AND CAST(amount AS INTEGER) >= ?
       LIMIT 1`
    )
    .bind(chain, normalizeWallet(wallet, chain === 'stellar'), minStake.toString())
    .first<{ '1': number }>();

  return row !== null;
}

// ── D1 persistence ────────────────────────────────────────────────────────────

export interface SpinResultRow {
  id: number;
  wallet: string;
  chain: string;
  spin_date: string;
  points: number;
  created_at: number;
}

/**
 * Looks up an existing spin result for today.
 */
export async function getTodaySpin(
  db: D1Database,
  wallet: string,
  chain: string,
  spinDate: string,
): Promise<SpinResultRow | null> {
  return db
    .prepare(
      `SELECT id, wallet, chain, spin_date, points, created_at
       FROM spin_results
       WHERE wallet = ? AND chain = ? AND spin_date = ?`
    )
    .bind(normalizeWallet(wallet, chain === 'stellar'), chain, spinDate)
    .first<SpinResultRow>();
}

/**
 * Inserts a spin result with INSERT OR IGNORE (race-safe).
 * Returns the row that ended up in the DB (either newly inserted or the
 * pre-existing one if two requests raced).
 */
export async function recordSpin(
  db: D1Database,
  wallet: string,
  chain: string,
  spinDate: string,
  points: number,
  nowSec: number,
): Promise<{ row: SpinResultRow; inserted: boolean }> {
  const normalizedWallet = normalizeWallet(wallet, chain === 'stellar');
  await db
    .prepare(
      `INSERT OR IGNORE INTO spin_results (wallet, chain, spin_date, points, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(normalizedWallet, chain, spinDate, points, nowSec)
    .run();

  // Always read back — if INSERT was ignored, we get the existing row
  const row = await db
    .prepare(
      `SELECT id, wallet, chain, spin_date, points, created_at
       FROM spin_results
       WHERE wallet = ? AND chain = ? AND spin_date = ?`
    )
    .bind(normalizedWallet, chain, spinDate)
    .first<SpinResultRow>();

  if (!row) throw new Error('[spin] recordSpin: row not found after INSERT OR IGNORE');

  const inserted = row.points === points && row.created_at === nowSec;
  return { row, inserted };
}

/**
 * Returns the total spin points earned by a wallet on a chain (all time).
 * Used by /quests/:wallet to include spin points in total_points.
 */
export async function fetchWalletSpinPoints(
  db: D1Database,
  wallet: string,
  chain: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(points), 0) as total FROM spin_results WHERE wallet = ? AND chain = ?`
    )
    .bind(normalizeWallet(wallet, chain === 'stellar'), chain)
    .first<{ total: number }>();
  return row?.total ?? 0;
}
