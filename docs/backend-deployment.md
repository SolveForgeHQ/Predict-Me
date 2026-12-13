# Backend Deployment Guide

This document covers deploying the Predict-Me backend (a Cloudflare Worker) to production.
The backend serves the REST API and indexes two EVM testnets — **Avalanche Fuji** and **Sonic Testnet** — into Cloudflare D1.

---

## Prerequisites

| Tool | Version | Install |
|---|---|---|
| Node.js | ≥ 20 | https://nodejs.org |
| pnpm | ≥ 10 | `npm i -g pnpm` |
| Wrangler | ≥ 3 (`backend` devDependency) | `pnpm install` |

Log in to Cloudflare once:

```bash
pnpm --filter backend exec wrangler login
```

---

## Environment Variables

### Non-secret vars (`backend/wrangler.toml` → `[vars]`)

| Variable | Value / Description |
|---|---|
| `ENVIRONMENT` | `"production"` in `wrangler.toml` (disables `/__scheduled` and `/debug/events`) |
| `FRONTEND_ORIGIN` | Comma-separated allowed CORS origins (`https://predict-me.netlify.app,http://localhost:3000`) |
| `AVALANCHE_RPC_URL` | Avalanche Fuji JSON-RPC endpoint |
| `AVALANCHE_CONTRACT_ADDRESS` | `0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa` |
| `AVALANCHE_START_BLOCK` | `59915671` |
| `SONIC_RPC_URL` | Sonic Testnet JSON-RPC endpoint |
| `SONIC_CONTRACT_ADDRESS` | `0x25D035CB295d94A073107aAB9Ac86a3655a5614E` |
| `SONIC_TOKEN_ADDRESS` | `0x96Ef7Fb36E31445920EFC305Cc0D9C0288af7D02` |
| `SONIC_START_BLOCK` | `19241084` |

### Secrets (never in `wrangler.toml`)

Set `JWT_SECRET` (must be **≥ 32 characters**; the Worker fails closed with `500` otherwise):

```bash
cd backend
pnpm exec wrangler secret put JWT_SECRET
```

---

## Local Development

1. Copy `.dev.vars.example` to `.dev.vars` and fill in values (`ENVIRONMENT=development` and a ≥ 32-char `JWT_SECRET`):

   ```bash
   cp backend/.dev.vars.example backend/.dev.vars
   ```

2. Apply D1 migrations locally:

   ```bash
   cd backend
   pnpm exec wrangler d1 migrations apply DB --local
   ```

3. Start the local dev server (from repo root):

   ```bash
   pnpm dev:backend
   ```

   With `ENVIRONMENT=development`, you can trigger the cron handler manually at `http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*` and inspect indexed event counts at `http://127.0.0.1:8787/debug/events`.

---

## Database Migrations

The D1 database ID is `34402d4b-3454-406f-aef4-e36aa9ae2cd8` (bound as `DB` in `backend/wrangler.toml`). Migrations `0001`–`0006` live in [`backend/migrations/`](../backend/migrations/).

Apply pending migrations to **production (remote)** D1 before deploying:

```bash
cd backend
pnpm exec wrangler d1 migrations apply DB --remote
```

---

## Deploying

```bash
cd backend
pnpm exec wrangler deploy --dry-run   # validate bundle/config
pnpm exec wrangler deploy             # publish to Cloudflare Workers
```

Live production URL: `https://predict-me-backend.0xchronosfi.workers.dev`.

---

## Verifying the Deployment

```bash
cd backend
pnpm exec wrangler tail
curl https://predict-me-backend.0xchronosfi.workers.dev/health
```

*(Note: `/__scheduled` and `/debug/events` return `404` in production when `ENVIRONMENT = "production"`.)*

---

## Subrequest Budget & Security Controls

- **Cron budget:** Cloudflare Workers Free plan allows **50 subrequests per execution**. Each 1-minute cron run scans up to `5 × 1,000` blocks on Sonic (`<= 11` subrequests) and `20 × 100` blocks on Avalanche (`<= 26` subrequests), saving checkpoints per range.
- **CORS & Cookies:** `FRONTEND_ORIGIN` never allows `*`. Auth cookies use `HttpOnly; Secure; SameSite=None` to support cross-origin requests from Netlify (`predict-me.netlify.app`) to `workers.dev`, paired with D1 `sessions` validation and deletion on logout.
- **Rate Limiting:** Bounded sliding-window rate limits enforce `5 req/min` per IP on `POST /auth/login` and `120 req/min` per IP on public API routes.
