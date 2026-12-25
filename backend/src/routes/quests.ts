/**
 * routes/quests.ts
 *
 * GET /quests?chain=              — returns all quest definitions
 * GET /quests/:wallet?chain=      — evaluates & persists wallet progress, returns full report
 *
 * Design decisions:
 * - Evaluation happens on request, not in the cron. The indexer's subrequest budget is untouched.
 * - Awards are INSERT OR IGNORE — idempotent, never double-awarded even on concurrent calls.
 * - 15-second in-memory cache per (wallet, chain) key.
 * - All amounts are BigInt throughout. Serialised as strings on the wire.
 */

import { Hono } from 'hono';
import { isSupportedChain, isValidWalletAddress } from './leaderboard';
import { normalizeWallet, type ChainEventInput } from '../stats/leaderboard';
import {
  QUEST_DEFINITIONS,
  evaluateQuestsFull,
  fetchWalletAwards,
  insertAward,
  getNextWeeklyResetIso,
  getCurrentWeekId,
  type QuestProgress,
} from '../stats/quests';
import { BoundedTtlCache } from '../lib/cache';
import {
  fetchWalletTouchedMarketIds,
  fetchEventsForMarkets,
  fetchMarketCacheByIds,
} from '../lib/chainQueries';
import { fetchWalletSpinPoints } from '../stats/spin';

interface EnvBindings {
  DB?: D1Database;
}

// ── Bounded 15-second in-memory cache ───────────────────────────────────────

const CACHE_TTL_MS = 15_000;
const questCache = new BoundedTtlCache<unknown>(500, CACHE_TTL_MS);

export function clearQuestCache(): void {
  questCache.clear();
}

export function invalidateQuestCache(chain: string, wallet: string): void {
  questCache.delete(`${chain}:${normalizeWallet(wallet, chain === 'stellar')}`);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function fetchWalletScopedData(
  db: D1Database,
  chain: string,
  walletParam: string,
): Promise<{
  events: ChainEventInput[];
  marketMeta: Map<string, { outcomeCount: number; createdTime: number | null; question: string }>;
}> {
  const marketMeta = new Map<string, { outcomeCount: number; createdTime: number | null; question: string }>();
  try {
    const marketIds = await fetchWalletTouchedMarketIds(db, chain, walletParam);
    if (marketIds.length === 0) {
      return { events: [], marketMeta };
    }

    const [events, marketRows] = await Promise.all([
      fetchEventsForMarkets(db, chain, marketIds),
      fetchMarketCacheByIds(db, chain, marketIds),
    ]);

    for (const row of marketRows) {
      let outcomeCount = 2;
      try {
        const arr = JSON.parse(row.outcomes);
        if (Array.isArray(arr)) outcomeCount = arr.length;
      } catch { /* keep default */ }
      marketMeta.set(row.market_id, { outcomeCount, createdTime: null, question: `Market #${row.market_id}` });
    }

    return { events, marketMeta };
  } catch (err) {
    console.error(`[quests] Failed to fetch scoped data for ${chain}:`, err);
    return { events: [], marketMeta };
  }
}

/** Populates createdTime on each market meta entry from MarketCreated chain events. */
function applyCreatedTimes(
  meta: Map<string, { outcomeCount: number; createdTime: number | null; question: string }>,
  events: ChainEventInput[]
): void {
  for (const ev of events) {
    if (ev.eventName !== 'MarketCreated') continue;
    const existing = meta.get(ev.marketId);
    if (existing) {
      // Keep the first MarketCreated (earliest blockTime) in case of re-deployments
      if (existing.createdTime === null || ev.blockTime < existing.createdTime) {
        existing.createdTime = ev.blockTime;
      }
    } else {
      meta.set(ev.marketId, { outcomeCount: 2, createdTime: ev.blockTime, question: `Market #${ev.marketId}` });
    }
  }
}

// ── Router ────────────────────────────────────────────────────────────────────

export const questsRouter = new Hono<{ Bindings: EnvBindings }>();

// ── GET /quests — quest definitions ──────────────────────────────────────────

questsRouter.get('/', (c) => {
  const definitions = QUEST_DEFINITIONS.map((def) => ({
    id: def.id,
    title: def.title,
    description: def.description,
    points: def.points,
    period: def.period,
    target: def.target,
  }));
  return c.json({ quests: definitions });
});

// ── GET /quests/:wallet — wallet progress ─────────────────────────────────────

questsRouter.get('/:wallet', async (c) => {
  // ── 1. Validate chain ────────────────────────────────────────────────────────
  const chainParam = c.req.query('chain')?.toLowerCase();
  if (!isSupportedChain(chainParam)) {
    return c.json(
      {
        error: `Invalid or missing chain parameter. Supported chains: sonic, avalanche, stellar`,
      },
      400
    );
  }
  const chain = chainParam;

  // ── 2. Validate wallet ───────────────────────────────────────────────────────
  const walletParam = c.req.param('wallet');
  if (!isValidWalletAddress(chain, walletParam)) {
    return c.json(
      { error: `Invalid wallet address format for chain "${chain}"` },
      400
    );
  }
  const normalizedWallet = normalizeWallet(walletParam, chain === 'stellar');

  // ── 3. Cache check ───────────────────────────────────────────────────────────
  const cacheKey = `${chain}:${normalizedWallet}`;
  const now = Date.now();
  const cached = questCache.get(cacheKey, now);
  if (cached !== undefined) {
    c.header('Cache-Control', 'public, max-age=15');
    return c.json(cached);
  }

  if (!c.env?.DB) {
    return c.json({ error: 'Database not available' }, 503);
  }

  const db = c.env.DB;
  const nowSec = Math.floor(now / 1000);

  // ── 4. Fetch wallet-scoped data in parallel ──────────────────────────────────
  const [{ events, marketMeta }, existingAwards, spinPoints] = await Promise.all([
    fetchWalletScopedData(db, chain, walletParam),
    fetchWalletAwards(db, normalizedWallet, chain),
    fetchWalletSpinPoints(db, normalizedWallet, chain),
  ]);

  // Enrich market meta with MarketCreated block times from chain_events
  applyCreatedTimes(marketMeta, events);

  // ── 5. Evaluate all quest progress ───────────────────────────────────────────
  const progressMap = evaluateQuestsFull(events, marketMeta, normalizedWallet, chain, nowSec);

  // ── 6. Determine awards to insert (newly completed) ──────────────────────────
  const currentWeekId = getCurrentWeekId(nowSec);
  const nextReset = getNextWeeklyResetIso(nowSec);

  // Build a set of already-awarded (questId, periodKey) pairs
  const alreadyAwarded = new Set<string>(
    existingAwards.map((a) => `${a.quest_id}:${a.period_key}`)
  );

  const awardedNow = new Set<string>();

  for (const def of QUEST_DEFINITIONS) {
    const prog = progressMap[def.id];
    if (!prog) continue;
    if (prog.current < def.target) continue; // not completed yet

    const periodKey = def.period === 'weekly' ? currentWeekId : 'once';
    const awardKey = `${def.id}:${periodKey}`;

    if (alreadyAwarded.has(awardKey)) continue; // already persisted — skip

    // Try to insert; INSERT OR IGNORE is idempotent so concurrent calls are safe
    const inserted = await insertAward(db, normalizedWallet, chain, def.id, periodKey, def.points, nowSec);
    if (inserted) {
      awardedNow.add(awardKey);
    }
  }

  // ── 7. Re-fetch awards to include any just-inserted rows ─────────────────────
  // (also handles the case where a concurrent request inserted first)
  const finalAwards = await fetchWalletAwards(db, normalizedWallet, chain);

  // Build a map of (questId, periodKey) → awarded
  const awardedKeys = new Set<string>(
    finalAwards.map((a) => `${a.quest_id}:${a.period_key}`)
  );

  // ── 8. Build response ─────────────────────────────────────────────────────────
  let totalPoints = spinPoints;
  for (const a of finalAwards) {
    totalPoints += a.points;
  }

  const questsResponse: QuestProgress[] = QUEST_DEFINITIONS.map((def) => {
    const prog = progressMap[def.id] ?? { current: 0, target: def.target };
    const periodKey = def.period === 'weekly' ? currentWeekId : 'once';
    const awardKey = `${def.id}:${periodKey}`;
    const completed = awardedKeys.has(awardKey);
    const awardedNowFlag = awardedNow.has(awardKey);

    return {
      quest_id: def.id,
      title: def.title,
      description: def.description,
      points: def.points,
      period: def.period,
      current: completed ? def.target : Math.min(prog.current, def.target),
      target: def.target,
      completed,
      awarded_now: awardedNowFlag,
      next_reset: def.period === 'weekly' ? nextReset : null,
    };
  });

  const responseBody = {
    wallet: walletParam,
    chain,
    quests: questsResponse,
    total_points: totalPoints,
    next_weekly_reset: nextReset,
  };

  questCache.set(cacheKey, responseBody, CACHE_TTL_MS, now);
  c.header('Cache-Control', 'public, max-age=15');
  return c.json(responseBody);
});

export default questsRouter;
