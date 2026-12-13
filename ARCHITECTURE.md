# predict-me — Architecture

## 1. Overview

**predict-me** is a multi-chain pari-mutuel prediction market dApp live on **Avalanche Fuji** (native `AVAX`) and **Sonic Testnet** (ERC-20 `mUSDC`). Legacy Stellar Soroban contract code remains in `blockchain/stellar/` as paused work and is not selectable in the app.

Users browse 2–32 outcome prediction markets, connect an EVM wallet (MetaMask / Core / RainbowKit via Wagmi), buy outcome shares, and claim proportional payouts when the contract owner resolves the outcome.

---

## 2. High-Level Diagram

```
Browser / User (https://predict-me.netlify.app)
  │
  ├── Wallet transactions (Wagmi / Viem / RainbowKit)
  │     └── Avalanche Fuji (PredictionMarket.sol @ 0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa)
  │         [Sonic deployed @ 0x25D035CB295d94A073107aAB9Ac86a3655a5614E, hidden in UI selector]
  │
  └── REST API (credentials: include)
        ▼
Cloudflare Worker Backend (https://predict-me-backend.0xchronosfi.workers.dev)
  ├── Hono API: /markets, /feed, /leaderboard, /stats/:wallet, /profile/:wallet, /quests, /auth, /users
  ├── Bounded in-memory caches + per-IP sliding-window rate limiters
  ├── Cron Trigger (* * * * *) → Avalanche & Sonic indexers (Viem getLogs)
  └── Cloudflare D1 (SQLite): market_cache, price_history, chain_events, indexer_state,
                              quest_awards, users, sessions
```

---

## 3. Monorepo Layout

```
predict-me/
├── apps/web/                 # Next.js 16 App Router dApp (Netlify)
├── backend/                  # Cloudflare Workers API (Hono + Drizzle + D1 + Cron indexer)
├── blockchain/
│   ├── avalanche/contracts/  # Avalanche Fuji Solidity/Foundry contract
│   ├── sonic/contracts/      # Sonic Testnet Solidity/Foundry ERC-20 contract
│   └── stellar/contracts/    # Paused Soroban Rust contract (not in UI)
├── packages/
│   ├── core/                 # PredictionMarketClient, AvalancheMarketClient, SonicMarketClient, ABIs
│   └── types/                # Shared TypeScript types & multi-outcome helpers
└── docs/                     # Detailed guides per component
```

For full details on D1 tables, cron subrequest budgeting, contract methods, and security controls, see [`docs/architecture.md`](docs/architecture.md).
