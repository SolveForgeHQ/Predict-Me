# predict-me — Roadmap

A living checklist of what is built, what is in progress, and what is planned next.

---

## Done

### Contracts & Multi-Chain
- ✅ Multi-outcome pari-mutuel contracts (`2–32` outcomes, binary `["YES", "NO"]` is $N=2$)
- ✅ Avalanche Fuji deployment (`PredictionMarket.sol` — native `AVAX`, `Ownable2Step`, `cancelUnresolved` after 7-day grace period, dust-free payouts)
- ✅ Sonic Testnet deployment (`PredictionMarketERC20.sol` — ERC-20 `mUSDC` with fee-on-transfer protection)
- ✅ Shared `@predict-me/core` and `@predict-me/types` packages

### Backend & Indexing
- ✅ Cloudflare Workers API (`Hono` + `Drizzle ORM` + `D1` SQLite)
- ✅ 1-minute Cron Trigger indexers for Avalanche Fuji and Sonic Testnet (`chain_events`, `indexer_state`)
- ✅ Market cache (`30s` TTL + D1 fallback + circuit breakers) and `price_history` odds snapshots
- ✅ Leaderboard & wallet stats engine (`GET /leaderboard`, `GET /stats/:wallet`) with `BigInt` math and weekly ISO seasons
- ✅ Profile API (`GET /profile/:wallet`) with trading history, open positions, and totals
- ✅ Live activity feed API (`GET /feed`) with cursor pagination
- ✅ Quests evaluation engine (`GET /quests`, `GET /quests/:wallet`) with idempotent `quest_awards`
- ✅ Security hardening pass: fail-closed `JWT_SECRET` (`>= 32` chars), `HttpOnly; Secure; SameSite=None` cookies, `ENVIRONMENT`-gated debug/cron routes, D1 session revocation on logout + validation in `requireAuth`, wallet-scoped `chain_events` queries + indexes, bounded LRU/TTL caches, per-IP rate limiting, and strict `new URL()` avatar validation

### Frontend (`apps/web`)
- ✅ Homepage, market browse (`/market`), and multi-outcome market detail & trading (`/market/[id]`)
- ✅ Live odds price chart (`price_history`) and admin panel (`/admin`)
- ✅ Wagmi + RainbowKit + EIP-6963 wallet connection modal (`ConnectModal`)
- ✅ Leaderboard page (`/leaderboard`), Profile pages (`/profile`, `/profile/[wallet]`), Activity feed (`/activity` + homepage/market widgets), and Quests page (`/quests`)

---

## In Progress

- 🔄 **Spin the Wheel** — Daily spin mechanic and UI wiring (shown under "Coming soon" on `/quests` alongside Daily Spin, High Volume Trader, and Top 10 Finish)

---

## Planned / What's Next

- 📋 **Real USDC on Sonic** — Replace `MockERC20` with verified testnet/mainnet USDC and re-enable Sonic in the UI chain selector (`SELECTABLE_CHAINS`)
- 📋 **Decentralised resolution** — Replace single-key `onlyOwner` resolution with a multisig and/or oracle + dispute window
- 📋 **Security audit** — External smart contract and backend security audit prior to any mainnet deployment
- 📋 **AMM / dynamic pricing** — Bonding curves or LMSR pricing to allow pre-resolution exits and continuous odds discovery
- 📋 **Portfolio dashboard & notifications** — Dedicated portfolio view and claim/resolution alerts
- 📋 **Mainnet readiness** — Dedicated RPC providers, automated alerting, and production deployment checklists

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

## Legacy / Paused

- ⏸️ **Stellar Soroban (`blockchain/stellar/`)** — Contract code preserved in the repository; not selectable in the app UI or active setup.
