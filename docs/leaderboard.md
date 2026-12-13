# Leaderboard Architecture & Ranking System

This document covers the end-to-end design of the `predict-me` leaderboard: how on-chain events are indexed into Cloudflare D1, how ranking metrics and profit math are computed deterministically, how the REST API serves data, and how to run it locally.

---

## 1. End-to-End Flow: Event → Database → API → UI

```
┌───────────────────────────────────────────────┐
│  EVM Smart Contracts                          │
│  • Avalanche Fuji: PredictionMarket.sol       │
│  • Sonic Testnet:  PredictionMarketERC20.sol  │
└──────────────────────┬────────────────────────┘
                       │ Emits logs (SharesBought, MarketResolved, etc.)
                       ▼
┌───────────────────────────────────────────────┐
│ Cloudflare Scheduled Worker (* * * * *)       │
│  • backend/src/indexer/avalanche.ts           │
│  • backend/src/indexer/sonic.ts               │
└──────────────────────┬────────────────────────┘
                       │ INSERT OR IGNORE → chain_events & indexer_state
                       ▼
┌───────────────────────────────────────────────┐
│ Cloudflare D1 (SQLite)                        │
└──────────────────────┬────────────────────────┘
                       │ Query chain_events for target chain
                       ▼
┌───────────────────────────────────────────────┐
│ Stats Engine & Hono API                       │
│  • computeLeaderboard() / computeWalletStats()│
│  • Bounded 60s in-memory cache                │
└──────────────────────┬────────────────────────┘
                       │ GET /leaderboard & GET /stats/:wallet
                       ▼
┌───────────────────────────────────────────────┐
│ Next.js Frontend (apps/web/app/leaderboard)   │
│  • "This week" / "All time" tabs              │
│  • Wallet profile links & explorer links      │
└───────────────────────────────────────────────┘
```

1. **On-chain event emission:** Contracts emit `MarketCreated`, `SharesBought`, `MarketResolved`, `MarketCancelled`, `WinningsClaimed`, and `Refunded`.
2. **Scheduled indexer:** Cloudflare Cron Triggers fire every minute (`* * * * *`). Each indexer resumes from `indexer_state` (or `AVALANCHE_START_BLOCK` / `SONIC_START_BLOCK`), fetches logs via Viem `getLogs`, and writes rows idempotently into `chain_events` (`UNIQUE(chain, tx_hash, log_index)`).
3. **Stat computation:** `computeLeaderboard` and `computeWalletStats` in [`backend/src/stats/leaderboard.ts`](../backend/src/stats/leaderboard.ts) operate purely on `BigInt` base units with no DB calls inside the math layer.
4. **Caching & delivery:** Responses use a bounded 60-second in-memory cache (`BoundedTtlCache`) plus `Cache-Control: public, max-age=60`.
5. **Frontend rendering:** [`apps/web/app/leaderboard/page.tsx`](../apps/web/app/leaderboard/page.tsx) displays ranked rows, profit, win rate, links to `/profile/[wallet]`, and a "Your stats" card for unranked wallets below the qualification threshold.

---

## 2. Ranking Rules & Math

All calculations operate on token/native base units using `BigInt` arithmetic.

- **Rule 1 (Resolution & Cancellation):** Only markets with a `MarketResolved` event count. `MarketCancelled` and open markets are ignored completely.
- **Rule 2 (Stake & Entitled Payout):**
  - `total_stake` = sum of all `SharesBought` by the wallet on the market
  - `entitled_payout = (wallet_winning_stake * market_total_pool) / market_winning_pool`
  - Unclaimed winners count as soon as `MarketResolved` is indexed (does not wait for `WinningsClaimed`).
- **Rule 3 (Net Profit):** `net_profit = entitled_payout - total_stake` (serialized as a string in API responses).
- **Rule 4 (Win Rule):** A win is recorded **only when `entitled_payout > total_stake`**. Hedging both sides with zero or negative profit yields `0` wins.
- **Rule 5 (Win Rate):** `win_rate = wins / resolved_markets_participated`.
- **Rule 6 (Seasons):** ISO 8601 UTC weeks (`YYYY-Www`, Monday `00:00:00 UTC` to Sunday `23:59:59 UTC`) based on the `MarketResolved` `block_time`. Supports `season=all`, `season=current`, or `season=YYYY-Www`.
- **Rule 7 (Minimum Qualification):** `MIN_RESOLVED_MARKETS = 5` by default (configurable via `min_resolved_markets` / `min_markets`). Unranked wallets querying `GET /stats/:wallet` receive `rank: null` and `markets_needed`.
- **Rule 8 (Tie-Breaking):** `net_profit` DESC → `resolved_markets_count` DESC → `first_activity_time` ASC.

---

## 3. Environment Variables

See [`development.md`](development.md) for the complete reference. Key leaderboard/indexer variables in `backend/wrangler.toml`:

| Variable | Description | Production Value |
|---|---|---|
| `AVALANCHE_START_BLOCK` | Avalanche deployment block | `"59915671"` |
| `AVALANCHE_RPC_URL` | Avalanche Fuji RPC endpoint | `"https://api.avax-test.network/ext/bc/C/rpc"` |
| `AVALANCHE_CONTRACT_ADDRESS` | Avalanche `PredictionMarket` | `"0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa"` |
| `SONIC_START_BLOCK` | Sonic deployment block | `"19241084"` |
| `SONIC_RPC_URL` | Sonic Testnet RPC endpoint | `"https://rpc.testnet.soniclabs.com"` |
| `SONIC_CONTRACT_ADDRESS` | Sonic `PredictionMarketERC20` | `"0x25D035CB295d94A073107aAB9Ac86a3655a5614E"` |
| `SONIC_TOKEN_ADDRESS` | Sonic `MockERC20` (6 decimals) | `"0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02"` |

---

## 4. Running Locally

1. Apply local D1 migrations:
   ```bash
   pnpm --filter backend exec wrangler d1 migrations apply DB --local
   ```
2. Ensure `backend/.dev.vars` sets `ENVIRONMENT=development` and a ≥ 32-char `JWT_SECRET`, then start the backend:
   ```bash
   pnpm dev:backend
   ```
3. Trigger an indexer run manually (dev mode only) and inspect events:
   ```bash
   curl "http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*"
   curl http://127.0.0.1:8787/debug/events
   ```
4. Query the API:
   ```bash
   curl "http://127.0.0.1:8787/leaderboard?chain=avalanche&min_resolved_markets=1"
   curl "http://127.0.0.1:8787/stats/0x376cBCdec2cEC23092363DD04031FBf091B450E9?chain=avalanche"
   ```

---

## 5. Known Limitations

1. **Testnet only & manual owner resolution:** Markets are resolved by the owner wallet; no decentralised oracle exists yet.
2. **Pseudonymous identity:** Entries are keyed by on-chain wallet addresses.
3. **Public RPC rate limits:** Public RPCs cap block ranges (`100` blocks/call on Avalanche Fuji, `1,000` on Sonic) and may rate-limit heavy backfills. Replace RPC URLs in `wrangler.toml` with dedicated endpoints before any mainnet launch.
