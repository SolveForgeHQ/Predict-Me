#!/usr/bin/env bash
# End-to-end testnet smoke test for the deployed Predict-Me Soroban contract.
#
# Prerequisites:
#   - Stellar CLI (`stellar`) installed and in PATH
#   - Identities configured and funded on testnet:
#       "deployer" (contract admin)
#       "bettor"   (`stellar keys generate --network testnet bettor && stellar keys fund bettor --network testnet`)
#   - Contract deployed via __constructor with admin = deployer address
#
# Usage:
#   CONTRACT_ID=C... ./scripts/smoke-test-testnet.sh

set -euo pipefail

: "${CONTRACT_ID:?CONTRACT_ID env var is required (deployed C... contract ID)}"

STELLAR_NETWORK="${STELLAR_NETWORK:-testnet}"
ADMIN_IDENTITY="${ADMIN_IDENTITY:-deployer}"
BETTOR_IDENTITY="${BETTOR_IDENTITY:-bettor}"
CLOSE_WINDOW="${CLOSE_WINDOW:-45}"

if ! command -v stellar >/dev/null 2>&1; then
  echo "Error: stellar CLI not found in PATH." >&2
  exit 1
fi

ADMIN_ADDR="$(stellar keys address "${ADMIN_IDENTITY}")"
BETTOR_ADDR="$(stellar keys address "${BETTOR_IDENTITY}")"

# Read configured min_stake from the contract so the bet amount always satisfies it.
RAW_MIN_STAKE="$(
  stellar contract invoke \
    --id "${CONTRACT_ID}" \
    --source "${ADMIN_IDENTITY}" \
    --network "${STELLAR_NETWORK}" \
    --send=no \
    -- \
    get_min_stake
)"
STAKE_AMOUNT="${STAKE_AMOUNT:-$(echo "${RAW_MIN_STAKE}" | tr -d '" \r\n')}"

echo "============================================================"
echo " Predict-Me Stellar Testnet Smoke Test"
echo "============================================================"
echo "Contract ID:  ${CONTRACT_ID}"
echo "Network:      ${STELLAR_NETWORK}"
echo "Admin:        ${ADMIN_IDENTITY} (${ADMIN_ADDR})"
echo "Bettor:       ${BETTOR_IDENTITY} (${BETTOR_ADDR})"
echo "Stake amount: ${STAKE_AMOUNT}"
echo "============================================================"
echo ""

invoke_tx() {
  local step_label="$1"
  local expected="$2"
  local source_id="$3"
  shift 3

  echo "--- ${step_label} ---"
  echo "Expected: ${expected}"

  local tmp_out
  tmp_out="$(mktemp)"
  if ! stellar contract invoke \
    --id "${CONTRACT_ID}" \
    --source "${source_id}" \
    --network "${STELLAR_NETWORK}" \
    -- "$@" >"${tmp_out}" 2>&1; then
    cat "${tmp_out}" >&2
    rm -f "${tmp_out}"
    exit 1
  fi

  local tx_hash
  tx_hash="$(grep -Eo '[0-9a-f]{64}' "${tmp_out}" | head -n 1 || true)"
  local retval
  retval="$(tail -n 1 "${tmp_out}" | tr -d '" \r\n')"

  if [[ -n "${tx_hash}" ]]; then
    echo "Tx Hash:  ${tx_hash}"
    echo "Explorer: https://stellar.expert/explorer/${STELLAR_NETWORK}/tx/${tx_hash}"
  else
    echo "Tx Hash:  (check verbose output below)"
    cat "${tmp_out}"
  fi
  echo "Output:   ${retval}"
  echo ""

  LAST_RETVAL="${retval}"
  rm -f "${tmp_out}"
}

# ── Flow 1: Create -> Bet (both sides) -> Wait -> Resolve -> Claim ───────────

M1_CLOSE_TS=$(( $(date +%s) + CLOSE_WINDOW ))
invoke_tx \
  "Step 1/7: Create Market #1 (close_ts=${M1_CLOSE_TS})" \
  "Returns new market ID (u32) and emits MarketCreated with resolution_criteria" \
  "${ADMIN_IDENTITY}" \
  create_market \
  --question "Smoke test: will Market 1 resolve YES?" \
  --end_timestamp "${M1_CLOSE_TS}" \
  --category "smoke-test" \
  --outcomes '["YES","NO"]' \
  --resolution_criteria "Smoke test verification: admin resolves YES (outcome 0) after close time"

M1_ID="${LAST_RETVAL}"

invoke_tx \
  "Step 2/7: ${ADMIN_IDENTITY} buys YES (side 0) on Market #${M1_ID}" \
  "Transfers ${STAKE_AMOUNT} stroops to contract, updates YES pool, emits SharesBought" \
  "${ADMIN_IDENTITY}" \
  buy_shares \
  --market_id "${M1_ID}" \
  --side 0 \
  --amount "${STAKE_AMOUNT}" \
  --caller "${ADMIN_ADDR}"

invoke_tx \
  "Step 3/7: ${BETTOR_IDENTITY} buys NO (side 1) on Market #${M1_ID}" \
  "Transfers ${STAKE_AMOUNT} stroops to contract, updates NO pool, emits SharesBought" \
  "${BETTOR_IDENTITY}" \
  buy_shares \
  --market_id "${M1_ID}" \
  --side 1 \
  --amount "${STAKE_AMOUNT}" \
  --caller "${BETTOR_ADDR}"

NOW_TS="$(date +%s)"
WAIT_SECS=$(( M1_CLOSE_TS - NOW_TS + 8 ))
if (( WAIT_SECS > 0 )); then
  echo "Waiting ${WAIT_SECS}s for ledger timestamp to pass close_time (${M1_CLOSE_TS})..."
  sleep "${WAIT_SECS}"
  echo ""
fi

invoke_tx \
  "Step 4/7: Resolve Market #${M1_ID} to outcome 0 (YES)" \
  "Marks market Resolved (status=1), snapshots remaining pool, emits MarketResolved" \
  "${ADMIN_IDENTITY}" \
  resolve_market \
  --market_id "${M1_ID}" \
  --outcome 0

EXPECTED_PAYOUT=$(( STAKE_AMOUNT * 2 ))
invoke_tx \
  "Step 5/7: Winner (${ADMIN_IDENTITY}) claims winnings on Market #${M1_ID}" \
  "Returns exact pool payout ${EXPECTED_PAYOUT} stroops (0 dust), emits WinningsClaimed" \
  "${ADMIN_IDENTITY}" \
  claim_winnings \
  --market_id "${M1_ID}" \
  --caller "${ADMIN_ADDR}"

# ── Flow 2: Create -> Bet -> Cancel -> Refund ────────────────────────────────

M2_CLOSE_TS=$(( $(date +%s) + 300 ))
invoke_tx \
  "Step 6a/7: Create Market #2 (close_ts=${M2_CLOSE_TS})" \
  "Returns new market ID (u32) and emits MarketCreated" \
  "${ADMIN_IDENTITY}" \
  create_market \
  --question "Smoke test: cancel and refund path" \
  --end_timestamp "${M2_CLOSE_TS}" \
  --category "smoke-test" \
  --outcomes '["YES","NO"]' \
  --resolution_criteria "Smoke test verification: admin cancels market so bettor can refund"

M2_ID="${LAST_RETVAL}"

invoke_tx \
  "Step 6b/7: ${BETTOR_IDENTITY} buys YES (side 0) on Market #${M2_ID}" \
  "Transfers ${STAKE_AMOUNT} stroops to contract, emits SharesBought" \
  "${BETTOR_IDENTITY}" \
  buy_shares \
  --market_id "${M2_ID}" \
  --side 0 \
  --amount "${STAKE_AMOUNT}" \
  --caller "${BETTOR_ADDR}"

invoke_tx \
  "Step 7a/7: Cancel Market #${M2_ID} (admin)" \
  "Marks market Cancelled (status=u32::MAX), emits MarketCancelled" \
  "${ADMIN_IDENTITY}" \
  cancel_market \
  --market_id "${M2_ID}"

invoke_tx \
  "Step 7b/7: ${BETTOR_IDENTITY} refunds stake on Market #${M2_ID}" \
  "Returns ${STAKE_AMOUNT} stroops to ${BETTOR_IDENTITY}, zeroes shares, emits Refunded" \
  "${BETTOR_IDENTITY}" \
  refund \
  --market_id "${M2_ID}" \
  --caller "${BETTOR_ADDR}"

echo "============================================================"
echo " Smoke test completed successfully!"
echo "============================================================"
