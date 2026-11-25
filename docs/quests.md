# Quests System

Quests reward wallets for meaningful on-chain activity. Progress is derived
entirely from `chain_events` and `market_cache` — no contract changes are
needed.

---

## Endpoints

### `GET /quests?chain=<chain>`

Returns all quest definitions (no wallet needed, no DB query).

**Query params**

| Param | Required | Values |
|---|---|---|
| `chain` | yes | `avalanche` \| `sonic` \| `stellar` |

**Response**

```json
{
  "quests": [
    {
      "id": "first_prediction",
      "title": "First Prediction",
      "description": "Place your first qualifying prediction on any market.",
      "points": 50,
      "period": "once",
      "target": 1
    }
  ]
}
```

---

### `GET /quests/:wallet?chain=<chain>`

Evaluates the wallet's current quest progress, idempotently persists any
newly completed awards, and returns the full report.

**Query params**

| Param | Required | Values |
|---|---|---|
| `chain` | yes | `avalanche` \| `sonic` \| `stellar` |

**Validation**
- EVM chains (`avalanche`, `sonic`): wallet must match `/^0x[a-fA-F0-9]{40}$/`
- Stellar: wallet must match `/^G[A-Z0-9]{55}$/`
- Unknown chain → `400`
- Invalid address format → `400`

**Response (200)**

```json
{
  "wallet": "0xabc...123",
  "chain": "avalanche",
  "total_points": 300,
  "next_weekly_reset": "2026-12-07T00:00:00.000Z",
  "quests": [
    {
      "quest_id": "first_prediction",
      "title": "First Prediction",
      "description": "Place your first qualifying prediction on any market.",
      "points": 50,
      "period": "once",
      "current": 1,
      "target": 1,
      "completed": true,
      "awarded_now": false,
      "next_reset": null
    },
    {
      "quest_id": "weekly_player",
      "title": "Weekly Player",
      "description": "Bet in 5 different markets in the current UTC week.",
      "points": 100,
      "period": "weekly",
      "current": 3,
      "target": 5,
      "completed": false,
      "awarded_now": false,
      "next_reset": "2026-12-07T00:00:00.000Z"
    }
  ]
}
```

**Caching**: 15 seconds per `(wallet, chain)` in-memory.

---

## Quest Definitions

All quest definitions live in `src/stats/quests.ts` as a typed config array.
They are never stored in the database.

| Quest ID | Title | Points | Period | Rule |
|---|---|---|---|---|
| `first_prediction` | First Prediction | 50 | once | Any qualifying `SharesBought` by the wallet |
| `three_markets` | Explorer | 100 | once | Qualifying bets in 3 distinct markets |
| `multi_outcome` | Multi-Outcome Master | 50 | once | Qualifying bet in a market with ≥ 3 outcomes |
| `first_claim` | First Claim | 100 | once | Any `WinningsClaimed` event by the wallet |
| `early_bird` | Early Bird | 50 | once | Qualifying bet placed ≤ 60 minutes after `MarketCreated` |
| `three_profitable` | Consistent Winner | 200 | once | 3 resolved markets where the wallet's entitled payout > total stake |
| `weekly_player` | Weekly Player | 100 | weekly | Qualifying bets in 5 distinct markets within the current UTC week |

---

## Rules

### Qualifying stake (dust filter)

A `SharesBought` event only counts toward any quest if its `amount` is **at or
above** the minimum qualifying stake for that chain:

| Chain | Min stake | Token |
|---|---|---|
| Avalanche | `10_000_000_000_000_000` (0.01 AVAX) | native AVAX, 18 decimals |
| Sonic | `100_000` (0.1 mUSDC) | ERC-20, 6 decimals |

Amounts are always `bigint` — never floats.

### Win rule (`three_profitable`)

Identical to the leaderboard stats module:

```
entitled_payout = (wallet_winning_stake × total_pool) / winning_outcome_pool   [BigInt]
net_profit      = entitled_payout − wallet_total_stake
isWin           = entitled_payout > wallet_total_stake
```

- Winning is determined from the `MarketResolved` event's `outcomeIndex`.
- Unclaimed winners count the same as claimed winners.
- Backing all sides with equal amounts → payout = stake → `isWin = false`.
- **Cancelled markets never count**, even if the wallet had a bet in them.

### Weekly quest (`weekly_player`)

- A "week" is an **ISO 8601 UTC week** starting Monday 00:00:00 UTC.
- Week ID format: `YYYY-Www` (e.g. `2026-W48`).
- Each wallet's `weekly_player` award is stored with `period_key = <weekId>`.
- A new award can be earned every week. The prior week's award is never
  revoked.
- `next_reset` in the response is the ISO timestamp of the next Monday
  00:00:00 UTC.

### Once quests

Stored with `period_key = 'once'`. The `UNIQUE(wallet, chain, quest_id,
period_key)` constraint ensures they can only ever be awarded once regardless
of how many times the endpoint is called.

---

## Database

### Migration: `0005_quest_awards.sql`

```sql
CREATE TABLE IF NOT EXISTS quest_awards (
  id          INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  wallet      TEXT    NOT NULL,
  chain       TEXT    NOT NULL,
  quest_id    TEXT    NOT NULL,
  period_key  TEXT    NOT NULL,
  points      INTEGER NOT NULL,
  awarded_at  INTEGER NOT NULL,

  UNIQUE (wallet, chain, quest_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_quest_awards_wallet_chain
  ON quest_awards (wallet, chain);
```

`period_key` is `'once'` for lifetime quests or an ISO week string like
`'2026-W48'` for weekly quests.

### Why INSERT OR IGNORE?

Awards are written with `INSERT OR IGNORE`. On a repeated call (or concurrent
call), the unique constraint fires silently and `meta.changes = 0` — no
duplicate row, no error, idempotent response.

---

## Evaluation flow

Evaluation happens **on request** (not in the cron indexer), so the indexer's
subrequest budget is unaffected.

```
GET /quests/:wallet?chain=avalanche
  │
  ├─ Validate chain + wallet address
  ├─ Check 15-second in-memory cache
  │
  ├─ Fetch in parallel:
  │     chain_events WHERE chain = ?       (all events, all types)
  │     market_cache  WHERE chain = ?      (outcome counts)
  │     quest_awards  WHERE wallet = ?     (existing awards)
  │
  ├─ applyCreatedTimes() — enrich meta with MarketCreated blockTimes
  │
  ├─ evaluateQuestsFull()  — pure function, returns progress map
  │
  ├─ For each completed quest not yet awarded:
  │     INSERT OR IGNORE INTO quest_awards (...)
  │
  ├─ Re-fetch quest_awards to include any just-inserted rows
  │
  └─ Build + cache response
```

---

## Source files

| File | Purpose |
|---|---|
| `src/stats/quests.ts` | Quest definitions, evaluation engine, DB helpers |
| `src/stats/quests.test.ts` | 33 unit tests (pure, no DB) |
| `src/routes/quests.ts` | Hono router: `GET /quests`, `GET /quests/:wallet` |
| `src/routes/quests.test.ts` | 13 route-level integration tests (mock D1) |
| `migrations/0005_quest_awards.sql` | D1 migration |
