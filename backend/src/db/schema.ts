import { sqliteTable, text, integer, real, unique } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  walletAddress: text('wallet_address').primaryKey(),
  handle: text('handle').unique(),
  avatar: text('avatar'),
  /**
   * Optimistic concurrency version counter.
   * Clients read this value and must echo it back on PUT /users/me.
   * The update is a no-op (0 rows affected) if the version has changed,
   * which the handler translates into a 409 Conflict response.
   */
  version: integer('version').notNull().default(0),
});

export const leaderboardSnapshots = sqliteTable('leaderboard_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  walletAddress: text('wallet_address'),
  rank: integer('rank'),
  score: real('score'),
  timestamp: integer('timestamp'),
});

export const quests = sqliteTable('quests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title'),
  description: text('description'),
  reward: integer('reward'),
});

export const marketCache = sqliteTable('market_cache', {
  id: text('id').primaryKey(),
  marketId: text('market_id'),
  chain: text('chain').notNull().default('stellar'),
  question: text('question').notNull(),
  category: text('category'),
  endTime: integer('end_time').notNull(),
  status: text('status').notNull(),
  outcomes: text('outcomes').notNull().default('["YES","NO"]'),
  pools: text('pools').notNull().default('[0,0]'),
  resolvedOutcomeIndex: integer('resolved_outcome_index'),
  resolutionCriteria: text('resolution_criteria'),
  // ── Deprecated binary columns (populated when outcomes.length === 2) ──
  yesPool: real('yes_pool').default(0),
  noPool: real('no_pool').default(0),
  resolvedOutcome: text('resolved_outcome'),
  updatedAt: integer('updated_at').notNull(),
});

export const priceHistory = sqliteTable('price_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  marketKey: text('market_key').notNull(),
  chain: text('chain').notNull(),
  marketId: text('market_id').notNull(),
  timestamp: integer('timestamp').notNull(),
  pools: text('pools').notNull(),
  totalPool: real('total_pool').notNull().default(0),
}, (t) => ({
  // Unique on (market_key, pools) — prevents duplicate snapshots when two
  // Worker instances sync simultaneously and both see the same pool state.
  uniqSnapshot: unique('price_history_market_key_pools_unique').on(t.marketKey, t.pools),
}));

/**
 * Server-side session registry.
 * Each row represents one active login event keyed by jti (JWT ID).
 * Used as the source of truth for idempotent login and future revocation.
 *
 * The INSERT is done with ON CONFLICT DO NOTHING so two concurrent login
 * requests with the same jti only produce one row — atomically.
 */
export const sessions = sqliteTable('sessions', {
  jti: text('jti').primaryKey(),          // sha-256 of (address:sig:ts)
  walletAddress: text('wallet_address').notNull(),
  issuedAt: integer('issued_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

/**
 * indexer_state — one row per chain, tracks the last fully processed block
 * so the event indexer can resume without re-scanning from genesis.
 */
export const indexerState = sqliteTable('indexer_state', {
  chain:     text('chain').primaryKey(),
  lastBlock: integer('last_block').notNull().default(0),
});

/**
 * chain_events — one row per on-chain log event.
 *
 * Column mapping from PredictionMarketERC20 events:
 *   SharesBought    → wallet=buyer,   outcomeIndex=outcomeIndex, amount=amount (base units)
 *   WinningsClaimed → wallet=claimer, outcomeIndex=NULL,         amount=payout (base units)
 *   Refunded        → wallet=user,    outcomeIndex=NULL,         amount=amount (base units)
 *   MarketCreated   → wallet=NULL,    outcomeIndex=NULL,         amount=NULL
 *   MarketResolved  → wallet=NULL,    outcomeIndex=winningOutcome (as text), amount=NULL
 *   MarketCancelled → wallet=NULL,    outcomeIndex=NULL,         amount=NULL
 *
 * Amounts are stored as text strings of token base units — never floating point.
 */
export const chainEvents = sqliteTable('chain_events', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  chain:        text('chain').notNull(),
  txHash:       text('tx_hash').notNull(),
  logIndex:     integer('log_index').notNull(),
  blockNumber:  integer('block_number').notNull(),
  blockTime:    integer('block_time').notNull(),   // Unix seconds
  eventName:    text('event_name').notNull(),
  marketId:     text('market_id').notNull(),
  wallet:       text('wallet'),                    // NULL where not applicable
  outcomeIndex: text('outcome_index'),             // string uint256 or NULL
  amount:       text('amount'),                    // token base units as string, or NULL
}, (t) => ({
  uniqLog: unique('chain_events_chain_tx_log_unique').on(t.chain, t.txHash, t.logIndex),
}));

/**
 * spin_results — one row per wallet × chain × UTC day.
 * spin_date is 'YYYY-MM-DD' in UTC.
 * UNIQUE(wallet, chain, spin_date) prevents double-awards.
 */
export const spinResults = sqliteTable('spin_results', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  wallet:    text('wallet').notNull(),
  chain:     text('chain').notNull(),
  spinDate:  text('spin_date').notNull(),   // 'YYYY-MM-DD'
  points:    integer('points').notNull(),
  createdAt: integer('created_at').notNull(), // Unix seconds
}, (t) => ({
  uniqSpin: unique('spin_results_wallet_chain_date_unique').on(
    t.wallet, t.chain, t.spinDate
  ),
}));

/**
 * quest_awards — one row per wallet × quest × period.
 * period_key is 'once' for lifetime quests or an ISO week ID like '2026-W44' for weekly.
 * The UNIQUE constraint makes INSERT OR IGNORE idempotent.
 */
export const questAwards = sqliteTable('quest_awards', {
  id:         integer('id').primaryKey({ autoIncrement: true }),
  wallet:     text('wallet').notNull(),
  chain:      text('chain').notNull(),
  questId:    text('quest_id').notNull(),
  periodKey:  text('period_key').notNull(),   // 'once' | '2026-W44'
  points:     integer('points').notNull(),
  awardedAt:  integer('awarded_at').notNull(), // Unix seconds
}, (t) => ({
  uniqAward: unique('quest_awards_wallet_chain_quest_period_unique').on(
    t.wallet, t.chain, t.questId, t.periodKey
  ),
}));


