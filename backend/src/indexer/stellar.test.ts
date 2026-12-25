import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  decodeStellarEvent,
  runStellarIndexer,
  type RawSorobanEvent,
} from './stellar';
import { computeLeaderboard, computeWalletStats } from '../stats/leaderboard';
import { evaluateQuestsFull, minStakeFor } from '../stats/quests';

const CONTRACT_ID = 'CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ';
const ALICE = 'GD7WCBHEFPWKRZF7VWOSXXYZJ6KQAWLDU7BIP4FLJQGB6AFENWF6DIAQ';
const BOB = 'GB4SD5SL23X25NTZWPT6LNO6H35OINF3YKSBFQVWNV7JT4CWKJBN7OXG';

function makeRawEvent(opts: {
  id?: string;
  txHash: string;
  ledger: number;
  ledgerClosedAt?: string;
  topic: xdr.ScVal[];
  value: xdr.ScVal;
}): RawSorobanEvent {
  return {
    id: opts.id ?? `0000000000000000000-0000000000`,
    txHash: opts.txHash,
    ledger: opts.ledger,
    ledgerClosedAt: opts.ledgerClosedAt ?? '2026-12-19T10:46:05Z',
    topic: opts.topic,
    value: opts.value,
  };
}

// ── 1. decodeStellarEvent unit tests ─────────────────────────────────────────

describe('decodeStellarEvent', () => {
  it('decodes MarketCreated with full metadata', () => {
    const ev = makeRawEvent({
      id: '0027190158050811904-0000000000',
      txHash: 'tx-mc-1',
      ledger: 6330702,
      topic: [
        nativeToScVal('MarketCreated', { type: 'symbol' }),
        nativeToScVal(1, { type: 'u32' }),
      ],
      value: xdr.ScVal.scvVec([
        nativeToScVal('Will XLM hit $1?', { type: 'string' }),
        xdr.ScVal.scvVec([
          nativeToScVal('YES', { type: 'string' }),
          nativeToScVal('NO', { type: 'string' }),
        ]),
        nativeToScVal(1797677200, { type: 'u64' }),
        nativeToScVal('Crypto', { type: 'string' }),
        nativeToScVal('CoinGecko spot price at close', { type: 'string' }),
      ]),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('MarketCreated');
    expect(row!.marketId).toBe('1');
    expect(row!.blockNumber).toBe(6330702);
    expect(row!.logIndex).toBe(0);
    expect(row!.wallet).toBeNull();
    expect(row!.amount).toBeNull();
    expect(row!.marketMeta).toEqual({
      question: 'Will XLM hit $1?',
      outcomes: ['YES', 'NO'],
      endTimestamp: 1797677200,
      category: 'Crypto',
      resolutionCriteria: 'CoinGecko spot price at close',
    });
  });

  it('decodes SharesBought preserving exact uppercase Stellar address', () => {
    const ev = makeRawEvent({
      id: '0027190170935676928-0000000001',
      txHash: 'tx-sb-1',
      ledger: 6330705,
      topic: [
        nativeToScVal('SharesBought', { type: 'symbol' }),
        nativeToScVal(1, { type: 'u32' }),
        nativeToScVal(ALICE, { type: 'address' }),
      ],
      value: xdr.ScVal.scvVec([
        nativeToScVal(0, { type: 'u32' }),
        nativeToScVal(10_000_000n, { type: 'i128' }),
      ]),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('SharesBought');
    expect(row!.marketId).toBe('1');
    expect(row!.wallet).toBe(ALICE);
    expect(row!.wallet).not.toBe(ALICE.toLowerCase());
    expect(row!.outcomeIndex).toBe('0');
    expect(row!.amount).toBe('10000000');
    expect(row!.logIndex).toBe(1);
  });

  it('decodes MarketResolved', () => {
    const ev = makeRawEvent({
      txHash: 'tx-mr-1',
      ledger: 6330713,
      topic: [
        nativeToScVal('MarketResolved', { type: 'symbol' }),
        nativeToScVal(1, { type: 'u32' }),
      ],
      value: nativeToScVal(0, { type: 'u32' }),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('MarketResolved');
    expect(row!.marketId).toBe('1');
    expect(row!.outcomeIndex).toBe('0');
    expect(row!.wallet).toBeNull();
  });

  it('decodes MarketCancelled', () => {
    const ev = makeRawEvent({
      txHash: 'tx-mca-2',
      ledger: 6330727,
      topic: [
        nativeToScVal('MarketCancelled', { type: 'symbol' }),
        nativeToScVal(2, { type: 'u32' }),
      ],
      value: xdr.ScVal.scvVoid(),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('MarketCancelled');
    expect(row!.marketId).toBe('2');
    expect(row!.wallet).toBeNull();
    expect(row!.amount).toBeNull();
  });

  it('decodes WinningsClaimed preserving address case', () => {
    const ev = makeRawEvent({
      id: '0027190213885325312-0000000001',
      txHash: 'tx-wc-1',
      ledger: 6330715,
      topic: [
        nativeToScVal('WinningsClaimed', { type: 'symbol' }),
        nativeToScVal(1, { type: 'u32' }),
        nativeToScVal(ALICE, { type: 'address' }),
      ],
      value: nativeToScVal(20_000_000n, { type: 'i128' }),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('WinningsClaimed');
    expect(row!.wallet).toBe(ALICE);
    expect(row!.amount).toBe('20000000');
  });

  it('decodes Refunded preserving address case', () => {
    const ev = makeRawEvent({
      id: '0027190282604847104-0000000001',
      txHash: 'tx-rf-2',
      ledger: 6330731,
      topic: [
        nativeToScVal('Refunded', { type: 'symbol' }),
        nativeToScVal(2, { type: 'u32' }),
        nativeToScVal(BOB, { type: 'address' }),
      ],
      value: nativeToScVal(10_000_000n, { type: 'i128' }),
    });

    const row = decodeStellarEvent(ev);
    expect(row).not.toBeNull();
    expect(row!.eventName).toBe('Refunded');
    expect(row!.marketId).toBe('2');
    expect(row!.wallet).toBe(BOB);
    expect(row!.amount).toBe('10000000');
  });

  it('returns null for unrecognized events', () => {
    const ev = makeRawEvent({
      txHash: 'tx-other',
      ledger: 6330732,
      topic: [
        nativeToScVal('Transfer', { type: 'symbol' }),
        nativeToScVal(1, { type: 'u32' }),
      ],
      value: nativeToScVal(100n, { type: 'i128' }),
    });
    expect(decodeStellarEvent(ev)).toBeNull();
  });
});

// ── 2. runStellarIndexer idempotency & checkpoint tests ────────────────────────

function makeMockD1() {
  const chainEventsRows = new Map<string, Record<string, unknown>>();
  const marketCacheRows = new Map<string, Record<string, unknown>>();
  let checkpoint: number | null = null;

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('FROM indexer_state')) {
                return (checkpoint !== null ? { last_block: checkpoint } : null) as T;
              }
              return null as T;
            },
            async run() {
              if (sql.includes('INTO indexer_state')) {
                checkpoint = Number(args[1]);
                return { meta: { changes: 1 } };
              }
              if (sql.includes('INTO market_cache')) {
                const id = String(args[0]);
                marketCacheRows.set(id, {
                  id,
                  marketId: args[1],
                  chain: args[2],
                  question: args[3],
                  category: args[4],
                  endTime: args[5],
                  status: args[6],
                  outcomes: args[7],
                  pools: args[8],
                  resolutionCriteria: args[9],
                });
                return { meta: { changes: 1 } };
              }
              if (sql.includes('UPDATE market_cache')) {
                return { meta: { changes: 1 } };
              }
              if (sql.includes('INSERT OR IGNORE INTO chain_events')) {
                const key = `${args[0]}:${args[1]}:${args[2]}`;
                if (chainEventsRows.has(key)) return { meta: { changes: 0 } };
                chainEventsRows.set(key, {
                  chain: args[0],
                  txHash: args[1],
                  logIndex: args[2],
                  blockNumber: args[3],
                  blockTime: args[4],
                  eventName: args[5],
                  marketId: args[6],
                  wallet: args[7],
                  outcomeIndex: args[8],
                  amount: args[9],
                });
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 0 } };
            },
            _sql: sql,
            _args: args,
          };
        },
      };
    },
    async batch(stmts: Array<{ run: () => Promise<{ meta: { changes: number } }> }>) {
      const out = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
    _chainEvents: chainEventsRows,
    _marketCache: marketCacheRows,
    _getCheckpoint: () => checkpoint,
    _resetCheckpoint: (v: number | null) => {
      checkpoint = v;
    },
  };

  return db;
}

const mockGetHealth = vi.fn();
const mockGetEvents = vi.fn();

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: vi.fn().mockImplementation(() => ({
        getHealth: mockGetHealth,
        getEvents: mockGetEvents,
      })),
    },
  };
});

describe('runStellarIndexer', () => {
  beforeEach(() => {
    mockGetHealth.mockReset();
    mockGetEvents.mockReset();
  });

  it('skips when STELLAR_CONTRACT_ID is not configured', async () => {
    const db = makeMockD1();
    const res = await runStellarIndexer({ DB: db as unknown as D1Database });
    expect(res.skipped).toBe(true);
  });

  it('is idempotent and preserves Stellar address case + populates market_cache', async () => {
    const db = makeMockD1();
    const events = [
      makeRawEvent({
        id: '0027190158050811904-0000000000',
        txHash: 'hash-1',
        ledger: 6330702,
        topic: [
          nativeToScVal('MarketCreated', { type: 'symbol' }),
          nativeToScVal(1, { type: 'u32' }),
        ],
        value: xdr.ScVal.scvVec([
          nativeToScVal('Smoke test?', { type: 'string' }),
          xdr.ScVal.scvVec([
            nativeToScVal('YES', { type: 'string' }),
            nativeToScVal('NO', { type: 'string' }),
          ]),
          nativeToScVal(1797677200, { type: 'u64' }),
          nativeToScVal('smoke-test', { type: 'string' }),
          nativeToScVal('Admin resolves YES', { type: 'string' }),
        ]),
      }),
      makeRawEvent({
        id: '0027190170935676928-0000000001',
        txHash: 'hash-2',
        ledger: 6330705,
        topic: [
          nativeToScVal('SharesBought', { type: 'symbol' }),
          nativeToScVal(1, { type: 'u32' }),
          nativeToScVal(ALICE, { type: 'address' }),
        ],
        value: xdr.ScVal.scvVec([
          nativeToScVal(0, { type: 'u32' }),
          nativeToScVal(10_000_000n, { type: 'i128' }),
        ]),
      }),
    ];

    mockGetHealth.mockResolvedValue({
      latestLedger: 6330710,
      oldestLedger: 6317989,
    });
    mockGetEvents.mockResolvedValue({
      events,
      cursor: 'cursor-1',
      latestLedger: 6330710,
    });

    const r1 = await runStellarIndexer({
      DB: db as unknown as D1Database,
      STELLAR_CONTRACT_ID: CONTRACT_ID,
      STELLAR_START_LEDGER: '6330700',
    });

    expect(r1.skipped).toBe(false);
    expect(r1.eventsDecoded).toBe(2);
    expect(r1.rowsInserted).toBe(2);
    expect(db._getCheckpoint()).toBe(6330710);
    expect(db._marketCache.get('stellar:1')?.question).toBe('Smoke test?');
    expect(db._chainEvents.get('stellar:hash-2:1')?.wallet).toBe(ALICE);

    // Re-run over the same ledgers — INSERT OR IGNORE inserts 0 new rows
    db._resetCheckpoint(null);
    const r2 = await runStellarIndexer({
      DB: db as unknown as D1Database,
      STELLAR_CONTRACT_ID: CONTRACT_ID,
      STELLAR_START_LEDGER: '6330700',
    });
    expect(r2.eventsDecoded).toBe(2);
    expect(r2.rowsInserted).toBe(0);
    expect(db._chainEvents.size).toBe(2);
  });

  it('handles empty getEvents results cleanly and advances checkpoint', async () => {
    const db = makeMockD1();
    mockGetHealth.mockResolvedValue({
      latestLedger: 6330800,
      oldestLedger: 6317989,
    });
    mockGetEvents.mockResolvedValue({
      events: [],
      cursor: '0027190000-4294967295',
      latestLedger: 6330800,
    });

    const res = await runStellarIndexer({
      DB: db as unknown as D1Database,
      STELLAR_CONTRACT_ID: CONTRACT_ID,
      STELLAR_START_LEDGER: '6330750',
    });
    expect(res.skipped).toBe(false);
    expect(res.eventsDecoded).toBe(0);
    expect(res.rowsInserted).toBe(0);
    expect(db._getCheckpoint()).toBe(6330800);
  });
});

// ── 3. Leaderboard & Quest math with Stellar fixtures ────────────────────────

describe('Stellar leaderboard & quest math', () => {
  const stellarEvents = [
    // Market 1: ALICE bets 1 XLM YES, BOB bets 1 XLM NO, YES wins -> ALICE +1 XLM, BOB -1 XLM
    {
      chain: 'stellar',
      txHash: 't1',
      logIndex: 0,
      blockNumber: 6330702,
      blockTime: 1797677165,
      eventName: 'MarketCreated',
      marketId: '1',
    },
    {
      chain: 'stellar',
      txHash: 't2',
      logIndex: 1,
      blockNumber: 6330705,
      blockTime: 1797677180,
      eventName: 'SharesBought',
      marketId: '1',
      wallet: ALICE,
      outcomeIndex: '0',
      amount: '10000000', // 1 XLM
    },
    {
      chain: 'stellar',
      txHash: 't3',
      logIndex: 1,
      blockNumber: 6330708,
      blockTime: 1797677195,
      eventName: 'SharesBought',
      marketId: '1',
      wallet: BOB,
      outcomeIndex: '1',
      amount: '10000000', // 1 XLM
    },
    {
      chain: 'stellar',
      txHash: 't4',
      logIndex: 0,
      blockNumber: 6330713,
      blockTime: 1797677220,
      eventName: 'MarketResolved',
      marketId: '1',
      outcomeIndex: '0',
    },
    {
      chain: 'stellar',
      txHash: 't5',
      logIndex: 1,
      blockNumber: 6330715,
      blockTime: 1797677230,
      eventName: 'WinningsClaimed',
      marketId: '1',
      wallet: ALICE,
      amount: '20000000',
    },
    // Market 2: Cancelled market — must be excluded from leaderboard & profit stats
    {
      chain: 'stellar',
      txHash: 't6',
      logIndex: 0,
      blockNumber: 6330719,
      blockTime: 1797677250,
      eventName: 'MarketCreated',
      marketId: '2',
    },
    {
      chain: 'stellar',
      txHash: 't7',
      logIndex: 1,
      blockNumber: 6330722,
      blockTime: 1797677265,
      eventName: 'SharesBought',
      marketId: '2',
      wallet: BOB,
      outcomeIndex: '0',
      amount: '10000000',
    },
    {
      chain: 'stellar',
      txHash: 't8',
      logIndex: 0,
      blockNumber: 6330727,
      blockTime: 1797677290,
      eventName: 'MarketCancelled',
      marketId: '2',
    },
    {
      chain: 'stellar',
      txHash: 't9',
      logIndex: 1,
      blockNumber: 6330731,
      blockTime: 1797677310,
      eventName: 'Refunded',
      marketId: '2',
      wallet: BOB,
      amount: '10000000',
    },
  ];

  it('computes Stellar leaderboard preserving uppercase wallet addresses and excluding cancelled markets', () => {
    const entries = computeLeaderboard(stellarEvents, {
      season: 'all',
      minResolvedMarkets: 1,
      caseSensitiveWallets: true,
    });

    expect(entries).toHaveLength(2);
    expect(entries[0].wallet).toBe(ALICE);
    expect(entries[0].netProfit).toBe(10_000_000n);
    expect(entries[0].wins).toBe(1);
    expect(entries[0].resolvedMarketsCount).toBe(1);

    expect(entries[1].wallet).toBe(BOB);
    expect(entries[1].netProfit).toBe(-10_000_000n);
    expect(entries[1].wins).toBe(0);
    expect(entries[1].resolvedMarketsCount).toBe(1);

    // Lowercased Stellar address must NOT match
    const wrongCase = computeWalletStats(stellarEvents, ALICE.toLowerCase(), {
      season: 'all',
      minResolvedMarkets: 1,
      caseSensitiveWallets: true,
    });
    expect(wrongCase.resolvedMarketsCount).toBe(0);
  });

  it('evaluates Stellar quests with MIN_QUEST_STAKE = 1 XLM (10_000_000 stroops)', () => {
    expect(minStakeFor('stellar')).toBe(10_000_000n);

    const meta = new Map([
      ['1', { outcomeCount: 2, createdTime: 1797677165, question: 'M1' }],
      ['2', { outcomeCount: 2, createdTime: 1797677250, question: 'M2' }],
    ]);

    const aliceQuests = evaluateQuestsFull(stellarEvents, meta, ALICE, 'stellar', 1797677310);
    expect(aliceQuests.first_prediction.current).toBe(1);
    expect(aliceQuests.first_claim.current).toBe(1);
    expect(aliceQuests.early_bird.current).toBe(1);
    expect(aliceQuests.three_profitable.current).toBe(1);

    // Dust bet (< 1 XLM) must not qualify
    const dustEvents = [
      {
        chain: 'stellar',
        txHash: 'dust-1',
        logIndex: 0,
        blockNumber: 6330800,
        blockTime: 1797678000,
        eventName: 'SharesBought',
        marketId: '3',
        wallet: ALICE,
        outcomeIndex: '0',
        amount: '9999999', // 1 stroop below 1 XLM
      },
    ];
    const dustQuests = evaluateQuestsFull(dustEvents, meta, ALICE, 'stellar', 1797678000);
    expect(dustQuests.first_prediction.current).toBe(0);
  });
});
