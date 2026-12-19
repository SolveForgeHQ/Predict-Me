# predict-me

A multi-chain pari-mutuel prediction market dApp on EVM testnets. Markets are created on-chain with 2–32 outcomes, users buy outcome shares, and winners split the total pool proportionally upon resolution.

> **Testnet only · Not audited · Owner-resolved · Points have no cash value.** See [Status & Trust](#status--trust).

---

## Live Deployments & Infrastructure

| Component | Network / Host | Address / URL | Explorer |
|---|---|---|---|
| **Frontend** | Netlify (`apps/web`) | https://predict-me.netlify.app | — |
| **Backend API** | Cloudflare Workers (`backend`) | https://predict-me-backend.0xchronosfi.workers.dev | — |
| **Avalanche Market** (`PredictionMarket.sol`) | Avalanche Fuji (`43113`) | `0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa` | [Snowtrace](https://testnet.snowtrace.io/address/0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa) |
| **Sonic Market** (`PredictionMarketERC20.sol`) | Sonic Testnet (`14601`) | `0x25D035CB295d94A073107aAB9Ac86a3655a5614E` | [SonicScan](https://testnet.sonicscan.org/address/0x25D035CB295d94A073107aAB9Ac86a3655a5614E) |
| **Sonic Token** (`MockERC20` / mUSDC, 6 decimals) | Sonic Testnet (`14601`) | `0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02` | [SonicScan](https://testnet.sonicscan.org/address/0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02) |
| **Stellar Market** (`PredictMeContract`, Soroban) | Stellar Testnet | `CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ) |

### Supported Chains

- **Avalanche Fuji** — Live in UI and backend indexer (native `AVAX`).
- **Sonic Testnet** — Contracts deployed and indexed in backend (`mUSDC` test token); UI chain selector currently shows Avalanche Fuji while real USDC integration is pending.
- **Stellar (Soroban)** — Upgraded for Stellar Hacks: Full Orbit and deployed/smoke-tested on Stellar Testnet (`CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ`, native XLM SAC staking; see [`docs/full-orbit.md`](docs/full-orbit.md)); frontend/backend re-integration is in progress.

---

## Features

- **Multi-outcome markets** — 2–32 outcomes per market (`["YES", "NO"]` is the 2-outcome case).
- **On-chain betting & pari-mutuel payouts** — Proportional payout distribution with dust-free remainder bookkeeping (`remainingPool` / `remainingWinningShares`).
- **Owner resolution, cancel & refund** — Owner-only `resolveMarket` (after `closeTime`, auto-cancels if the winning pool is zero) and `cancelMarket`, plus permissionless `cancelUnresolved` after the 7-day grace period so stakers can always `refund()`.
- **Leaderboard** — All-time and weekly ISO UTC season rankings computed from indexed `chain_events` via `BigInt` math (`/leaderboard`, `GET /leaderboard`, `GET /stats/:wallet`).
- **Profile & performance** — Wallet trading history, open positions, stake/payout/profit totals (`/profile`, `/profile/[wallet]`, `GET /profile/:wallet`).
- **Live activity feed** — Cursor-paginated on-chain event stream (`/activity`, homepage widget, `GET /feed`).
- **Quests** — 7 on-chain quests evaluated on demand from `chain_events` + `market_cache` with idempotent `quest_awards` (`/quests`, `GET /quests`, `GET /quests/:wallet`).
- **In progress** — Spin the Wheel (and other coming-soon quests listed in the quests UI).

---

## Architecture

| Layer | Directory | Technology |
|---|---|---|
| Frontend | [`apps/web`](apps/web/) | Next.js 16 (App Router), React 19, Tailwind CSS v4, Wagmi, Viem, RainbowKit (Netlify) |
| Backend & Indexer | [`backend`](backend/) | Cloudflare Workers (Hono, Drizzle ORM, Cloudflare D1 SQLite, 1-minute Cron Trigger) |
| Shared Packages | [`packages/core`](packages/core/), [`packages/types`](packages/types/) | Chain-agnostic `PredictionMarketClient`, `AvalancheMarketClient`, `SonicMarketClient`, ABIs, shared types |
| Smart Contracts | [`blockchain/avalanche`](blockchain/avalanche/), [`blockchain/sonic`](blockchain/sonic/) | Solidity + Foundry (`PredictionMarket.sol`, `PredictionMarketERC20.sol`) |

On-chain logs (`MarketCreated`, `SharesBought`, `MarketResolved`, `MarketCancelled`, `WinningsClaimed`, `Refunded`) are scanned every minute by the Worker cron into D1 `chain_events`, which powers the leaderboard, profile history, activity feed, and quest evaluation. See [`docs/architecture.md`](docs/architecture.md) for the full data flow.

---

## Status & Trust

- **Testnet only:** Deployed exclusively on Avalanche Fuji and Sonic Testnet. Do not treat testnet balances or tokens (`MockERC20` has a public `mint()`) as real value.
- **Not externally audited:** Neither the smart contracts nor the backend have undergone a third-party security audit.
- **Owner-key resolution:** Markets are created and resolved manually by the contract owner wallet (`onlyOwner`). There is no decentralised oracle or dispute window yet.
- **Points have no cash value:** Quest and leaderboard points are for status only.

---

## Local Setup & Environment

### Prerequisites

- **Node.js** ≥ 20 and **pnpm** ≥ 10 (`npm i -g pnpm`)
- **Foundry** (`forge`, `cast`) if building or testing Solidity contracts
- An EVM wallet extension (e.g. MetaMask or Core) configured for Avalanche Fuji (`43113`)

### Quickstart

```bash
# 1. Clone and install workspace dependencies
git clone https://github.com/SolveForgeHQ/Predict-Me.git
cd Predict-Me
pnpm install

# 2. Configure environment files
cp backend/.dev.vars.example backend/.dev.vars
cp apps/web/.env.example apps/web/.env.local
# Edit backend/.dev.vars (set ENVIRONMENT=development and a >= 32-char JWT_SECRET)

# 3. Apply D1 migrations locally
pnpm --filter backend exec wrangler d1 migrations apply DB --local

# 4. Run backend (http://127.0.0.1:8787) and frontend (http://localhost:3000)
pnpm dev:backend
pnpm dev:web
```

See [`docs/development.md`](docs/development.md) for the full environment variable tables per package and local indexer backfill instructions.

### Test Commands

```bash
# Backend unit, route, indexer & security tests
pnpm --filter backend test

# Backend TypeScript check
pnpm --filter backend typecheck

# Shared core SDK tests
pnpm --filter @predict-me/core test

# Frontend lint & production build
pnpm --filter web lint
pnpm --filter web build

# Smart contracts (Foundry)
cd blockchain/avalanche/contracts && forge test -vv
cd blockchain/sonic/contracts && forge test -vv
```

---

## Documentation Index

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Repository architecture summary
- [`ROADMAP.md`](ROADMAP.md) — Delivered milestones, upcoming work, and [requirements before any rewards are tied to points](ROADMAP.md#required-before-any-rewards-are-tied-to-points)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — Contribution guidelines and PR workflow
- [`docs/architecture.md`](docs/architecture.md) — End-to-end system, D1 schema, and contract design
- [`docs/development.md`](docs/development.md) — Local setup, env var reference, and test commands
- [`docs/backend-deployment.md`](docs/backend-deployment.md) — Cloudflare Workers & D1 migration/deploy guide
- [`docs/avalanche.md`](docs/avalanche.md) — Avalanche Fuji contract deployment guide
- [`docs/sonic.md`](docs/sonic.md) — Sonic Testnet contract deployment guide
- [`docs/leaderboard.md`](docs/leaderboard.md) — Leaderboard math, seasons, and API spec
- [`docs/quests.md`](docs/quests.md) — Quests engine, qualifying rules, and API spec
- [`docs/full-orbit.md`](docs/full-orbit.md) — Stellar Hacks: Full Orbit component log, deployment, and smoke-test tx hashes
- [`docs/stellar.md`](docs/stellar.md) — Legacy Stellar Soroban reference (pre-Full Orbit)
