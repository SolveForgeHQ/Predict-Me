# Stellar Hacks: Full Orbit — Component Log

Tracks what existed before **14 Dec 2026** versus what is being built during **Stellar Hacks: Full Orbit**. Keep this table updated with every milestone.

| Component | Status | Date |
|---|---|---|
| Soroban workspace & `soroban-sdk` v25 setup (`blockchain/stellar/contracts/`) | existed before 14 Dec 2026 | before 14 Dec 2026 |
| Multi-outcome market structure (`outcomes: Vec<String>`, `pools: Vec<i128>`, binary as N=2) | existed before 14 Dec 2026 | 16 Oct 2026 |
| 32-outcome cap (`MAX_OUTCOMES = 32`) | existed before 14 Dec 2026 | 16 Oct 2026 |
| Legacy `deploy-testnet.ps1` PowerShell script | existed before 14 Dec 2026 | before 14 Dec 2026 |
| Legacy Stellar client SDK (`packages/core/src/stellar.ts`) | existed before 14 Dec 2026 | before 14 Dec 2026 |
| Sonic ERC-20 safety reference (`PredictionMarketERC20.sol` + tests) | existed before 14 Dec 2026 | before 14 Dec 2026 |
| Soroban `initialize` (admin distinct from deployer, token address, `min_stake`, grace period) | built during Full Orbit | 18 Dec 2026 |
| Token-backed staking & payouts via `soroban_sdk::token::Client` (state updated before transfers) | built during Full Orbit | 18 Dec 2026 |
| Admin-only `require_auth` gating on `create_market`, `resolve_market`, `cancel_market` | built during Full Orbit | 18 Dec 2026 |
| Required non-empty `resolution_criteria` stored on-chain & emitted in `MarketCreated` | built during Full Orbit | 18 Dec 2026 |
| Minimum stake enforcement & close-time guards on `buy_shares` and `resolve_market` | built during Full Orbit | 18 Dec 2026 |
| Auto-cancel when resolving to an unbacked winning outcome | built during Full Orbit | 18 Dec 2026 |
| `cancel_market` (admin) and permissionless `cancel_unresolved` after close + grace period | built during Full Orbit | 18 Dec 2026 |
| `refund` across all outcomes for cancelled markets (zero-before-transfer, single claim) | built during Full Orbit | 18 Dec 2026 |
| Exact remainder bookkeeping (`remaining_pool`, `remaining_winning_shares`, `i128` only) in `claim_winnings` | built during Full Orbit | 18 Dec 2026 |
| Events for all state changes (`MarketCreated`, `SharesBought`, `MarketResolved`, `MarketCancelled`, `WinningsClaimed`, `Refunded`) | built during Full Orbit | 18 Dec 2026 |
| Instance & persistent storage TTL extension helpers for markets and positions | built during Full Orbit | 18 Dec 2026 |
| Token-backed Soroban unit/integration test suite (`src/test.rs`, `contracts/predict-me/src/test.rs`) | built during Full Orbit | 18 Dec 2026 |
| `scripts/deploy-testnet.sh` (env-based identity & token, builds, deploys, initializes; not yet run) | built during Full Orbit | 18 Dec 2026 |
| `docs/full-orbit.md` component tracking log | built during Full Orbit | 18 Dec 2026 |

## Notes

- No AMM / bonding curve logic exists in `blockchain/stellar/contracts` (`ARCHITECTURE.md` records AMM / bonding curve as intentionally deferred).
- Both `blockchain/stellar/contracts/contracts/predict-me/src/` (workspace member compiled by Cargo) and `blockchain/stellar/contracts/src/` (mirrored copy kept in sync with commit `ad3cfe5`) were updated identically.
- `scripts/deploy-testnet.sh` has been written but not executed.
