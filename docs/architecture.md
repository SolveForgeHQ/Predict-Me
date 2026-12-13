# predict-me — System Architecture

## Overview

predict-me is a multi-chain pari-mutuel prediction market dApp on EVM testnets. Users connect an EVM wallet, browse 2–32 outcome markets, buy shares, and claim proportional payouts when the contract owner resolves the outcome.

- **Avalanche Fuji** (native `AVAX`) — Live in the frontend UI and indexed by the backend.
- **Sonic Testnet** (`mUSDC` ERC-20) — Contracts deployed and indexed by the backend; hidden from the UI chain selector pending real USDC integration.
- **Stellar (Soroban)** — Not selectable in the app; legacy Rust contract code remains in [`blockchain/stellar/`](../blockchain/stellar/) as paused work (see [`stellar.md`](stellar.md)).

> **Status & Trust:** Testnet only · Not externally audited · Markets resolved manually by the owner key · Points have no cash value.

---

## Deployed Infrastructure

| Service / Contract | Network / Host | Address / URL | Explorer |
|---|---|---|---|
| **Frontend** | Netlify (`apps/web`) | https://predict-me.netlify.app | — |
| **Backend API** | Cloudflare Workers (`backend`) | https://predict-me-backend.0xchronosfi.workers.dev | — |
| **Avalanche Market** | Avalanche Fuji (`43113`) | `0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa` | [Snowtrace](https://testnet.snowtrace.io/address/0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa) |
| **Sonic Market** | Sonic Testnet (`14601`) | `0x25D035CB295d94A073107aAB9Ac86a3655a5614E` | [SonicScan](https://testnet.sonicscan.org/address/0x25D035CB295d94A073107aAB9Ac86a3655a5614E) |
| **Sonic Token (`MockERC20`)** | Sonic Testnet (`14601`) | `0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02` | [SonicScan](https://testnet.sonicscan.org/address/0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02) |

---

## Packages

| Package | Description |
|---|---|
| [`apps/web`](../apps/web/) | Next.js 16 App Router dApp, Wagmi + RainbowKit + Viem, deployed to Netlify |
| [`backend`](../backend/) | Hono REST API on Cloudflare Workers + Drizzle ORM + D1 SQLite + 1-minute Cron indexer |
| [`packages/core`](../packages/core/) | `AvalancheMarketClient`, `SonicMarketClient`, ABIs, and `PredictionMarketClient` interface |
| [`packages/types`](../packages/types/) | Shared TypeScript types and multi-outcome helpers |
| [`blockchain/avalanche`](../blockchain/avalanche/) | Solidity/Foundry `PredictionMarket.sol` (native AVAX) |
| [`blockchain/sonic`](../blockchain/sonic/) | Solidity/Foundry `PredictionMarketERC20.sol` (ERC-20) |
| [`blockchain/stellar`](../blockchain/stellar/) | Legacy Soroban/Rust contract (paused work, not in UI) |

---

## High-Level Data Flow

```
Browser (https://predict-me.netlify.app)
  │
  ├── Wallet Writes (MetaMask / Core / RainbowKit via Wagmi + Viem)
  │     └── Avalanche Fuji: PredictionMarket.sol (0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa)
  │
  └── API Reads & Auth (https://predict-me-backend.0xchronosfi.workers.dev)
        │
        ├── GET /markets, /markets/:id
        │     └── 30s per-chain cache → Viem readContract (circuit breaker) → D1 market_cache & price_history
        │
        └── On-Chain Event Pipeline:
              Avalanche Fuji & Sonic Testnet logs
                → Cron Trigger (* * * * *) → runAvalancheIndexer & runSonicIndexer
                → D1 chain_events & indexer_state
                ├── GET /leaderboard & /stats/:wallet   → BigInt profit/win-rate rankings
                ├── GET /profile/:wallet                → Wallet-scoped history, open positions & totals
                ├── GET /feed                           → Cursor-paginated live activity stream
                └── GET /quests & /quests/:wallet       → On-request quest evaluation → D1 quest_awards
```

---

## Backend D1 Tables

Migrations live in [`backend/migrations/`](../backend/migrations/) (`0001`–`0006`):

| Table | Purpose |
|---|---|
| `market_cache` | Cached market metadata, outcomes, and pool state synced from on-chain |
| `price_history` | Odds snapshots (`pools`, `total_pool`) for market price charts |
| `chain_events` | Idempotent raw on-chain logs (`MarketCreated`, `SharesBought`, `MarketResolved`, `MarketCancelled`, `WinningsClaimed`, `Refunded`) |
| `indexer_state` | Last indexed block checkpoint per chain (`avalanche`, `sonic`) |
| `quest_awards` | Idempotent quest completions keyed by `UNIQUE(wallet, chain, quest_id, period_key)` |
| `users` | Wallet address → handle, avatar URL, and optimistic concurrency `version` |
| `sessions` | Server-side session registry (`jti`, `wallet_address`, `issued_at`, `expires_at`) checked by `requireAuth` and deleted on logout |

---

## Cron Indexer & Security Controls

- **Cron Indexer:** Runs every minute (`* * * * *`) across Sonic (`5 × 1,000` blocks) and Avalanche (`20 × 100` blocks) within Cloudflare Workers' 50-subrequest free-tier budget, storing logs with `INSERT OR IGNORE` and checkpointing after every range.
- **Auth & Sessions:** `JWT_SECRET` fails closed with `500` if missing or `< 32` characters. Session cookies are `HttpOnly; Secure; SameSite=None` for Netlify-to-Workers cross-origin auth, backed by strict `FRONTEND_ORIGIN` CORS allowlisting and D1 `sessions` revocation.
- **Abuse & Query Controls:** Bounded `BoundedTtlCache` caches, per-IP sliding-window rate limits (`5 req/min` on `POST /auth/login`, `120 req/min` on public routes), wallet-scoped `chain_events` queries in `/quests/:wallet` and `/profile/:wallet`, `new URL()` HTTPS-only avatar validation, and `ENVIRONMENT === "development"` gating on `/__scheduled` and `/debug/events`.

---

## Smart Contracts

### Avalanche Fuji — [`PredictionMarket.sol`](../blockchain/avalanche/contracts/src/PredictionMarket.sol)

- Native AVAX staking (`payable buyShares`), `2–32` outcomes, `minStake = 0.01 AVAX`, `resolutionGracePeriod = 7 days`
- `Ownable2Step` + `ReentrancyGuard` + CEI payout transfers
- `resolveMarket` requires `block.timestamp >= closeTime` and auto-cancels if the winning outcome pool is zero
- `cancelMarket` (owner) and permissionless `cancelUnresolved` (anyone after grace period) unlock `refund()`
- Dust-free payouts via `remainingPool` / `remainingWinningShares`

### Sonic Testnet — [`PredictionMarketERC20.sol`](../blockchain/sonic/contracts/src/PredictionMarketERC20.sol)

- Parity with `PredictionMarket.sol`, staking in ERC-20 (`mUSDC`, 6 decimals) via `SafeERC20`
- Verifies exact balance increase after `safeTransferFrom` to reject fee-on-transfer tokens
