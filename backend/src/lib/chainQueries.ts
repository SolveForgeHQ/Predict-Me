/**
 * Wallet-scoped D1 query helpers for chain_events and market_cache.
 *
 * Avoids scanning all chain_events for a chain when serving single-wallet
 * endpoints (/quests/:wallet, /profile/:wallet). First resolves the distinct
 * market_ids touched by the wallet using idx_chain_events_chain_wallet, then
 * fetches events and metadata for only those markets in D1-safe bind chunks.
 */

import type { ChainEventInput } from '../stats/leaderboard';

// D1 allows max 100 bound parameters per query; leave headroom for fixed bindings.
const MARKET_ID_CHUNK_SIZE = 80;

export interface MarketCacheRow {
  market_id: string;
  question: string;
  outcomes: string;
  status: string;
  resolved_outcome_index: number | null;
  end_time: number;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Returns the distinct market_ids that `wallet` has emitted any event in on `chain`.
 */
export async function fetchWalletTouchedMarketIds(
  db: D1Database,
  chain: string,
  walletParam: string,
): Promise<string[]> {
  const isStellar = chain === 'stellar';
  const lower = walletParam.toLowerCase();
  // Indexers store EVM addresses in lowercase; Stellar addresses are case-sensitive uppercase StrKeys.
  const useDualCase = !isStellar && lower !== walletParam;
  const sql = useDualCase
    ? `SELECT DISTINCT market_id FROM chain_events WHERE chain = ? AND wallet IN (?, ?)`
    : `SELECT DISTINCT market_id FROM chain_events WHERE chain = ? AND wallet = ?`;
  const stmt = db.prepare(sql);
  const res = useDualCase
    ? await stmt.bind(chain, lower, walletParam).all<{ market_id: string }>()
    : await stmt.bind(chain, isStellar ? walletParam : lower).all<{ market_id: string }>();

  const seen = new Set<string>();
  for (const row of res.results ?? []) {
    if (row.market_id !== undefined && row.market_id !== null) {
      seen.add(String(row.market_id));
    }
  }
  return [...seen];
}

/**
 * Fetches all chain_events ONLY for the specified market_ids on `chain`.
 * Returns [] immediately if marketIds is empty (zero D1 reads).
 */
export async function fetchEventsForMarkets(
  db: D1Database,
  chain: string,
  marketIds: string[],
): Promise<ChainEventInput[]> {
  if (marketIds.length === 0) return [];

  const allEvents: ChainEventInput[] = [];
  for (const chunk of chunkArray(marketIds, MARKET_ID_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(
        `SELECT chain, tx_hash as txHash, log_index as logIndex, block_number as blockNumber,
                block_time as blockTime, event_name as eventName, market_id as marketId,
                wallet, outcome_index as outcomeIndex, amount
         FROM chain_events
         WHERE chain = ? AND market_id IN (${placeholders})
         ORDER BY block_number ASC, log_index ASC`
      )
      .bind(chain, ...chunk)
      .all<ChainEventInput>();
    for (const row of res.results ?? []) {
      allEvents.push(row);
    }
  }

  if (marketIds.length > MARKET_ID_CHUNK_SIZE) {
    allEvents.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  }
  return allEvents;
}

/**
 * Fetches market_cache rows ONLY for the specified market_ids on `chain`.
 */
export async function fetchMarketCacheByIds(
  db: D1Database,
  chain: string,
  marketIds: string[],
): Promise<MarketCacheRow[]> {
  if (marketIds.length === 0) return [];

  const rows: MarketCacheRow[] = [];
  for (const chunk of chunkArray(marketIds, MARKET_ID_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(
        `SELECT market_id, question, outcomes, status, resolved_outcome_index, end_time
         FROM market_cache
         WHERE chain = ? AND market_id IN (${placeholders})`
      )
      .bind(chain, ...chunk)
      .all<MarketCacheRow>();
    for (const row of res.results ?? []) {
      rows.push(row);
    }
  }
  return rows;
}
