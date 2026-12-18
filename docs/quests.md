# Quests System

Quests reward wallets with non-monetary status points for verified on-chain activity. Progress is derived entirely from `chain_events` and `market_cache` — no contract changes are needed.

> **Disclaimer:** Points have no cash value and are for status only. `Spin the Wheel` (alongside `Daily Spin`, `High Volume Trader`, and `Top 10 Finish`) is still in progress and shown as coming soon in the UI.

---

## Endpoints

### `GET /quests?chain=<chain>`

Returns all 7 live quest definitions (no wallet needed, no DB query).

**Query params**

| Param | Required | Values |
|---|---|---|
| `chain` | optional | `avalanche` \| `sonic` |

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

Evaluates the wallet's current quest progress, idempotently persists any newly completed awards, and returns the full report.

**Query params**

| Param | Required | Values |
|---|---|---|
| `chain` | yes | `avalanche` \| `sonic` |

**Validation**
- EVM wallets must match `/^0x[a-fA-F0-9]{40}$/`
- Unknown chain → `400`
- Invalid address format → `400`

**Response (200)**

```json
{
  "wallet": "0xabc...123",
  "chain": "avalanche",
  "total_points": 300,
  "next_weekly_reset": "2026-12-14T00:00:00.000Z",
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
      "next_reset": "2026-12-14T00:00:00.000Z"
    }
  ]
}
```

**Caching:** 15 seconds per `(wallet, chain)` in a bounded in-memory LRU cache (`maxSize = 500`).

---

## Quest Definitions

All quest definitions live in [`backend/src/stats/quests.ts`](../backend/src/stats/quests.ts) as a typed config array (`QUEST_DEFINITIONS`), never in the database.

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

A `SharesBought` event only counts toward any quest if its `amount` is **at or above** `MIN_QUEST_STAKE` for that chain:

| Chain | Min stake | Token |
|---|---|---|
| Avalanche | `10_000_000_000_000_000` (0.01 AVAX) | native AVAX, 18 decimals |
| Sonic | `100_000` (0.1 mUSDC) | ERC-20, 6 decimals |

Amounts are always `bigint` — never floats.

### Win rule (`three_profitable`)

Identical to [`leaderboard.md`](leaderboard.md):

```
entitled_payout = (wallet_winning_stake × total_pool) / winning_outcome_pool   [BigInt]
net_profit      = entitled_payout − wallet_total_stake
isWin           = entitled_payout > wallet_total_stake
```

- Unclaimed winners count the same as claimed winners.
- Backing all sides with equal amounts yields `isWin = false`.
- **Cancelled markets never count.**

### Weekly quest (`weekly_player`)

- Uses ISO 8601 UTC weeks (`YYYY-Www`, Monday `00:00:00 UTC` to Sunday `23:59:59 UTC`).
- Awards are stored with `period_key = <weekId>`; prior weeks' awards are preserved.
- `next_reset` is the ISO timestamp of the next Monday `00:00:00 UTC`.

---

## Required before any rewards are tied to points

> **No cash value or prize may be attached to points until every item below is complete.**

1. **NOT BUILT** — **Per-wallet stake requirement:** Today `MIN_QUEST_STAKE` applies per bet, not per wallet, so many wallets each placing a minimum bet can still farm points; this is acceptable only while points have no cash value.
2. **NOT BUILT** — **Per-wallet point caps:** Add daily and weekly caps on points earned per wallet across both quests and the spin wheel.
3. **NOT BUILT** — **Wallet-age or activity rule:** Block new wallets from earning quest points or spins until they have been active for a set number of days.
4. **NOT BUILT** — **Closed/resolved market requirement:** Count a bet toward quests only once its market has closed or resolved.
5. **NOT BUILT** — **Fixed weekly reward pool:** Pay rewards from a fixed weekly pool split by share of points, with a maximum per wallet, so extra wallets dilute shares and cannot drain more than the pool.
6. **NOT BUILT** — **Sybil detection and manual review:** Detect wallets funded from the same source and manually review top earners before any payout.
7. **NOT BUILT** — **Payout eligibility:** Enforce a minimum payout threshold, sanctions and identity checks, and a legal review for the countries we serve.

---

## Database & Wallet-Scoped Queries

- **Migration:** [`0005_quest_awards.sql`](../backend/migrations/0005_quest_awards.sql) creates `quest_awards` with `UNIQUE (wallet, chain, quest_id, period_key)` so `INSERT OR IGNORE` is idempotent.
- **Wallet-scoped reads:** [`chainQueries.ts`](../backend/src/lib/chainQueries.ts) first finds `DISTINCT market_id` for `(chain, wallet)` using `idx_chain_events_chain_wallet`, skips further reads if empty, and otherwise queries only those `market_id`s in D1-safe chunks (`0006_security_indexes.sql`).

---

## Source Files

| File | Purpose |
|---|---|
| [`backend/src/stats/quests.ts`](../backend/src/stats/quests.ts) | Quest definitions, pure evaluation engine, award helpers |
| [`backend/src/stats/quests.test.ts`](../backend/src/stats/quests.test.ts) | Unit tests (pure, no DB) |
| [`backend/src/routes/quests.ts`](../backend/src/routes/quests.ts) | Hono router: `GET /quests`, `GET /quests/:wallet` |
| [`backend/src/routes/quests.test.ts`](../backend/src/routes/quests.test.ts) | Route integration tests (mock D1) |
| [`apps/web/app/quests/page.tsx`](../apps/web/app/quests/page.tsx) | Frontend Quests UI + Coming soon section |
| [`backend/migrations/0005_quest_awards.sql`](../backend/migrations/0005_quest_awards.sql) | D1 `quest_awards` migration |
