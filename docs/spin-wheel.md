# Daily Spin Wheel

One spin per wallet per chain per UTC day. Points only — no cash value.

---

## Endpoints

### `GET /spin/config` — public

Returns the full prize list so the frontend wheel matches the real odds exactly.

```json
{
  "total_slots": 20,
  "prizes": [5,5,5,5,5,5,5,5,10,10,10,10,10,10,25,25,25,50,50,100],
  "slots": [
    { "points": 5,   "count": 8 },
    { "points": 10,  "count": 6 },
    { "points": 25,  "count": 3 },
    { "points": 50,  "count": 2 },
    { "points": 100, "count": 1 }
  ],
  "note": "Points have no cash value and are for status only."
}
```

---

### `GET /spin/status?chain=` — authenticated

Returns whether the wallet is eligible to spin, whether they have already spun today, and the next reset time.

```json
{
  "eligible": true,
  "already_spun": false,
  "reason": null,
  "result": null,
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

**When already spun:**
```json
{
  "eligible": true,
  "already_spun": true,
  "reason": null,
  "result": { "points": 25, "spin_date": "2026-12-13" },
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

**When not eligible (no qualifying bet):**
```json
{
  "eligible": false,
  "already_spun": false,
  "reason": "No qualifying bet yet. Place a bet of at least the minimum stake to unlock the daily spin.",
  "result": null,
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

---

### `POST /spin?chain=` — authenticated

Performs the spin. Returns `already_spun: true` without a new roll if the wallet already spun today.

**First spin of the day:**
```json
{
  "already_spun": false,
  "result": { "points": 10, "spin_date": "2026-12-13" },
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

**Repeated call same day:**
```json
{
  "already_spun": true,
  "result": { "points": 10, "spin_date": "2026-12-13" },
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

**Not eligible (403):**
```json
{
  "error": "Not eligible. Place a qualifying bet first.",
  "eligible": false,
  "reason": "No qualifying bet yet...",
  "already_spun": false,
  "result": null,
  "next_spin_at": "2026-12-14T00:00:00.000Z"
}
```

---

## Prize config

20 slots total (defined in `src/stats/spin.ts` as `SPIN_SLOTS`):

| Prize | Slots | Probability |
|---|---|---|
| 5 pts | 8 | 40% |
| 10 pts | 6 | 30% |
| 25 pts | 3 | 15% |
| 50 pts | 2 | 10% |
| 100 pts | 1 | 5% |

Average: **18.75 pts/spin** (375 total / 20 slots).

---

## Rules

### Authentication
- Wallet identity comes exclusively from the verified JWT session cookie set by `POST /auth/login`.
- Never from the request body, URL params, or any client-supplied field.
- Unauthenticated requests → `401`.

### Eligibility
- The wallet must have at least one `SharesBought` event with `amount >= MIN_QUEST_STAKE[chain]` on that chain.
- Same rule as the `first_prediction` quest.
- Minimum stakes: Avalanche `10_000_000_000_000_000` (0.01 AVAX), Sonic `100_000` (0.1 mUSDC).
- Ineligible wallet → `403`.

### One spin per UTC day
- "Today" is the UTC date string `YYYY-MM-DD` derived from `Date.now()` on the server.
- Resets at midnight UTC (00:00:00).
- `next_spin_at` in every response is the ISO timestamp of the next UTC midnight.

### Race safety
- Prize is picked server-side before `INSERT OR IGNORE`.
- Two concurrent requests race on `UNIQUE(wallet, chain, spin_date)`.
- One wins the INSERT; the other reads back the winning row.
- Both responses report the same prize. Only one `spin_results` row is ever created per day.

### Random selection
- Uses `crypto.getRandomValues` (Workers runtime native).
- Rejection sampling — no modulo bias.
- Slot index chosen uniformly in `[0, 20)`, mapped to prize via `SPIN_PRIZES[index]`.

### Points in total_points
- Spin points are included in `total_points` returned by `GET /quests/:wallet`.
- `fetchWalletSpinPoints` sums all `spin_results` rows for the wallet+chain.

### Rate limiting
- 10 requests per wallet per 60 seconds on `/spin/status` and `POST /spin`.
- Exceeded → `429` with `Retry-After` header.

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

## Database

### Migration: `0007_spin_results.sql`

```sql
CREATE TABLE IF NOT EXISTS spin_results (
  id         INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  wallet     TEXT    NOT NULL,
  chain      TEXT    NOT NULL,
  spin_date  TEXT    NOT NULL,  -- UTC YYYY-MM-DD
  points     INTEGER NOT NULL,
  created_at INTEGER NOT NULL,  -- Unix seconds
  UNIQUE (wallet, chain, spin_date)
);
```

---

## Source files

| File | Purpose |
|---|---|
| `src/stats/spin.ts` | Prize config, `pickPrize`, UTC helpers, eligibility check, D1 helpers |
| `src/stats/spin.test.ts` | 31 unit tests (pure, no DB) |
| `src/routes/spin.ts` | Hono router: config, status, POST spin + rate limiter |
| `src/routes/spin.test.ts` | 18 route-level integration tests (real JWT, mock D1) |
| `migrations/0007_spin_results.sql` | D1 migration |
