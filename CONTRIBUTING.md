# Contributing to predict-me

Contributions are welcome. This repository is a `pnpm` workspaces monorepo.

## Repository Layout

```
predict-me/
├── apps/web/                  # Next.js 16 App Router frontend (Netlify)
├── backend/                   # Cloudflare Workers API (Hono + Drizzle + D1)
├── blockchain/
│   ├── avalanche/contracts/   # Avalanche Fuji Solidity/Foundry contracts
│   ├── sonic/contracts/       # Sonic Testnet Solidity/Foundry contracts
│   └── stellar/contracts/     # Legacy Soroban Rust contracts (paused work)
├── packages/
│   ├── core/                  # Shared EVM contract clients & ABIs
│   └── types/                 # Shared TypeScript types
└── docs/                      # Architecture, setup, deployment, and feature docs
```

## Getting Started

1. Fork and clone the repository.
2. Install dependencies from the root: `pnpm install`
3. Create a feature branch: `git checkout -b feat/your-feature`
4. See [`docs/development.md`](docs/development.md) for local environment setup and test commands.

## Checks Before Opening a PR

- **Frontend (`apps/web`):** `pnpm --filter web lint` and `pnpm --filter web build`
- **Backend (`backend`):** `pnpm --filter backend typecheck` and `pnpm --filter backend test`
- **Core (`packages/core`):** `pnpm --filter @predict-me/core test`
- **Smart Contracts:** `forge test -vv` inside [`blockchain/avalanche/contracts`](blockchain/avalanche/contracts/) and [`blockchain/sonic/contracts`](blockchain/sonic/contracts/)

CI runs automatically on pushes and PRs to `main` via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Commit Style

Use conventional commits: `feat:`, `fix:`, `security:`, `chore:`, `docs:`, `refactor:`.

## Pull Requests

- Keep PRs focused on a single feature or fix.
- Describe what changed, why, and how it was tested.
- Never commit `.env`, `.dev.vars`, or private keys.
