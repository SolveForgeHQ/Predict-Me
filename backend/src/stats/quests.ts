/**
 * stats/quests.ts
 *
 * Quest definitions, evaluation, and award management.
 * Pure functions + a thin D1 persistence layer.
 *
 * Rules (see docs/quests.md for the full spec):
 * - All amounts are BigInt base units, never floats.
 * - Only SharesBought with amount >= MIN_QUEST_STAKE[chain] count.
 * - Cancelled markets never count for three_profitable.
 * - Win = entitled_payout > total_stake (same rule as the leaderboard stats module).
 * - Awards are INSERT OR IGNORE — idempotent, no double-award possible.
 */

import { getSeasonWeekId, normalizeWallet, type ChainEventInput } from './leaderboard';

// ── Quest definitions (typed config, not database) ──────────────

export type QuestId =
  | 'first_prediction'
  | 'three_markets'
  | 'multi_outcome'
  | 'first_claim'
  | 'early_bird'
  | 'three_profitable'
  | 'weekly_player';

export type QuestPeriod = 'once' | 'weekly';

export interface QuestDefinition {
  id: QuestId;
  title: string;
  description: string;
  points: number;
  period: QuestPeriod;
  /** Progress target — number of qualifying actions/markets needed. */
  target: number;
}

export const QUEST_DEFINITIONS: QuestDefinition[] = [
  {
    id: 'first_prediction',
    title: 'First Prediction',
    description: 'Place your first qualifying prediction on any market.',
    points: 50,
    period: 'once',
    target: 1,
  },
  {
    id: 'three_markets',
    title: 'Explorer',
    description: 'Bet in 3 different markets.',
    points: 100,
    period: 'once',
    target: 3,
  },
  {
    id: 'multi_outcome',
    title: 'Multi-Outcome Master',
    description: 'Bet in a market with 3 or more outcomes.',
    points: 50,
    period: 'once',
    target: 1,
  },
  {
    id: 'first_claim',
    title: 'First Claim',
    description: 'Claim winnings from any resolved market.',
    points: 100,
    period: 'once',
    target: 1,
  },
  {
    id: 'early_bird',
    title: 'Early Bird',
    description: 'Place a bet within 60 minutes of a market being created.',
    points: 50,
    period: 'once',
    target: 1,
  },
  {
    id: 'three_profitable',
    title: 'Consistent Winner',
    description: 'Win 3 resolved markets (net positive payout).',
    points: 200,
    period: 'once',
    target: 3,
  },
  {
    id: 'weekly_player',
    title: 'Weekly Player',
    description: 'Bet in 5 different markets in the current UTC week.',
    points: 100,
    period: 'weekly',
    target: 5,
  },
];

// ── Config constants ───────────────────────────────────────────

/**
 * Minimum qualifying stake per chain, in token base units (BigInt, never float).
 * - Avalanche: 0.01 AVAX = 10^16 wei (18 decimals)
 * - Sonic:    0.1  USDC = 10^5 base units (6 decimals)
 * - Stellar:  1    XLM  = 10^7 stroops (7 decimals)
 */
export const MIN_QUEST_STAKE: Record<string, bigint> = {
  avalanche: 10_000_000_000_000_000n, // 0.01 AVAX
  sonic: 100_000n,                     // 0.1 USDC
  stellar: 10_000_000n,                // 1 XLM
};

/** Dust-stake multiplier of the minimum, used in tests to construct qualifying/dust bets. */
export function minStakeFor(chain: string): bigint {
  return MIN_QUEST_STAKE[chain] ?? 0n;
}

/** Window within which a bet qualifies for early_bird, in seconds. */
export const EARLY_BIRD_WINDOW_SEC = 60 * 60; // 60 minutes

// ── Progress evaluation types ──────────────────────────────────

export interface QuestProgress {
  quest_id: QuestId;
  title: string;
  description: string;
  points: number;
  period: QuestPeriod;
  current: number;
  target: number;
  completed: boolean;
  /** True if this quest was awarded in THIS evaluation call (vs previously). */
  awarded_now: boolean;
  /** ISO timestamp when the weekly quest window resets. Null for once-quests. */
  next_reset: string | null;
}

export interface QuestWalletReport {
  wallet: string;
  chain: string;
  quests: QuestProgress[];
  total_points: number;
  next_weekly_reset: string;
}

// ── Evaluation engine (pure — no DB calls) ────────────────────

/**
 * Compute a wallet's quest progress from its chain events.
 *
 * @param events  All chain_events rows for the chain (already filtered by chain).
 * @param wallet  The wallet address to evaluate (case-insensitive match on EVM).
 * @param chain   Chain name ('avalanche' | 'sonic').
 */
export function evaluateQuests(
  events: ChainEventInput[],
  wallet: string,
  chain: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Record<QuestId, { current: number; target: number }> {
  // Stellar addresses are case-sensitive — never lowercase them.
  const caseSensitive = chain === 'stellar';
  const w = caseSensitive ? wallet : wallet.toLowerCase();
  const walletMatches = (addr: string) =>
    caseSensitive ? addr === w : addr.toLowerCase() === w;
  const minStake = minStakeFor(chain);
  const currentWeek = getSeasonWeekId(nowSec);

  // Market-level state built from all events.
  interface MarketState {
    chain: string;
    marketId: string;
    createdTime: number | null;
    isCancelled: boolean;
    resolvedEvent: ChainEventInput | null;
    /** Stake by outcome for ALL wallets (for win determination). */
    poolByOutcome: Map<string, bigint>;
    totalPool: bigint;
    walletStakeByOutcome: Map<string, bigint>;
    walletTotalStake: bigint;
  }

  const markets = new Map<string, MarketState>();
  const getMarket = (key: string): MarketState => {
    let m = markets.get(key);
    if (!m) {
      m = {
        chain,
        marketId: key,
        createdTime: null,
        isCancelled: false,
        resolvedEvent: null,
        poolByOutcome: new Map(),
        totalPool: 0n,
        walletStakeByOutcome: new Map(),
        walletTotalStake: 0n,
      };
      markets.set(key, m);
    }
    return m;
  };

  const walletClaims = new Set<string>(); // market keys the wallet claimed
  let claimedAny = false;

  for (const ev of events) {
    const key = ev.marketId;
    const m = getMarket(key);

    switch (ev.eventName) {
      case 'MarketCreated': {
        m.createdTime = ev.blockTime;
        break;
      }
      case 'MarketCancelled': {
        m.isCancelled = true;
        break;
      }
      case 'MarketResolved': {
        m.resolvedEvent = ev;
        break;
      }
      case 'SharesBought': {
        const amt = BigInt(ev.amount ?? '0');
        m.totalPool += amt;
        const oi = String(ev.outcomeIndex ?? '0');
        m.poolByOutcome.set(oi, (m.poolByOutcome.get(oi) ?? 0n) + amt);
        if (ev.wallet && walletMatches(ev.wallet)) {
          m.walletStakeByOutcome.set(oi, (m.walletStakeByOutcome.get(oi) ?? 0n) + amt);
          m.walletTotalStake += amt;
        }
        break;
      }
      case 'WinningsClaimed': {
        if (ev.wallet && walletMatches(ev.wallet)) {
          walletClaims.add(key);
          claimedAny = true;
        }
        break;
      }
    }
  }

  // ── Per-quest counters ────────────────────────────────────

  const qualifyingBuys: { marketKey: string; outcomeCount: number; blockTime: number; marketCreatedTime: number | null }[] = [];

  for (const [key, m] of markets.entries()) {
    if (m.walletTotalStake === 0n) continue;
    // Any single qualifying buy in this market counts.
    // We approximate the qualifying check: the wallet's total stake in the market
    // is at least MIN_QUEST_STAKE (a wallet betting ≥ min in the market overall).
    // NOTE: stricter per-event check is done in the second pass below.
  }

  // Second pass: per-event qualification for quests that need individual bets
  const betsByMarket = new Set<string>();        // distinct markets with a qualifying bet
  const multiOutcomeMarkets = new Set<string>(); // markets with ≥3 outcomes where wallet has qualifying bet
  let firstBetTime: number | null = null;
  let earlyBird = false;
  const weeklyMarkets = new Set<string>();

  // Determine outcome count per market from pools (poolByOutcome keys) —
  // but pools may have zero-stake outcomes, so prefer the market_cache data passed in.
  // The route passes marketOutcomeCounts; evaluation here uses poolByOutcome as a floor.

  for (const ev of events) {
    if (ev.eventName !== 'SharesBought') continue;
    if (!ev.wallet || !walletMatches(ev.wallet)) continue;
    const amt = BigInt(ev.amount ?? '0');
    if (amt < minStake) continue; // dust — ignore

    const key = ev.marketId;
    betsByMarket.add(key);
    if (firstBetTime === null || ev.blockTime < firstBetTime) firstBetTime = ev.blockTime;

    // early_bird: bet within 60 minutes of market creation
    const m = markets.get(key);
    if (m && m.createdTime !== null && ev.blockTime - m.createdTime <= EARLY_BIRD_WINDOW_SEC) {
      earlyBird = true;
    }

    // weekly_player: distinct markets this week
    if (getSeasonWeekId(ev.blockTime) === currentWeek) {
      weeklyMarkets.add(key);
    }
  }

  // multi_outcome: needs outcome count per market — computed by caller via
  // marketOutcomeCount(key) which reads market_cache. We re-derive from poolByOutcome
  // as a fallback, but the route supplies authoritative counts via a side-channel.
  // For purity, evaluateQuests uses counts derived from poolByOutcome (floor of real count).
  // The route passes a richer evaluator below (evaluateQuestsWithMeta).

  // first_claim
  // claimedAny computed above.

  // three_profitable — same win rule as leaderboard stats
  let wins = 0;
  for (const [key, m] of markets.entries()) {
    if (m.isCancelled) continue; // cancelled markets never count
    if (!m.resolvedEvent || m.resolvedEvent.outcomeIndex === null || m.resolvedEvent.outcomeIndex === undefined) continue;
    if (m.walletTotalStake === 0n) continue;

    const winningOutcome = String(m.resolvedEvent.outcomeIndex);
    const walletWinningStake = m.walletStakeByOutcome.get(winningOutcome) ?? 0n;
    const winningPool = m.poolByOutcome.get(winningOutcome) ?? 0n;

    let entitledPayout = 0n;
    if (winningPool > 0n && walletWinningStake > 0n) {
      entitledPayout = (walletWinningStake * m.totalPool) / winningPool;
    }
    if (entitledPayout > m.walletTotalStake) {
      wins += 1;
    }
  }

  return {
    first_prediction: {
      current: firstBetTime !== null ? 1 : 0,
      target: 1,
    },
    three_markets: {
      current: betsByMarket.size,
      target: 3,
    },
    multi_outcome: {
      current: 0, // filled by caller (needs market_cache outcome counts)
      target: 1,
    },
    first_claim: {
      current: claimedAny ? 1 : 0,
      target: 1,
    },
    early_bird: {
      current: earlyBird ? 1 : 0,
      target: 1,
    },
    three_profitable: {
      current: wins,
      target: 3,
    },
    weekly_player: {
      current: weeklyMarkets.size,
      target: 5,
    },
  };
}

/**
 * Complete evaluation including market_cache metadata (outcome counts, creation times).
 * This is the authoritative entry point used by the route.
 */
export function evaluateQuestsFull(
  events: ChainEventInput[],
  marketMeta: Map<string, { outcomeCount: number; createdTime: number | null; question: string }>,
  wallet: string,
  chain: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Record<QuestId, { current: number; target: number }> {
  const base = evaluateQuests(events, wallet, chain, nowSec);
  const caseSensitive = chain === 'stellar';
  const w = normalizeWallet(wallet, caseSensitive);
  const minStake = minStakeFor(chain);

  // multi_outcome: markets with ≥3 outcomes where wallet placed a qualifying bet
  const multiOutcomeMarkets = new Set<string>();
  for (const ev of events) {
    if (ev.eventName !== 'SharesBought') continue;
    if (!ev.wallet || normalizeWallet(ev.wallet, caseSensitive) !== w) continue;
    const amt = BigInt(ev.amount ?? '0');
    if (amt < minStake) continue;
    const meta = marketMeta.get(ev.marketId);
    const outcomeCount = meta?.outcomeCount ?? 2;
    if (outcomeCount >= 3) {
      multiOutcomeMarkets.add(ev.marketId);
    }
  }
  base.multi_outcome = { current: multiOutcomeMarkets.size, target: 1 };

  return base;
}

// ── Award persistence ──────────────────────────────────────────

export interface QuestAwardRow {
  id: number;
  wallet: string;
  chain: string;
  quest_id: string;
  period_key: string;
  points: number;
  awarded_at: number;
}

/**
 * Reads all existing awards for a wallet+chain.
 */
export async function fetchWalletAwards(
  db: D1Database,
  wallet: string,
  chain: string
): Promise<QuestAwardRow[]> {
  const normalized = normalizeWallet(wallet, chain === 'stellar');
  const result = await db
    .prepare(
      `SELECT id, wallet, chain, quest_id, period_key, points, awarded_at
       FROM quest_awards
       WHERE wallet = ? AND chain = ?`
    )
    .bind(normalized, chain)
    .all<QuestAwardRow>();
  return result.results ?? [];
}

/**
 * Idempotently inserts an award. Returns true if a new row was inserted, false if it already existed.
 * Uses INSERT OR IGNORE + changes() — atomic, race-safe.
 */
export async function insertAward(
  db: D1Database,
  wallet: string,
  chain: string,
  questId: QuestId,
  periodKey: string,
  points: number,
  nowSec: number
): Promise<boolean> {
  const normalized = normalizeWallet(wallet, chain === 'stellar');
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO quest_awards (wallet, chain, quest_id, period_key, points, awarded_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(normalized, chain, questId, periodKey, points, nowSec)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

// ── Next weekly reset ─────────────────────────────────────────

/**
 * Returns the ISO timestamp of the next Monday 00:00:00 UTC (the weekly reset boundary).
 */
export function getNextWeeklyResetIso(nowSec: number): string {
  const ms = nowSec * 1000;
  const d = new Date(ms);
  const dayOfWeek = d.getUTCDay() || 7; // 1=Mon .. 7=Sun
  // Days until next Monday: if today is Monday, reset is 7 days away (next Monday).
  const daysUntilMonday = ((8 - dayOfWeek) % 7) || 7;
  const nextMonday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysUntilMonday, 0, 0, 0);
  return new Date(nextMonday).toISOString();
}

/**
 * Returns the current ISO week id (e.g. '2026-W44') for a Unix-seconds timestamp.
 * Delegates to the leaderboard's getSeasonWeekId for consistency.
 */
export function getCurrentWeekId(nowSec: number): string {
  return getSeasonWeekId(nowSec);
}
