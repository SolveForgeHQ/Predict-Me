# Stellar Soroban Contract (Paused Work)

> **Status: Paused / Not active in the app.** Stellar is not selectable in the frontend chain switcher and is excluded from active setup steps. The legacy Soroban Rust contract code remains in [`blockchain/stellar/`](../blockchain/stellar/) for historical reference only.

## Historical Reference

- **Contract Source:** [`blockchain/stellar/contracts/src/`](../blockchain/stellar/contracts/src/) (`lib.rs`, `market.rs`, `storage.rs`)
- **Legacy Testnet Contract ID:** `CCGM6LQRQNQGMUXMXHICCH73CDBYOTMV5LEJ7JWWXUBXLRFZJCPAHHXI`
- **Preserved Client SDK:** [`packages/core/src/stellar.ts`](../packages/core/src/stellar.ts) (not wired into UI chain selection)

### Contract Summary

- Binary markets (`YES` / `NO`) using native XLM stroops (`1 XLM = 10,000,000 stroops`)
- Entrypoints: `create_market`, `buy_shares`, `resolve_market`, `claim_winnings`, `get_market`, `get_shares`
- Build & test locally (requires Rust + Stellar CLI):
  ```bash
  cd blockchain/stellar/contracts
  cargo test
  ```

For active EVM deployments and local setup, see [`avalanche.md`](avalanche.md), [`sonic.md`](sonic.md), and [`development.md`](development.md).
