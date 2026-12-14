/**
 * routes/spin.ts
 *
 * GET  /spin/config              — public, returns slot definitions
 * GET  /spin/status?chain=       — authenticated, returns eligibility + today's result
 * POST /spin?chain=              — authenticated, performs the spin
 *
 * Auth: wallet comes exclusively from the verified JWT session (requireAuth).
 * Never from the request body or URL params.
 *
 * Rate limiting: 10 requests per wallet per minute on /spin/status and POST /spin.
 */

import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth';
import { isSupportedChain } from './leaderboard';
import {
  SPIN_SLOTS,
  SPIN_PRIZES,
  SPIN_TOTAL_SLOTS,
  pickPrize,
  utcDateString,
  nextUtcMidnightIso,
  isEligible,
  getTodaySpin,
  recordSpin,
} from '../stats/spin';
import { SlidingWindowRateLimiter } from '../lib/cache';
import { invalidateQuestCache } from './quests';

interface EnvBindings {
  DB?: D1Database;
  JWT_SECRET: string;
}

// ── Rate limiter: 10 requests per wallet per 60 seconds ──────────────────────
const spinRateLimiter = new SlidingWindowRateLimiter(10, 60_000, 2000);

export function clearSpinRateLimiter(): void {
  spinRateLimiter.clear();
}

// ── Router ────────────────────────────────────────────────────────────────────

export const spinRouter = new Hono<{
  Bindings: EnvBindings;
  Variables: { walletAddress: string };
}>();

// ── GET /spin/config — public ─────────────────────────────────────────────────

spinRouter.get('/config', (c) => {
  return c.json({
    total_slots: SPIN_TOTAL_SLOTS,
    prizes: SPIN_PRIZES,
    slots: SPIN_SLOTS,
    note: 'Points have no cash value and are for status only.',
  });
});

// ── GET /spin/status — authenticated ─────────────────────────────────────────

spinRouter.get('/status', requireAuth, async (c) => {
  const chainParam = c.req.query('chain')?.toLowerCase();
  if (!isSupportedChain(chainParam)) {
    return c.json(
      { error: `Invalid or missing chain parameter. Supported chains: sonic, avalanche, stellar` },
      400,
    );
  }
  const chain = chainParam;
  const wallet = c.get('walletAddress');

  // Rate limit
  const rl = spinRateLimiter.check(`${wallet}:${chain}`);
  if (!rl.allowed) {
    c.header('Retry-After', String(rl.retryAfterSec));
    return c.json({ error: 'Too many requests. Please wait before retrying.' }, 429);
  }

  if (!c.env?.DB) return c.json({ error: 'Database not available' }, 503);
  const db = c.env.DB;
  const nowSec = Math.floor(Date.now() / 1000);
  const spinDate = utcDateString(nowSec);
  const nextSpinAt = nextUtcMidnightIso(nowSec);

  const [eligible, todaySpin] = await Promise.all([
    isEligible(db, wallet, chain),
    getTodaySpin(db, wallet, chain, spinDate),
  ]);

  if (todaySpin) {
    return c.json({
      eligible: true,
      already_spun: true,
      reason: null,
      result: { points: todaySpin.points, spin_date: todaySpin.spin_date },
      next_spin_at: nextSpinAt,
    });
  }

  if (!eligible) {
    return c.json({
      eligible: false,
      already_spun: false,
      reason: 'No qualifying bet yet. Place a bet of at least the minimum stake to unlock the daily spin.',
      result: null,
      next_spin_at: nextSpinAt,
    });
  }

  return c.json({
    eligible: true,
    already_spun: false,
    reason: null,
    result: null,
    next_spin_at: nextSpinAt,
  });
});

// ── POST /spin — authenticated ────────────────────────────────────────────────

spinRouter.post('/', requireAuth, async (c) => {
  const chainParam = c.req.query('chain')?.toLowerCase();
  if (!isSupportedChain(chainParam)) {
    return c.json(
      { error: `Invalid or missing chain parameter. Supported chains: sonic, avalanche, stellar` },
      400,
    );
  }
  const chain = chainParam;
  const wallet = c.get('walletAddress');

  // Rate limit
  const rl = spinRateLimiter.check(`${wallet}:${chain}`);
  if (!rl.allowed) {
    c.header('Retry-After', String(rl.retryAfterSec));
    return c.json({ error: 'Too many requests. Please wait before retrying.' }, 429);
  }

  if (!c.env?.DB) return c.json({ error: 'Database not available' }, 503);
  const db = c.env.DB;
  const nowSec = Math.floor(Date.now() / 1000);
  const spinDate = utcDateString(nowSec);
  const nextSpinAt = nextUtcMidnightIso(nowSec);

  // ── Eligibility check ────────────────────────────────────────────────────────
  const eligible = await isEligible(db, wallet, chain);
  if (!eligible) {
    return c.json(
      {
        error: 'Not eligible. Place a qualifying bet first.',
        eligible: false,
        reason: 'No qualifying bet yet. Place a bet of at least the minimum stake to unlock the daily spin.',
        already_spun: false,
        result: null,
        next_spin_at: nextSpinAt,
      },
      403,
    );
  }

  // ── Check for existing spin today (before picking a prize) ──────────────────
  const existing = await getTodaySpin(db, wallet, chain, spinDate);
  if (existing) {
    return c.json({
      already_spun: true,
      result: { points: existing.points, spin_date: existing.spin_date },
      next_spin_at: nextSpinAt,
    });
  }

  // ── Pick prize and persist ───────────────────────────────────────────────────
  // Pick before INSERT — if two requests race, one will win the INSERT OR IGNORE
  // and the other will read back the winner's row. Both responses are consistent.
  const prize = pickPrize();
  const { row, inserted } = await recordSpin(db, wallet, chain, spinDate, prize, nowSec);

  // Invalidate the quests cache so total_points reflects the new spin points
  invalidateQuestCache(chain, wallet);

  return c.json({
    already_spun: !inserted,
    result: { points: row.points, spin_date: row.spin_date },
    next_spin_at: nextSpinAt,
  });
});

export default spinRouter;
