# Development Guide

Local setup, environment variable reference, and test commands for the **predict-me** monorepo.

---

## Prerequisites

- **Node.js** ≥ 20 and **pnpm** ≥ 10 (`npm i -g pnpm`)
- **Foundry** (`forge`, `cast`) for Solidity contracts (optional unless editing contracts)

---

## Quickstart

1. **Install dependencies** from the repo root:
   ```bash
   pnpm install
   ```

2. **Configure backend variables** (`backend/.dev.vars`):
   ```bash
   cp backend/.dev.vars.example backend/.dev.vars
   ```
   Ensure `ENVIRONMENT=development` and set `JWT_SECRET` to a random string of at least 32 characters.

3. **Apply D1 migrations locally:**
   ```bash
   pnpm --filter backend exec wrangler d1 migrations apply DB --local
   ```

4. **Configure frontend variables** (`apps/web/.env.local`):
   ```bash
   cp apps/web/.env.example apps/web/.env.local
   ```
   Set `NEXT_PUBLIC_BACKEND_URL=http://127.0.0.1:8787` to use your local Worker, or `https://predict-me-backend.0xchronosfi.workers.dev` to read from the live indexed backend.

5. **Start both dev servers** (two terminals from the repo root):
   ```bash
   # Terminal 1 — Backend (http://127.0.0.1:8787)
   pnpm dev:backend

   # Terminal 2 — Frontend (http://localhost:3000)
   pnpm dev:web
   ```

6. **Backfill local D1 events (optional):**
   Local `wrangler dev` does not fire cron triggers automatically. While `pnpm dev:backend` is running (with `ENVIRONMENT=development`), trigger the indexer manually:
   ```bash
   curl "http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*"
   curl http://127.0.0.1:8787/debug/events
   ```

---

## Environment Variables

> Never commit `.env`, `.env.local`, or `.dev.vars` files.

### Frontend (`apps/web/.env.local`)

| Variable | Required | Default / Placeholder | Description |
|---|---|---|---|
| `NEXT_PUBLIC_BACKEND_URL` | No | `http://127.0.0.1:8787` | Backend Worker API URL |
| `NEXT_PUBLIC_AVALANCHE_CONTRACT_ADDRESS` | No | `0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa` | Deployed Avalanche Fuji `PredictionMarket` |
| `NEXT_PUBLIC_AVALANCHE_RPC_URL` | No | `https://api.avax-test.network/ext/bc/C/rpc` | Avalanche Fuji JSON-RPC URL |
| `NEXT_PUBLIC_AVALANCHE_ADMIN_ADDRESS` | No | `""` | Optional UI admin override (falls back to on-chain `owner()`) |
| `NEXT_PUBLIC_SONIC_CONTRACT_ADDRESS` | No | `<sonic_market_address>` | Sonic `PredictionMarketERC20` (unused while Sonic is hidden in UI) |
| `NEXT_PUBLIC_SONIC_TOKEN_ADDRESS` | No | `<sonic_token_address>` | Sonic ERC-20 token address (unused while Sonic is hidden in UI) |
| `NEXT_PUBLIC_SONIC_RPC_URL` | No | `https://rpc.testnet.soniclabs.com` | Sonic Testnet JSON-RPC URL (unused while Sonic is hidden in UI) |
| `NEXT_PUBLIC_SONIC_ADMIN_ADDRESS` | No | `""` | Optional Sonic admin override |
| `NEXT_PUBLIC_ADMIN_ADDRESS` | No | `""` | Optional shared admin address fallback |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | No | built-in fallback | Reown / WalletConnect project ID for RainbowKit |

### Backend (`backend/.dev.vars` locally; `backend/wrangler.toml` + `wrangler secret` in production)

| Variable | Source | Placeholder / Example | Description |
|---|---|---|---|
| `JWT_SECRET` | Secret (`.dev.vars` / `wrangler secret`) | `<32+_char_random_secret>` | HS256 signing key (required, ≥ 32 chars; fails closed with `500`) |
| `ENVIRONMENT` | `.dev.vars` / `wrangler.toml` | `"development"` (local) / `"production"` (prod) | Gates `/__scheduled` and `/debug/events` |
| `FRONTEND_ORIGIN` | `wrangler.toml` / secret | `"https://predict-me.netlify.app,http://localhost:3000"` | Comma-separated CORS origins (`*` disallowed) |
| `AVALANCHE_RPC_URL` | `wrangler.toml` | `"https://api.avax-test.network/ext/bc/C/rpc"` | Avalanche Fuji RPC endpoint |
| `AVALANCHE_CONTRACT_ADDRESS` | `wrangler.toml` | `"0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa"` | Avalanche Fuji market contract |
| `AVALANCHE_START_BLOCK` | `wrangler.toml` | `"59915671"` | Initial block for Avalanche indexer |
| `SONIC_RPC_URL` | `wrangler.toml` | `"https://rpc.testnet.soniclabs.com"` | Sonic Testnet RPC endpoint |
| `SONIC_CONTRACT_ADDRESS` | `wrangler.toml` | `"0x25D035CB295d94A073107aAB9Ac86a3655a5614E"` | Sonic Testnet market contract |
| `SONIC_TOKEN_ADDRESS` | `wrangler.toml` | `"0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02"` | Sonic Testnet ERC-20 (`mUSDC`) |
| `SONIC_START_BLOCK` | `wrangler.toml` | `"19241084"` | Initial block for Sonic indexer |
| `DB` | `wrangler.toml` D1 binding | `predict-me-db` | Cloudflare D1 SQLite database binding |

---

## Test Commands

```bash
# Backend unit, route, indexer, cache, and security tests
pnpm --filter backend test

# Backend TypeScript check
pnpm --filter backend typecheck

# Core SDK tests
pnpm --filter @predict-me/core test

# Frontend lint & production build
pnpm --filter web lint
pnpm --filter web build

# Avalanche Fuji Solidity tests
cd blockchain/avalanche/contracts && forge test -vv

# Sonic Testnet Solidity tests
cd blockchain/sonic/contracts && forge test -vv
```

---

## Related Guides

- [`backend-deployment.md`](backend-deployment.md) — D1 migrations and Cloudflare Workers deployment
- [`avalanche.md`](avalanche.md) — Avalanche Fuji contract details & deployment
- [`sonic.md`](sonic.md) — Sonic Testnet contract details & deployment
- [`leaderboard.md`](leaderboard.md) — Leaderboard math & API
- [`quests.md`](quests.md) — Quests rules & API
