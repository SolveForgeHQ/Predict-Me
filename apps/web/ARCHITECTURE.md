# predict-me Frontend — Architecture

This document covers the Next.js 16 App Router frontend (`apps/web`) deployed at https://predict-me.netlify.app.

---

## Overview

Pages and components communicate with:
1. **EVM wallets** (MetaMask / Core / RainbowKit via Wagmi + Viem + EIP-6963 in [`ConnectModal.tsx`](components/ConnectModal.tsx)) for on-chain writes (`buyShares`, `claimWinnings`, `refund`, `createMarket`, `resolveMarket`, `cancelMarket`) on **Avalanche Fuji** ([`0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa`](https://testnet.snowtrace.io/address/0xb3827768d1db46eA92303f29fe1DF2eB497Eb4fa)).
2. **Cloudflare Workers Backend** (`https://predict-me-backend.0xchronosfi.workers.dev`) for cached markets, price history, leaderboard, profile, activity feed, quests, and authenticated user profiles.

**Chain status:** Avalanche Fuji is active in the UI (`SELECTABLE_CHAINS = ["avalanche"]`). Sonic Testnet is deployed and indexed in the backend (hidden in the UI selector pending real USDC). Legacy Stellar code in [`blockchain/stellar/`](../../blockchain/stellar/) and `lib/wallet.ts` / `lib/contract.ts` is paused and inactive.

---

## Source Layout

```text
apps/web/
├── app/
│   ├── page.tsx                  Homepage (hero, market feed, activity feed widget)
│   ├── market/                   Market browse + [id] detail & TradePanel
│   ├── activity/page.tsx         Live cursor-paginated activity feed
│   ├── leaderboard/page.tsx      Real on-chain leaderboard (This week / All time)
│   ├── quests/page.tsx           Live on-chain quests + Coming soon section
│   ├── profile/                  Connected user & [wallet] trading history/positions
│   ├── admin/page.tsx            Owner-gated market create/resolve/cancel
│   └── news/page.tsx             News placeholder
├── components/                   TopBar, BottomNav, ConnectModal, MarketCard, PositionCard, PriceChart, ActivityFeed, etc.
├── context/                      ChainContext, WalletContext, ToastContext
├── providers/                    RainbowWeb3Provider (Wagmi + RainbowKit)
└── lib/                          api.ts, markets.ts, leaderboard.ts, quests.ts, profile.ts, feed.ts, eip6963.ts, errors.ts
```

For full environment variable tables and backend architecture, see [`../../docs/development.md`](../../docs/development.md) and [`../../docs/architecture.md`](../../docs/architecture.md).
