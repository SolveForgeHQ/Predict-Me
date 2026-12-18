// market.rs
// Core prediction market logic: initialize, create, buy, resolve, cancel, claim, refund.
// Multi-outcome: N >= 2 outcomes per market (up to MAX_OUTCOMES = 32). Binary YES/NO is
// the N=2 case with outcomes ["YES", "NO"] (index 0 = YES, 1 = NO).

use crate::storage::{self, MarketState};
use soroban_sdk::{token, Address, Env, String, Symbol, Vec};

/// Minimum outcomes per market.
pub const MIN_OUTCOMES: u32 = 2;

/// Maximum outcomes per market (storage / gas bound).
pub const MAX_OUTCOMES: u32 = 32;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn require_initialized(env: &Env) {
    if !storage::is_initialized(env) {
        panic!("Contract not initialized");
    }
}

fn require_admin(env: &Env) -> Address {
    let admin = storage::get_admin(env).expect("Contract not initialized");
    admin.require_auth();
    admin
}

fn get_token_client(env: &Env) -> token::Client<'_> {
    let token_addr = storage::get_token(env).expect("Contract not initialized");
    token::Client::new(env, &token_addr)
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

/// Initializes the contract once with admin, staking token, minimum stake, and grace period.
/// `admin` need not be the deployer.
pub fn initialize(
    env: Env,
    admin: Address,
    token: Address,
    min_stake: i128,
    resolution_grace_period: u64,
) {
    if storage::is_initialized(&env) {
        panic!("Already initialized");
    }
    if min_stake <= 0 {
        panic!("Minimum stake must be greater than 0");
    }

    storage::set_admin(&env, &admin);
    storage::set_token(&env, &token);
    storage::set_min_stake(&env, min_stake);
    storage::set_grace_period(&env, resolution_grace_period);
    storage::extend_instance_ttl(&env);
}

// ---------------------------------------------------------------------------
// Market creation
// ---------------------------------------------------------------------------

/// Creates a new market (admin only), stores it, emits MarketCreated, and returns its u32 id.
pub fn create_market(
    env: Env,
    question: String,
    end_timestamp: u64,
    category: String,
    outcomes: Vec<String>,
    resolution_criteria: String,
) -> u32 {
    require_admin(&env);

    if question.len() == 0 {
        panic!("Question must not be empty");
    }
    if resolution_criteria.len() == 0 {
        panic!("Resolution criteria must not be empty");
    }

    let n = outcomes.len();
    if n < MIN_OUTCOMES {
        panic!("At least 2 outcomes required");
    }
    if n > MAX_OUTCOMES {
        panic!("Too many outcomes");
    }
    for i in 0..n {
        let label = outcomes.get(i).unwrap();
        if label.len() == 0 {
            panic!("Outcome label must not be empty");
        }
    }

    if end_timestamp <= env.ledger().timestamp() {
        panic!("Close time must be in the future");
    }

    let id = storage::next_market_id(&env);

    let mut pools = Vec::new(&env);
    for _ in 0..n {
        pools.push_back(0);
    }

    let state = MarketState {
        question: question.clone(),
        category: category.clone(),
        resolution_criteria: resolution_criteria.clone(),
        end_timestamp,
        outcomes: outcomes.clone(),
        pools,
        total_pool: 0,
        remaining_pool: 0,
        remaining_winning_shares: 0,
        status: storage::STATUS_OPEN,
    };

    storage::set_market(&env, id, &state);
    storage::extend_instance_ttl(&env);

    env.events().publish(
        (Symbol::new(&env, "MarketCreated"), id),
        (question, outcomes, end_timestamp, category, resolution_criteria),
    );

    id
}

// ---------------------------------------------------------------------------
// Trading
// ---------------------------------------------------------------------------

/// Buys shares for the caller on one outcome of a market by pulling staking tokens.
/// Updates all state before invoking the token transfer (checks-effects-interactions).
pub fn buy_shares(env: Env, market_id: u32, side: u32, amount: i128, caller: Address) {
    require_initialized(&env);
    caller.require_auth();

    if amount <= 0 {
        panic!("Amount must be greater than 0");
    }

    let min_stake = storage::get_min_stake(&env);
    if amount < min_stake {
        panic!("Stake below minimum");
    }

    let mut state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status != storage::STATUS_OPEN {
        panic!("Market is not open for trading");
    }

    if env.ledger().timestamp() >= state.end_timestamp {
        panic!("Market has closed");
    }

    let n = state.outcomes.len();
    if side >= n {
        panic!("Invalid outcome index");
    }

    // Effects: update market pool, total pool, and user position before any token transfer.
    let pool = state
        .pools
        .get(side)
        .unwrap()
        .checked_add(amount)
        .expect("Pool overflow");
    state.pools.set(side, pool);
    state.total_pool = state
        .total_pool
        .checked_add(amount)
        .expect("Total pool overflow");
    storage::set_market(&env, market_id, &state);

    let current_shares = storage::get_shares(&env, market_id, &caller, side);
    let new_shares = current_shares
        .checked_add(amount)
        .expect("Shares overflow");
    storage::set_shares(&env, market_id, &caller, side, new_shares);
    storage::extend_instance_ttl(&env);

    // Interaction: pull staking tokens from caller to this contract.
    let token_client = get_token_client(&env);
    token_client.transfer(&caller, &env.current_contract_address(), &amount);

    env.events().publish(
        (Symbol::new(&env, "SharesBought"), market_id, caller),
        (side, amount),
    );
}

// ---------------------------------------------------------------------------
// Resolution & cancellation
// ---------------------------------------------------------------------------

/// Resolves a market to its winning outcome (admin only, after close time, once).
/// If the winning outcome has no stake, the market is cancelled automatically instead
/// of leaving funds stuck.
pub fn resolve_market(env: Env, market_id: u32, outcome: u32) {
    require_admin(&env);

    let mut state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status != storage::STATUS_OPEN {
        panic!("Market is already finalised");
    }

    if env.ledger().timestamp() < state.end_timestamp {
        panic!("Resolution too early");
    }

    let n = state.outcomes.len();
    if outcome >= n {
        panic!("Invalid outcome index");
    }

    let winning_pool = state.pools.get(outcome).unwrap();

    // If nobody backed the winning outcome, cancel instead of stranding funds.
    if winning_pool == 0 {
        state.status = storage::STATUS_CANCELLED;
        storage::set_market(&env, market_id, &state);
        storage::extend_instance_ttl(&env);
        env.events()
            .publish((Symbol::new(&env, "MarketCancelled"), market_id), ());
        return;
    }

    // status = winner_index + 1 (0 stays reserved for Open, u32::MAX for Cancelled).
    // Preserves N=2 mapping: YES(0) -> 1, NO(1) -> 2.
    state.status = outcome + 1;
    state.remaining_pool = state.total_pool;
    state.remaining_winning_shares = winning_pool;

    storage::set_market(&env, market_id, &state);
    storage::extend_instance_ttl(&env);

    env.events()
        .publish((Symbol::new(&env, "MarketResolved"), market_id), outcome);
}

/// Cancels an unresolved market (admin only). Stakers can then reclaim via `refund`.
pub fn cancel_market(env: Env, market_id: u32) {
    require_admin(&env);

    let mut state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status != storage::STATUS_OPEN {
        panic!("Market is already finalised");
    }

    state.status = storage::STATUS_CANCELLED;
    storage::set_market(&env, market_id, &state);
    storage::extend_instance_ttl(&env);

    env.events()
        .publish((Symbol::new(&env, "MarketCancelled"), market_id), ());
}

/// Allows anyone to cancel a market that remains unresolved after
/// `end_timestamp + resolution_grace_period`. Protects users if the admin disappears.
pub fn cancel_unresolved(env: Env, market_id: u32) {
    require_initialized(&env);

    let mut state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status != storage::STATUS_OPEN {
        panic!("Market is already finalised");
    }

    let grace_period = storage::get_grace_period(&env);
    let deadline = state
        .end_timestamp
        .checked_add(grace_period)
        .expect("Timestamp overflow");
    if env.ledger().timestamp() <= deadline {
        panic!("Grace period not expired");
    }

    state.status = storage::STATUS_CANCELLED;
    storage::set_market(&env, market_id, &state);
    storage::extend_instance_ttl(&env);

    env.events()
        .publish((Symbol::new(&env, "MarketCancelled"), market_id), ());
}

// ---------------------------------------------------------------------------
// Claim & refund
// ---------------------------------------------------------------------------

/// Pays out winnings to the caller on a resolved market using exact remainder
/// bookkeeping (`remaining_pool` and `remaining_winning_shares`) in i128 integer math
/// so the final claimer receives the exact remainder and no dust is stranded.
/// State is updated before the token transfer.
pub fn claim_winnings(env: Env, market_id: u32, caller: Address) -> i128 {
    require_initialized(&env);
    caller.require_auth();

    let mut state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status == storage::STATUS_OPEN || state.status == storage::STATUS_CANCELLED {
        panic!("Market is not resolved yet");
    }
    // status = winner_index + 1
    let winning_side = state.status - 1;
    if winning_side >= state.outcomes.len() {
        panic!("Market is not resolved yet");
    }

    let caller_shares = storage::get_shares(&env, market_id, &caller, winning_side);
    if caller_shares <= 0 {
        panic!("No winning shares to claim");
    }

    if state.remaining_winning_shares <= 0 {
        panic!("No winning shares to claim");
    }

    // Exact integer pro-rata share of remaining pool.
    let payout = caller_shares
        .checked_mul(state.remaining_pool)
        .expect("Payout overflow")
        / state.remaining_winning_shares;

    // Effects: zero shares and update remaining bookkeeping BEFORE token transfer.
    storage::set_shares(&env, market_id, &caller, winning_side, 0);
    state.remaining_pool -= payout;
    state.remaining_winning_shares -= caller_shares;
    storage::set_market(&env, market_id, &state);
    storage::extend_instance_ttl(&env);

    // Interaction: pay out tokens to caller.
    let token_client = get_token_client(&env);
    token_client.transfer(&env.current_contract_address(), &caller, &payout);

    env.events().publish(
        (Symbol::new(&env, "WinningsClaimed"), market_id, caller),
        payout,
    );

    payout
}

/// Refunds the caller's total stake across all outcomes on a cancelled market.
/// Zeroes all of the caller's share entries before transferring tokens.
pub fn refund(env: Env, market_id: u32, caller: Address) -> i128 {
    require_initialized(&env);
    caller.require_auth();

    let state = storage::get_market(&env, market_id).expect("Market not found");

    if state.status != storage::STATUS_CANCELLED {
        panic!("Market is not cancelled");
    }

    let mut total_refund: i128 = 0;
    let n = state.outcomes.len();
    for i in 0..n {
        let user_shares = storage::get_shares(&env, market_id, &caller, i);
        if user_shares > 0 {
            total_refund = total_refund
                .checked_add(user_shares)
                .expect("Refund overflow");
            // Effects: zero each position BEFORE any token transfer.
            storage::set_shares(&env, market_id, &caller, i, 0);
        }
    }

    if total_refund <= 0 {
        panic!("Nothing to refund");
    }

    storage::set_market(&env, market_id, &state);
    storage::extend_instance_ttl(&env);

    // Interaction: return tokens to caller.
    let token_client = get_token_client(&env);
    token_client.transfer(&env.current_contract_address(), &caller, &total_refund);

    env.events().publish(
        (Symbol::new(&env, "Refunded"), market_id, caller),
        total_refund,
    );

    total_refund
}
