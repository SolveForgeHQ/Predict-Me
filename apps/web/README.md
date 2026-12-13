# predict-me — Frontend (`apps/web`)

Next.js 16 (App Router) dApp deployed to Netlify at https://predict-me.netlify.app.

See the root [`README.md`](../../README.md) and [`docs/development.md`](../../docs/development.md) for full monorepo setup, environment variable tables, and test commands.

## Tech Stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript
- **Styling:** Tailwind CSS v4
- **EVM Integration:** Wagmi, Viem, RainbowKit, EIP-6963
- **State / Fetching:** React Query v5, custom `apiFetch` client (`credentials: "include"`)

## Local Commands (from repo root)

```bash
pnpm dev:web          # Dev server at http://localhost:3000
pnpm --filter web lint
pnpm build:web        # Production build
```

## Key Routes

| Route | Description |
|---|---|
| `/` | Homepage — hero, featured market, market feed, and compact live activity feed |
| `/market` | Browse markets |
| `/market/[id]` | Multi-outcome market detail, live odds price chart, trade panel, and position/claim card |
| `/activity` | Live cursor-paginated activity feed |
| `/leaderboard` | All-time and weekly UTC season profit/win-rate rankings |
| `/quests` | Live on-chain quest tracker + Coming soon quests (Spin the Wheel, etc.) |
| `/profile` / `/profile/[wallet]` | Trading history, open positions, and performance totals |
| `/admin` | Owner-gated market creation, resolution, and cancellation |
| `/news` | News placeholder view |
