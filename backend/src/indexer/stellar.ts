/**
 * indexer/stellar.ts
 *
 * Indexes PredictMeContract (Soroban) events from Stellar Testnet into D1 chain_events
 * and populates market_cache from MarketCreated payloads (falling back to get_market
 * once per new market if the event lacks metadata).
 *
 * Design:
 * - Reads indexer_state.last_block for "stellar" to find the resume ledger.
 * - Falls back to STELLAR_START_LEDGER (clamped to RPC oldestLedger) on first run.
 * - Uses Soroban RPC getEvents with cursor pagination and handles empty results.
 * - Decodes topics & values with @stellar/stellar-sdk (scValToNative).
 * - Preserves case-sensitive Stellar G... addresses (never lowercases).
 * - Stores amounts in stroops (7 decimals) as text strings — never floats.
 * - Inserts with INSERT OR IGNORE (idempotent on (chain, tx_hash, log_index)).
 * - Updates indexer_state per page AFTER rows are stored.
 */

import {
  rpc,
  Contract,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  Account,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

// ── Tuning constants ─────────────────────────────────────────────────────────

const DEFAULT_STELLAR_RPC_URL = 'https://soroban-testnet.stellar.org';
const EVENTS_PER_PAGE = 50;
const MAX_PAGES_PER_RUN = 5; // 1 getHealth + up to 5 getEvents = max 6 subrequests
const READONLY_SIMULATION_SOURCE =
  'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

// ── Types ────────────────────────────────────────────────────────────────────

export interface StellarIndexerEnv {
  DB: D1Database;
  STELLAR_RPC_URL?: string;
  SOROBAN_RPC_URL?: string;
  STELLAR_CONTRACT_ID?: string;
  MARKET_CONTRACT_ID?: string;
  STELLAR_START_LEDGER?: string;
  maxPages?: number;
}

export interface StellarMarketCreatedMeta {
  question?: string;
  outcomes?: string[];
  endTimestamp?: number;
  category?: string;
  resolutionCriteria?: string;
}

export interface DecodedStellarEvent {
  txHash: string;
  logIndex: number;
  blockNumber: number;
  blockTime: number;
  eventName: string;
  marketId: string;
  wallet: string | null;
  outcomeIndex: string | null;
  amount: string | null;
  marketMeta?: StellarMarketCreatedMeta;
}

export interface RawSorobanEvent {
  id?: string;
  txHash: string;
  ledger: number;
  ledgerClosedAt?: string;
  topic: Array<xdr.ScVal | string>;
  value: xdr.ScVal | string;
}

export interface StellarIndexerResult {
  pagesProcessed: number;
  eventsDecoded: number;
  rowsInserted: number;
  fromLedger: number;
  toLedger: number;
  skipped: boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function toScVal(input: xdr.ScVal | string): xdr.ScVal {
  if (typeof input === 'string') {
    return xdr.ScVal.fromXDR(input, 'base64');
  }
  return input;
}

function parseLogIndex(eventId?: string): number {
  if (!eventId) return 0;
  const parts = eventId.split('-');
  if (parts.length >= 2) {
    const parsed = Number.parseInt(parts[1], 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 0;
}

function parseLedgerClosedAt(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

async function readCheckpoint(db: D1Database): Promise<number | null> {
  const row = await db
    .prepare('SELECT last_block FROM indexer_state WHERE chain = ?')
    .bind('stellar')
    .first<{ last_block: number }>();
  return row?.last_block ?? null;
}

async function writeCheckpoint(db: D1Database, ledger: number): Promise<void> {
  await db
    .prepare(
      'INSERT INTO indexer_state (chain, last_block) VALUES (?, ?) ' +
        'ON CONFLICT(chain) DO UPDATE SET last_block = excluded.last_block',
    )
    .bind('stellar', ledger)
    .run();
}

/**
 * Decode a raw Soroban contract event into a normalized DecodedStellarEvent.
 * Returns null for unrecognized events.
 * Stellar G... addresses are preserved with their exact uppercase casing.
 */
export function decodeStellarEvent(ev: RawSorobanEvent): DecodedStellarEvent | null {
  if (!ev.topic || ev.topic.length < 2) return null;

  let eventName: string;
  let marketId: string;
  let topic2: unknown;
  let data: unknown;

  try {
    eventName = String(scValToNative(toScVal(ev.topic[0])));
    marketId = String(scValToNative(toScVal(ev.topic[1])));
    topic2 = ev.topic.length >= 3 ? scValToNative(toScVal(ev.topic[2])) : null;
    data = scValToNative(toScVal(ev.value));
  } catch {
    return null;
  }

  const base = {
    txHash: ev.txHash ?? '',
    logIndex: parseLogIndex(ev.id),
    blockNumber: Number(ev.ledger),
    blockTime: parseLedgerClosedAt(ev.ledgerClosedAt),
    marketId,
    wallet: null as string | null,
    outcomeIndex: null as string | null,
    amount: null as string | null,
  };

  switch (eventName) {
    case 'MarketCreated': {
      // Data tuple: (question, outcomes, end_timestamp, category, resolution_criteria)
      const arr = Array.isArray(data) ? data : [];
      const marketMeta: StellarMarketCreatedMeta = {
        question: typeof arr[0] === 'string' ? arr[0] : undefined,
        outcomes: Array.isArray(arr[1]) ? arr[1].map(String) : undefined,
        endTimestamp:
          typeof arr[2] === 'bigint' || typeof arr[2] === 'number'
            ? Number(arr[2])
            : undefined,
        category: typeof arr[3] === 'string' ? arr[3] : undefined,
        resolutionCriteria: typeof arr[4] === 'string' ? arr[4] : undefined,
      };
      return { ...base, eventName: 'MarketCreated', marketMeta };
    }

    case 'SharesBought': {
      // Topics: ("SharesBought", market_id, caller)
      // Data: (side, amount)
      const arr = Array.isArray(data) ? data : [];
      if (typeof topic2 !== 'string' || arr.length < 2) return null;
      return {
        ...base,
        eventName: 'SharesBought',
        wallet: topic2, // case-sensitive Stellar address
        outcomeIndex: String(arr[0]),
        amount: String(arr[1]),
      };
    }

    case 'MarketResolved': {
      // Topics: ("MarketResolved", market_id)
      // Data: outcome (u32)
      if (data === null || data === undefined) return null;
      return {
        ...base,
        eventName: 'MarketResolved',
        outcomeIndex: String(data),
      };
    }

    case 'MarketCancelled': {
      return { ...base, eventName: 'MarketCancelled' };
    }

    case 'WinningsClaimed': {
      // Topics: ("WinningsClaimed", market_id, caller)
      // Data: payout (i128)
      if (typeof topic2 !== 'string' || data === null || data === undefined) {
        return null;
      }
      return {
        ...base,
        eventName: 'WinningsClaimed',
        wallet: topic2, // case-sensitive Stellar address
        amount: String(data),
      };
    }

    case 'Refunded': {
      // Topics: ("Refunded", market_id, caller)
      // Data: total_refund (i128)
      if (typeof topic2 !== 'string' || data === null || data === undefined) {
        return null;
      }
      return {
        ...base,
        eventName: 'Refunded',
        wallet: topic2, // case-sensitive Stellar address
        amount: String(data),
      };
    }

    default:
      return null;
  }
}

async function fetchMarketFallbackFromContract(
  server: rpc.Server,
  contractId: string,
  marketId: string,
): Promise<StellarMarketCreatedMeta | null> {
  try {
    const idNum = Number.parseInt(marketId, 10);
    if (!Number.isInteger(idNum) || idNum <= 0) return null;

    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(new Account(READONLY_SIMULATION_SOURCE, '0'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(contract.call('get_market', nativeToScVal(idNum, { type: 'u32' })))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) return null;
    const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    if (!retval || retval.switch().name === 'scvVoid') return null;

    const state = scValToNative(retval) as Record<string, unknown> | null;
    if (!state) return null;

    return {
      question: typeof state.question === 'string' ? state.question : undefined,
      outcomes: Array.isArray(state.outcomes) ? state.outcomes.map(String) : undefined,
      endTimestamp:
        typeof state.end_timestamp === 'bigint' || typeof state.end_timestamp === 'number'
          ? Number(state.end_timestamp)
          : undefined,
      category: typeof state.category === 'string' ? state.category : undefined,
      resolutionCriteria:
        typeof state.resolution_criteria === 'string'
          ? state.resolution_criteria
          : undefined,
    };
  } catch {
    return null;
  }
}

async function upsertMarketCacheFromEvent(
  db: D1Database,
  row: DecodedStellarEvent,
  server: rpc.Server,
  contractId: string,
  fetchedMarkets: Set<string>,
): Promise<void> {
  const nowMs = Date.now();

  if (row.eventName === 'MarketCreated') {
    let meta = row.marketMeta;
    const needsFallback =
      !meta?.question ||
      !meta.outcomes ||
      meta.outcomes.length < 2 ||
      !meta.resolutionCriteria;

    if (needsFallback && !fetchedMarkets.has(row.marketId)) {
      fetchedMarkets.add(row.marketId);
      const fallback = await fetchMarketFallbackFromContract(
        server,
        contractId,
        row.marketId,
      );
      if (fallback) {
        meta = {
          question: meta?.question ?? fallback.question,
          outcomes: meta?.outcomes ?? fallback.outcomes,
          endTimestamp: meta?.endTimestamp ?? fallback.endTimestamp,
          category: meta?.category ?? fallback.category,
          resolutionCriteria: meta?.resolutionCriteria ?? fallback.resolutionCriteria,
        };
      }
    }

    const outcomes =
      meta?.outcomes && meta.outcomes.length >= 2 ? meta.outcomes : ['YES', 'NO'];
    const pools = outcomes.map(() => 0);
    const endTimeMs = meta?.endTimestamp
      ? meta.endTimestamp * 1000
      : (row.blockTime > 0 ? row.blockTime + 86_400 : Math.floor(nowMs / 1000)) * 1000;
    const question = meta?.question ?? `Market #${row.marketId}`;
    const category = meta?.category ?? 'General';
    const criteria = meta?.resolutionCriteria ?? null;

    await db
      .prepare(
        'INSERT INTO market_cache ' +
          '(id, market_id, chain, question, category, end_time, status, outcomes, pools, resolution_criteria, yes_pool, no_pool, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET ' +
          'question = excluded.question, category = excluded.category, end_time = excluded.end_time, ' +
          'outcomes = excluded.outcomes, resolution_criteria = COALESCE(excluded.resolution_criteria, market_cache.resolution_criteria), ' +
          'updated_at = excluded.updated_at',
      )
      .bind(
        `stellar:${row.marketId}`,
        row.marketId,
        'stellar',
        question,
        category,
        endTimeMs,
        'open',
        JSON.stringify(outcomes),
        JSON.stringify(pools),
        criteria,
        0,
        0,
        nowMs,
      )
      .run();
    return;
  }

  if (row.eventName === 'MarketResolved') {
    const idx =
      row.outcomeIndex !== null ? Number.parseInt(row.outcomeIndex, 10) : null;
    await db
      .prepare(
        'UPDATE market_cache SET status = ?, resolved_outcome_index = ?, updated_at = ? ' +
          'WHERE chain = ? AND market_id = ?',
      )
      .bind('resolved', Number.isFinite(idx) ? idx : null, nowMs, 'stellar', row.marketId)
      .run();
    return;
  }

  if (row.eventName === 'MarketCancelled') {
    await db
      .prepare(
        'UPDATE market_cache SET status = ?, updated_at = ? WHERE chain = ? AND market_id = ?',
      )
      .bind('cancelled', nowMs, 'stellar', row.marketId)
      .run();
  }
}

async function insertRows(
  db: D1Database,
  rows: DecodedStellarEvent[],
): Promise<number> {
  if (rows.length === 0) return 0;

  const stmt = db.prepare(
    'INSERT OR IGNORE INTO chain_events ' +
      '(chain, tx_hash, log_index, block_number, block_time, event_name, market_id, wallet, outcome_index, amount) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );

  const batch = rows.map((r) =>
    stmt.bind(
      'stellar',
      r.txHash,
      r.logIndex,
      r.blockNumber,
      r.blockTime,
      r.eventName,
      r.marketId,
      r.wallet,
      r.outcomeIndex,
      r.amount,
    ),
  );

  const results = await db.batch(batch);
  return results.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}

// ── Main exported function ───────────────────────────────────────────────────

/**
 * runStellarIndexer — indexes Stellar (Soroban) contract events into D1.
 * Exported so tests and the cron handler can call it directly.
 */
export async function runStellarIndexer(
  env: StellarIndexerEnv,
): Promise<StellarIndexerResult> {
  const rpcUrl =
    env.STELLAR_RPC_URL ?? env.SOROBAN_RPC_URL ?? DEFAULT_STELLAR_RPC_URL;
  const contractId = env.STELLAR_CONTRACT_ID ?? env.MARKET_CONTRACT_ID ?? '';

  if (!contractId) {
    console.warn('[stellar-indexer] STELLAR_CONTRACT_ID not configured — skipping');
    return {
      pagesProcessed: 0,
      eventsDecoded: 0,
      rowsInserted: 0,
      fromLedger: 0,
      toLedger: 0,
      skipped: true,
    };
  }

  const server = new rpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith('http://'),
  });

  const health = await server.getHealth();
  const latestLedger = Number((health as any).latestLedger ?? 0);
  const oldestLedger = Number((health as any).oldestLedger ?? 0);

  if (latestLedger <= 0) {
    return {
      pagesProcessed: 0,
      eventsDecoded: 0,
      rowsInserted: 0,
      fromLedger: 0,
      toLedger: 0,
      skipped: true,
    };
  }

  const checkpoint = await readCheckpoint(env.DB);
  const configuredStart = Number(env.STELLAR_START_LEDGER ?? String(oldestLedger));
  const rawStart = checkpoint !== null ? checkpoint + 1 : configuredStart;
  const startLedger = Math.max(rawStart, oldestLedger);

  if (startLedger > latestLedger) {
    return {
      pagesProcessed: 0,
      eventsDecoded: 0,
      rowsInserted: 0,
      fromLedger: startLedger,
      toLedger: latestLedger,
      skipped: true,
    };
  }

  const maxPages = env.maxPages ?? MAX_PAGES_PER_RUN;
  const fetchedMarkets = new Set<string>();

  let pagesProcessed = 0;
  let totalEventsDecoded = 0;
  let totalRowsInserted = 0;
  let cursor: string | undefined = undefined;
  let lastLedger = checkpoint ?? startLedger - 1;

  while (pagesProcessed < maxPages) {
    let response: rpc.Api.GetEventsResponse;
    try {
      const params: rpc.Server.GetEventsRequest = cursor
        ? {
            cursor,
            filters: [{ type: 'contract', contractIds: [contractId] }],
            limit: EVENTS_PER_PAGE,
          }
        : {
            startLedger,
            filters: [{ type: 'contract', contractIds: [contractId] }],
            limit: EVENTS_PER_PAGE,
          };
      response = await server.getEvents(params);
    } catch (err) {
      console.error('[stellar-indexer] getEvents failed:', err);
      break;
    }

    const rawEvents = response.events ?? [];
    const rows: DecodedStellarEvent[] = [];

    for (const ev of rawEvents) {
      const decoded = decodeStellarEvent(ev as unknown as RawSorobanEvent);
      if (!decoded) continue;
      rows.push(decoded);
      totalEventsDecoded++;
    }

    for (const row of rows) {
      try {
        await upsertMarketCacheFromEvent(env.DB, row, server, contractId, fetchedMarkets);
      } catch (err) {
        console.warn(`[stellar-indexer] market_cache upsert failed for #${row.marketId}:`, err);
      }
    }

    const inserted = await insertRows(env.DB, rows);
    totalRowsInserted += inserted;

    pagesProcessed++;

    if (rawEvents.length > 0) {
      const maxEventLedger = Math.max(...rawEvents.map((e) => Number(e.ledger)));
      lastLedger = Math.max(lastLedger, maxEventLedger);
    }

    const hasMore =
      Boolean(response.cursor) &&
      response.cursor !== cursor &&
      rawEvents.length >= EVENTS_PER_PAGE;

    if (!hasMore) {
      const rpcLatest = Number(response.latestLedger ?? latestLedger);
      lastLedger = Math.max(lastLedger, Math.min(rpcLatest, latestLedger));
      await writeCheckpoint(env.DB, lastLedger);
      break;
    }

    await writeCheckpoint(env.DB, lastLedger);
    cursor = response.cursor;
  }

  return {
    pagesProcessed,
    eventsDecoded: totalEventsDecoded,
    rowsInserted: totalRowsInserted,
    fromLedger: startLedger,
    toLedger: lastLedger,
    skipped: false,
  };
}
