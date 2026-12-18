#!/usr/bin/env bash
# Deploy the Predict-Me Soroban contract to Stellar Testnet and initialize it.
#
# Required environment variables:
#   STELLAR_IDENTITY   — Stellar CLI identity name (configured locally with `stellar keys generate`
#                        or `stellar keys import`; never store secret keys in this repo)
#   TOKEN_ADDRESS      — Soroban token contract ID (C...) used for staking and payouts
#
# Optional environment variables:
#   ADMIN_ADDRESS      — Contract admin address (G... or C...). Defaults to STELLAR_IDENTITY's address.
#   MIN_STAKE          — Minimum stake per buy_shares call in token base units (default: 1000000)
#   GRACE_PERIOD       — Seconds after close time before anyone can call cancel_unresolved (default: 86400)
#   STELLAR_NETWORK    — Stellar CLI network name (default: testnet)
#
# Usage:
#   STELLAR_IDENTITY=deployer TOKEN_ADDRESS=C... ./scripts/deploy-testnet.sh

set -euo pipefail

: "${STELLAR_IDENTITY:?STELLAR_IDENTITY env var is required (Stellar CLI identity name)}"
: "${TOKEN_ADDRESS:?TOKEN_ADDRESS env var is required (Soroban token contract ID)}"

STELLAR_NETWORK="${STELLAR_NETWORK:-testnet}"
MIN_STAKE="${MIN_STAKE:-1000000}"
GRACE_PERIOD="${GRACE_PERIOD:-86400}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACTS_DIR="${REPO_ROOT}/blockchain/stellar/contracts"
WASM_PATH="${CONTRACTS_DIR}/target/wasm32v1-none/release/predict_me.wasm"

if ! command -v stellar >/dev/null 2>&1; then
  echo "Error: stellar CLI not found in PATH." >&2
  exit 1
fi

ADMIN_ADDRESS="${ADMIN_ADDRESS:-$(stellar keys address "${STELLAR_IDENTITY}")}"

echo "Building Soroban contract..."
(
  cd "${CONTRACTS_DIR}"
  stellar contract build
)

if [[ ! -f "${WASM_PATH}" ]]; then
  echo "Error: built WASM not found at ${WASM_PATH}" >&2
  exit 1
fi

echo "Deploying predict_me.wasm to ${STELLAR_NETWORK} using identity '${STELLAR_IDENTITY}'..."
CONTRACT_ID="$(
  stellar contract deploy \
    --wasm "${WASM_PATH}" \
    --source "${STELLAR_IDENTITY}" \
    --network "${STELLAR_NETWORK}"
)"

echo "Initializing contract ${CONTRACT_ID}..."
stellar contract invoke \
  --id "${CONTRACT_ID}" \
  --source "${STELLAR_IDENTITY}" \
  --network "${STELLAR_NETWORK}" \
  -- \
  initialize \
  --admin "${ADMIN_ADDRESS}" \
  --token "${TOKEN_ADDRESS}" \
  --min_stake "${MIN_STAKE}" \
  --resolution_grace_period "${GRACE_PERIOD}"

echo ""
echo "=========================================="
echo " Deployment & initialization complete"
echo "=========================================="
echo "Contract ID:  ${CONTRACT_ID}"
echo "Network:      ${STELLAR_NETWORK}"
echo "Admin:        ${ADMIN_ADDRESS}"
echo "Token:        ${TOKEN_ADDRESS}"
echo "Min stake:    ${MIN_STAKE}"
echo "Grace period: ${GRACE_PERIOD}"
echo "=========================================="
