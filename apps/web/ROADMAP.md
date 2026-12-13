# predict-me — Roadmap (Frontend)

> Canonical monorepo roadmap lives at [`../../ROADMAP.md`](../../ROADMAP.md).

## Done
- ✅ Multi-outcome markets (`2–32` outcomes), betting, owner resolution, cancel & refund
- ✅ Live leaderboard (`/leaderboard`), profile pages (`/profile`, `/profile/[wallet]`), live activity feed (`/activity`), and quests (`/quests`)
- ✅ Wagmi + RainbowKit + EIP-6963 wallet connection (`ConnectModal`)
- ✅ Backend security hardening pass (fail-closed `JWT_SECRET`, `HttpOnly; Secure; SameSite=None`, `ENVIRONMENT`-gated debug/cron routes, D1 session revocation, wallet-scoped queries, bounded caches & rate limits, `new URL()` avatar validation)

## In Progress
- 🔄 **Spin the Wheel** (shown under "Coming soon" on `/quests` alongside Daily Spin, High Volume Trader, and Top 10 Finish)

## Planned
- 📋 Real USDC on Sonic + enabling Sonic in the UI chain selector
- 📋 Decentralised oracle / multisig resolution & external audit
- 📋 AMM / dynamic pricing
