// storage.rs
// Soroban contract storage helpers.

use soroban_sdk::{contracttype, Address, Env, String, Vec};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// Approximate ledgers per day (~5s per ledger on Stellar).
pub const DAY_IN_LEDGERS: u32 = 17_280;
pub const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
pub const INSTANCE_TTL_BUMP: u32 = 30 * DAY_IN_LEDGERS;
pub const PERSISTENT_TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
pub const PERSISTENT_TTL_BUMP: u32 = 90 * DAY_IN_LEDGERS;

/// Market lifecycle status codes.
/// `0` = Open, `u32::MAX` = Cancelled, `1..=MAX_OUTCOMES` = winning outcome index + 1.
/// N=2 backward compat: 1 = ResolvedYes (winner 0), 2 = ResolvedNo (winner 1).
pub const STATUS_OPEN: u32 = 0;
pub const STATUS_CANCELLED: u32 = u32::MAX;

// ---------------------------------------------------------------------------
// Data keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// The admin address (set once at initialization)
    Admin,
    /// The staking token contract address (set once at initialization)
    Token,
    /// Minimum stake per buy_shares call, in token base units
    MinStake,
    /// Grace period (seconds) after end_timestamp before anyone may cancel_unresolved
    GracePeriod,
    /// Auto-incrementing counter used to assign market ids
    MarketCount,
    /// Stores a MarketState struct keyed by market id
    Market(u32),
    /// Stores an i128 share balance keyed by (market_id, holder_address, outcome_index)
    /// outcome_index: 0..N-1 (N=2 binary case: 0 = YES, 1 = NO)
    Shares(u32, Address, u32),
}

// ---------------------------------------------------------------------------
// MarketState — the on-chain representation of a market
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MarketState {
    pub question: String,
    pub category: String,
    /// Required human-readable criteria describing how the market resolves.
    pub resolution_criteria: String,
    pub end_timestamp: u64,
    /// Human-readable outcome labels. N >= 2. Binary markets use ["YES", "NO"].
    pub outcomes: Vec<String>,
    /// Pooled stake per outcome index. Always same length as `outcomes`.
    pub pools: Vec<i128>,
    /// Combined pool across all outcomes.
    pub total_pool: i128,
    /// Remaining undistributed pool after resolution (dust-free bookkeeping).
    pub remaining_pool: i128,
    /// Remaining unclaimed winning shares after resolution (dust-free bookkeeping).
    pub remaining_winning_shares: i128,
    /// 0 = Open, u32::MAX = Cancelled, otherwise winning_outcome_index + 1.
    /// N=2 backward compat: 1 = ResolvedYes (winner 0), 2 = ResolvedNo (winner 1).
    pub status: u32,
}

// ---------------------------------------------------------------------------
// TTL helpers
// ---------------------------------------------------------------------------

pub fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
}

// ---------------------------------------------------------------------------
// Storage accessors
// ---------------------------------------------------------------------------

pub fn is_initialized(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::Admin)
}

pub fn get_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Admin)
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn get_token(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Token)
}

pub fn set_token(env: &Env, token: &Address) {
    env.storage().instance().set(&DataKey::Token, token);
}

pub fn get_min_stake(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::MinStake)
        .unwrap_or(0)
}

pub fn set_min_stake(env: &Env, min_stake: i128) {
    env.storage().instance().set(&DataKey::MinStake, &min_stake);
}

pub fn get_grace_period(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::GracePeriod)
        .unwrap_or(0)
}

pub fn set_grace_period(env: &Env, grace_period: u64) {
    env.storage()
        .instance()
        .set(&DataKey::GracePeriod, &grace_period);
}

pub fn get_market_count(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::MarketCount)
        .unwrap_or(0)
}

pub fn next_market_id(env: &Env) -> u32 {
    let count = get_market_count(env) + 1;
    env.storage().instance().set(&DataKey::MarketCount, &count);
    count
}

pub fn set_market(env: &Env, id: u32, state: &MarketState) {
    let key = DataKey::Market(id);
    env.storage().persistent().set(&key, state);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
}

pub fn get_market(env: &Env, id: u32) -> Option<MarketState> {
    env.storage().persistent().get(&DataKey::Market(id))
}

pub fn get_shares(env: &Env, market_id: u32, holder: &Address, side: u32) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Shares(market_id, holder.clone(), side))
        .unwrap_or(0)
}

pub fn set_shares(env: &Env, market_id: u32, holder: &Address, side: u32, amount: i128) {
    let key = DataKey::Shares(market_id, holder.clone(), side);
    env.storage().persistent().set(&key, &amount);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
}
