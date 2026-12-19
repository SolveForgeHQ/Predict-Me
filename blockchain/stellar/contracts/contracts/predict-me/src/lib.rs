// lib.rs
// Main contract entrypoint for the predict-me prediction market.

#![no_std]

#[allow(deprecated)]
pub mod market;
pub mod storage;

use soroban_sdk::{contract, contractimpl, Address, Env, String, Vec};
use storage::MarketState;

#[contract]
pub struct PredictMeContract;

#[contractimpl]
impl PredictMeContract {
    /// Construct and initialize the contract atomically at deploy time.
    /// `admin` need not be the deployer. `token` is the Soroban token contract address
    /// used for staking and payouts. `min_stake` is in token base units (> 0).
    /// `grace_period` is seconds after close time before anyone can call
    /// `cancel_unresolved`.
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        min_stake: i128,
        grace_period: u64,
    ) {
        market::construct(env, admin, token, min_stake, grace_period)
    }

    /// Create a new prediction market (admin only) with 2..=32 outcomes.
    /// Binary markets use outcomes ["YES", "NO"] (the N=2 case).
    /// Returns the new market's u32 id.
    pub fn create_market(
        env: Env,
        question: String,
        end_timestamp: u64,
        category: String,
        outcomes: Vec<String>,
        resolution_criteria: String,
    ) -> u32 {
        market::create_market(
            env,
            question,
            end_timestamp,
            category,
            outcomes,
            resolution_criteria,
        )
    }

    /// Buy shares on one outcome (outcome_index 0..N-1).
    /// N=2 case: 0 = YES, 1 = NO.
    pub fn buy_shares(env: Env, market_id: u32, side: u32, amount: i128, caller: Address) {
        market::buy_shares(env, market_id, side, amount, caller)
    }

    /// Resolve a market (admin only) with its winning outcome index (0..N-1).
    /// N=2 case: 0 = YES, 1 = NO.
    /// If the winning outcome has no stake, cancels the market instead.
    pub fn resolve_market(env: Env, market_id: u32, outcome: u32) {
        market::resolve_market(env, market_id, outcome)
    }

    /// Cancel an unresolved market (admin only).
    pub fn cancel_market(env: Env, market_id: u32) {
        market::cancel_market(env, market_id)
    }

    /// Cancel an unresolved market after close time plus grace period (callable by anyone).
    pub fn cancel_unresolved(env: Env, market_id: u32) {
        market::cancel_unresolved(env, market_id)
    }

    /// Claim winnings for the calling wallet on a resolved market.
    /// Returns the payout amount.
    pub fn claim_winnings(env: Env, market_id: u32, caller: Address) -> i128 {
        market::claim_winnings(env, market_id, caller)
    }

    /// Refund the caller's total stake across all outcomes on a cancelled market.
    /// Returns the refunded amount.
    pub fn refund(env: Env, market_id: u32, caller: Address) -> i128 {
        market::refund(env, market_id, caller)
    }

    /// Read contract admin address.
    pub fn get_admin(env: Env) -> Option<Address> {
        storage::get_admin(&env)
    }

    /// Read staking token contract address.
    pub fn get_token(env: Env) -> Option<Address> {
        storage::get_token(&env)
    }

    /// Read minimum stake in token base units.
    pub fn get_min_stake(env: Env) -> i128 {
        storage::get_min_stake(&env)
    }

    /// Read resolution grace period in seconds.
    pub fn get_grace_period(env: Env) -> u64 {
        storage::get_grace_period(&env)
    }

    /// Read total number of created markets.
    pub fn get_market_count(env: Env) -> u32 {
        storage::get_market_count(&env)
    }

    /// Read market state.
    pub fn get_market(env: Env, market_id: u32) -> Option<MarketState> {
        storage::get_market(&env, market_id)
    }

    /// Read a user's share balance for a given outcome index.
    pub fn get_shares(env: Env, market_id: u32, holder: Address, side: u32) -> i128 {
        storage::get_shares(&env, market_id, &holder, side)
    }

    /// Read a user's share balances across all outcomes of a market.
    pub fn get_position(env: Env, market_id: u32, holder: Address) -> Option<Vec<i128>> {
        let state = storage::get_market(&env, market_id)?;
        let mut balances = Vec::new(&env);
        for i in 0..state.outcomes.len() {
            balances.push_back(storage::get_shares(&env, market_id, &holder, i));
        }
        Some(balances)
    }

    /// Read outcome labels for a market.
    pub fn get_outcomes(env: Env, market_id: u32) -> Option<Vec<String>> {
        storage::get_market(&env, market_id).map(|m| m.outcomes)
    }

    /// Read per-outcome pools for a market.
    pub fn get_pools(env: Env, market_id: u32) -> Option<Vec<i128>> {
        storage::get_market(&env, market_id).map(|m| m.pools)
    }
}

#[cfg(test)]
mod test;
