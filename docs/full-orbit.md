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
| Soroban `__constructor` (atomic deploy-time init: admin, token address, `min_stake`, `grace_period`; replaces `initialize` to prevent front-running) | built during Full Orbit | 19 Dec 2026 |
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
| Token-backed Soroban unit/integration test suite (`contracts/predict-me/src/test.rs`) | built during Full Orbit | 19 Dec 2026 |
| `scripts/deploy-testnet.sh` (env-based identity & token, builds and deploys with `__constructor` args; direct deploy command executed) | built during Full Orbit | 19 Dec 2026 |
| `scripts/smoke-test-testnet.sh` (end-to-end testnet smoke test: create, bet, resolve, claim, cancel, refund; executed and passed) | built during Full Orbit | 19 Dec 2026 |
| Stellar Testnet deployment (`CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ`, atomic `__constructor` deploy) | built during Full Orbit | 19 Dec 2026 |
| `docs/full-orbit.md` component tracking log | built during Full Orbit | 18 Dec 2026 |

## Stellar Testnet Deployment (19 Dec 2026)

- **Contract ID:** `CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ`
- **Explorer:** https://stellar.expert/explorer/testnet/contract/CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CBLIN7OJYTGH2POFSUTIIQDZHCVH4NVYH4Q73KN4FXABWOR5FKYLOMNZ
- **WASM Hash:** `abf967763cd96dc5d96581d66216407d6f0e05db467fb5716958cc81fc2a126e` (17,481 bytes)
- **WASM Install Tx:** [`1c1420d511091816c48e0f289b944aaecccd4d7584430d04d91cf90df38a63ff`](https://stellar.expert/explorer/testnet/tx/1c1420d511091816c48e0f289b944aaecccd4d7584430d04d91cf90df38a63ff)
- **Deploy + `__constructor` Tx:** [`b600572234a2d985393354827d47440f20804b3472a2af3c7c55daa05e4a93ed`](https://stellar.expert/explorer/testnet/tx/b600572234a2d985393354827d47440f20804b3472a2af3c7c55daa05e4a93ed)
- **Verified On-Chain Config (`--send=no`):**
  - `get_admin`: `GD7WCBHEFPWKRZF7VWOSXXYZJ6KQAWLDU7BIP4FLJQGB6AFENWF6DIAQ` (`deployer`)
  - `get_token`: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` (native XLM SAC on testnet)
  - `get_min_stake`: `10000000` (1 XLM)
  - `get_grace_period`: `86400` (1 day)
- **Unit & Integration Tests:** `cargo test --manifest-path blockchain/stellar/contracts/Cargo.toml -p predict-me` → `36 passed; 0 failed`

### Testnet Smoke Test Transactions (`scripts/smoke-test-testnet.sh`)

| Step | Action | Output | Transaction |
|---|---|---|---|
| 1/7 | Create Market #1 (`YES`/`NO`, with `resolution_criteria`) | `1` | [`72b3fd1dbf464c1bc1beed96412500e31361396327799d15ae23571bf5d52dd8`](https://stellar.expert/explorer/testnet/tx/72b3fd1dbf464c1bc1beed96412500e31361396327799d15ae23571bf5d52dd8) |
| 2/7 | `deployer` buys YES (side `0`, `10000000` stroops) | — | [`a5a28098db94667e85a445acc0ceedbf783366047a5754b84a8442e93a9697f6`](https://stellar.expert/explorer/testnet/tx/a5a28098db94667e85a445acc0ceedbf783366047a5754b84a8442e93a9697f6) |
| 3/7 | `bettor` buys NO (side `1`, `10000000` stroops) | — | [`c1cdbc912176442bddb0103522c403ba86bf9efd584f3ac6f764518630f908d9`](https://stellar.expert/explorer/testnet/tx/c1cdbc912176442bddb0103522c403ba86bf9efd584f3ac6f764518630f908d9) |
| 4/7 | Resolve Market #1 to outcome `0` (`YES`) after close | — | [`316c5eb6dd8fa9768b8d943b4ee23e75b56789070b24f03d6423bc67718a4627`](https://stellar.expert/explorer/testnet/tx/316c5eb6dd8fa9768b8d943b4ee23e75b56789070b24f03d6423bc67718a4627) |
| 5/7 | Winner (`deployer`) claims winnings (0 dust) | `20000000` | [`c41c5416d49200cacc571bc51e0cbd100401020203c80480bac4514616ed6946`](https://stellar.expert/explorer/testnet/tx/c41c5416d49200cacc571bc51e0cbd100401020203c80480bac4514616ed6946) |
| 6a/7 | Create Market #2 (`YES`/`NO`, cancel/refund path) | `2` | [`f2b48659f37bc36b0872e3a7b1e83973a3cc2743ca33fa411104bbda4e1ad170`](https://stellar.expert/explorer/testnet/tx/f2b48659f37bc36b0872e3a7b1e83973a3cc2743ca33fa411104bbda4e1ad170) |
| 6b/7 | `bettor` buys YES (side `0`, `10000000` stroops) | — | [`e7a4b2400c87160e888ac0fc75c15bd8ae7264f9b0c753221719e6c29b6152f9`](https://stellar.expert/explorer/testnet/tx/e7a4b2400c87160e888ac0fc75c15bd8ae7264f9b0c753221719e6c29b6152f9) |
| 7a/7 | Admin cancels Market #2 | — | [`e2a1231229dda897f38c9b17f931f26beb42eda2b5060d686d78945bbe507ab0`](https://stellar.expert/explorer/testnet/tx/e2a1231229dda897f38c9b17f931f26beb42eda2b5060d686d78945bbe507ab0) |
| 7b/7 | `bettor` refunds stake on Market #2 | `10000000` | [`0d42f0f48da4bf4f3115240f49db40a31070fe2c43621281f07f659ec69918ef`](https://stellar.expert/explorer/testnet/tx/0d42f0f48da4bf4f3115240f49db40a31070fe2c43621281f07f659ec69918ef) |

## Notes

- No AMM / bonding curve logic exists in `blockchain/stellar/contracts` (`ARCHITECTURE.md` records AMM / bonding curve as intentionally deferred).
- `contracts/predict-me/src/` is the single source of truth built by Cargo (`blockchain/stellar/contracts/src/*.rs` uncompiled duplicate mirror was removed).
