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
import type { ChainEventInput } from '../stats/leaderboard';
import {
  QUEST_DEFINITIONS,
  evaluateQuestsFull,
  fetchWalletAwards,
  insertAward,
  getNextWeeklyResetIso,
  getCurrentWeekId,
  type QuestId,
  type QuestProgress,
} from '../stats/quests';

interface EnvBindings {
  DB?: D1Database;
}

// ── In-memory 15-second cache ───────────────────────────────────────────────

const CACHE_TTL_MS = 15_000;
const questCache = new Map<string, { data: unknown; expiresAt: number }>();

export function clearQuestCache(): void {
  questCache.clear();
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function fetchChainEventsForWallet(
  db: D1Database,
  chain: string
): Promise<ChainEventInput[]> {
  try {
    const result = await db
      .prepare(
        `SELECT chain, tx_hash as txHash, log_index as logIndex, block_number as blockNumber,
                block_time as blockTime, event_name as eventName, market_id as marketId,
                wallet, outcome_index as outcomeIndex, amount
         FROM chain_events
         WHERE chain = ?
         ORDER BY block_number ASC, log_index ASC`
      )
      .bind(chain)
      .all<ChainEventInput>();
    return result.results ?? [];
  } catch (err) {
    console.error(`[quests] Failed to fetch chain_events for ${chain}:`, err);
    return [];
  }
}

interface MarketMetaRow {
  market_id: string;
  outcomes: string;
  end_time: number;
}

async function fetchMarketMeta(
  db: D1Database,
  chain: string
): Promise<Map<string, { outcomeCount: number; createdTime: number | null; question: string }>> {
  const map = new Map<string, { outcomeCount: number; createdTime: number | null; question: string }>();
  try {
    // market_cache doesn't store creation time — that comes from the MarketCreated chain event.
    // We load question + outcome count from market_cache, then supplement creation time from
    // chain_events (MarketCreated rows) below.
    const result = await db
      .prepare(`SELECT market_id, outcomes, end_time FROM market_cache WHERE chain = ?`)
      .bind(chain)
      .all<MarketMetaRow>();
    for (const row of result.results ?? []) {
      let outcomeCount = 2;
      try {
        const arr = JSON.parse(row.outcomes);
        if (Array.isArray(arr)) outcomeCount = arr.length;
      } catch { /* keep default */ }
      map.set(row.market_id, { outcomeCount, createdTime: null, question: `Market #${row.market_id}` });
    }
  } catch (err) {
    console.error(`[quests] Failed to fetch market_cache for ${chain}:`, err);
  }
  return map;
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
  const normalizedWallet = walletParam.toLowerCase();

  // ── 3. Cache check ───────────────────────────────────────────────────────────
  const cacheKey = `${chain}:${normalizedWallet}`;
  const now = Date.now();
  const cached = questCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    c.header('Cache-Control', 'public, max-age=15');
    return c.json(cached.data);
  }

  if (!c.env?.DB) {
    return c.json({ error: 'Database not available' }, 503);
  }

  const db = c.env.DB;
  const nowSec = Math.floor(now / 1000);

  // ── 4. Fetch data in parallel ────────────────────────────────────────────────
  const [events, marketMeta, existingAwards] = await Promise.all([
    fetchChainEventsForWallet(db, chain),
    fetchMarketMeta(db, chain),
    fetchWalletAwards(db, normalizedWallet, chain),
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
  let totalPoints = 0;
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

  questCache.set(cacheKey, { data: responseBody, expiresAt: now + CACHE_TTL_MS });
  c.header('Cache-Control', 'public, max-age=15');
  return c.json(responseBody);
});

export default questsRouter;
